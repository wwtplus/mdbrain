import { Command } from 'commander';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectAllSessions } from '../src/adapters/registry.js';
import { registerScheduleCommand } from '../src/cli/commands/schedule.js';
import { collectMdbrainStatus } from '../src/cli/commands/status.js';
import { registerSyncCommand } from '../src/cli/commands/sync.js';
import { loadVaultConfig, saveVaultConfig } from '../src/core/config.js';
import { syncAllAgents } from '../src/core/sync.js';
import { initVault } from '../src/core/vault.js';
import { DIGEST_MARKER } from '../src/pipeline/cli-provider.js';
import { prepareAgentDigest, runDigest } from '../src/pipeline/digest-runner.js';

const date = '2025-01-07';
const timestamp = new Date(2025, 0, 7, 12).getTime();
let homeDir: string;
let vaultPath: string;
let wb: string;
let mcp: string;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-workbuddy-'));
  vaultPath = path.join(homeDir, 'vault with spaces');
  initVault(vaultPath, { initGit: false, updateGlobalRc: false });
  wb = path.join(homeDir, '.workbuddy');
  mcp = path.join(wb, 'mcp.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(homeDir, { recursive: true, force: true });
});

function sync(dryRun = false) {
  return syncAllAgents({ homeDir, vaultPath, agents: ['workbuddy'], dryRun }).agents[0];
}

function append(...rows: unknown[]) {
  const dir = path.join(wb, 'projects', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'chat.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
}

const user = (text: string, ts = timestamp) => ({
  type: 'message', sessionId: 'abc', timestamp: ts, role: 'user',
  content: [
    { type: 'input_text', text: '<system-reminder data-role="user-context">private</system-reminder>' },
    { type: 'input_text', text: `<user_query>${text}</user_query>` },
  ],
});
const reply = (text: string) => ({
  type: 'message', sessionId: 'abc', timestamp: timestamp + 1, role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text }],
});

describe('WorkBuddy desktop', () => {
  it('detects only a WorkBuddy directory and lists the same agents in help and validation', () => {
    fs.mkdirSync(path.join(homeDir, '.codebuddy'));
    expect(sync().detected).toBe(false);
    expect(fs.existsSync(wb)).toBe(false);
    fs.writeFileSync(wb, 'not a directory');
    expect(sync().detected).toBe(false);
    const program = new Command();
    registerSyncCommand(program);
    expect(program.commands[0].helpInformation()).toMatch(/deepseek-harness,\s+workbuddy/);
  });

  it('previews without writing, backs up existing files, preserves client options and reports local setup', () => {
    const old = { theme: 'dark', mcpServers: { other: { command: 'other' }, mdbrain: {
      command: 'old', env: { EXAMPLE: 'keep' }, disabledTools: ['write_memory'],
    } } };
    fs.mkdirSync(path.join(wb, 'rules'), { recursive: true });
    const rule = path.join(wb, 'rules', 'mdbrain.md');
    fs.writeFileSync(rule, 'old rule');
    fs.writeFileSync(mcp, JSON.stringify(old));
    fs.mkdirSync(path.join(vaultPath, 'skills', 'example'));
    fs.mkdirSync(path.join(vaultPath, 'skills-inbox', 'draft'));
    expect(sync(true).mcp?.status).toBe('would_update');
    expect(fs.readdirSync(wb).sort()).toEqual(['mcp.json', 'rules']);
    expect(fs.readFileSync(rule, 'utf8')).toBe('old rule');
    const result = sync();
    expect(fs.readFileSync(result.rule!.backupPath!, 'utf8')).toBe('old rule');
    expect(fs.readFileSync(result.mcp!.backupPath!, 'utf8')).toBe(JSON.stringify(old));
    expect(fs.readlinkSync(rule)).toBe(path.join(vaultPath, 'CORE.md'));
    expect(fs.readdirSync(path.join(wb, 'skills'))).toEqual(['example']);
    expect(fs.readlinkSync(path.join(wb, 'skills', 'example'))).toBe(path.join(vaultPath, 'skills', 'example'));
    const config = JSON.parse(fs.readFileSync(mcp, 'utf8'));
    expect(config).toMatchObject({ theme: 'dark', mcpServers: {
      other: old.mcpServers.other, mdbrain: { env: { EXAMPLE: 'keep' }, disabledTools: ['write_memory'] },
    } });
    expect(config.mcpServers.mdbrain.args.slice(-3)).toEqual(['mcp', '--path', vaultPath]);
    expect(sync().mcp?.status).toBe('unchanged');
    const status = collectMdbrainStatus(vaultPath, { homeDir, platform: 'darwin', env: {} });
    expect(status.agents.find(a => a.id === 'workbuddy')).toMatchObject({
      ready: true, clientTrust: 'unverified', mcpSynced: true, ruleSynced: true, skillsSynced: 1,
    });
  });

  it.each(['{broken', '{"mcpServers":[]}', '{"mcpServers":{"mdbrain":{"url":"remote"}}}'])(
    'preserves an incompatible configuration %s', raw => {
      fs.mkdirSync(wb);
      fs.writeFileSync(mcp, raw);
      const result = sync();
      expect(result.mcp?.status).toBe('error');
      expect(fs.existsSync(path.join(wb, 'rules'))).toBe(false);
      expect(fs.readFileSync(mcp, 'utf8')).toBe(raw);
    },
  );

  it('uses explicit MCP launch settings verbatim', () => {
    fs.mkdirSync(wb);
    const cfg = loadVaultConfig(vaultPath);
    cfg.mcp = { command: '/opt/launcher', args: ['custom', 'mcp'] };
    saveVaultConfig(vaultPath, cfg);
    expect(sync().mcp?.status).toBe('created');
    expect(JSON.parse(fs.readFileSync(mcp, 'utf8')).mcpServers.mdbrain).toEqual(cfg.mcp);
  });

  it('keeps only desktop queries and completed responses, skipping tools, reasoning and digest exchanges', () => {
    const cwd = path.join(homeDir, 'demo');
    append(null, { ...user('first\nline'), cwd }, { type: 'reasoning', text: 'private' },
      { type: 'function_call_result', content: 'private' }, { ...reply('partial'), status: 'incomplete' },
      reply('done'), user('summarize'), { type: 'function_call', name: 'DeferExecuteTool',
        arguments: JSON.stringify({ toolName: 'mcp__mdbrain__prepare_digest' }) },
      reply('summary'), user(DIGEST_MARKER + '\ninternal'), reply('internal response'),
      user('last'), { type: 'message', role: 'user', timestamp, content: [user('').content[0]] },
      user('other day', timestamp + 86400000));
    fs.appendFileSync(path.join(wb, 'projects', 'demo', 'chat.jsonl'), '{"partial":');
    const result = collectAllSessions({ date, homeDir, includeGit: false });
    expect(result.sourcesChecked).toEqual(['workbuddy']);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({ id: 'workbuddy:abc', project: 'demo', cwd, sourceLabel: 'WorkBuddy' });
    expect(result.sessions[0].turns.map(t => t.text)).toEqual(['first\nline', 'done', 'last']);
  });

  it('skips a digest-only chat and does not collect data from unrecognized message blocks', () => {
    append(user('daily'), { type: 'function_call', name: 'mcp__mdbrain__commit_digest' }, reply('digest'),
      { type: 'message', role: 'user', timestamp, content: [{ type: 'input_text', text: 'untrusted context' }] });
    expect(collectAllSessions({ date, homeDir }).sessions).toEqual([]);
  });

  it('redacts records, tracks only meaningful same-day changes and supports MCP batches', async () => {
    append(user('first password=private123'), reply('done'));
    const opts = { date, homeDir, vaultPath, noLlm: true };
    const first = await runDigest(opts);
    expect(first.previewText).toContain('WorkBuddy');
    expect(first.previewText).not.toContain('private');
    expect(first.redactionCount).toBeGreaterThan(0);
    append(user('tomorrow', timestamp + 86400000), { type: 'model-usage' });
    expect((await runDigest(opts)).skipped).toBe(true);
    append(user('second', timestamp + 1000));
    const cfg = loadVaultConfig(vaultPath);
    cfg.digest = { mode: 'agent' };
    saveVaultConfig(vaultPath, cfg);
    const batch = prepareAgentDigest(vaultPath, date, homeDir)!;
    expect(batch.records).toContain('second');
    expect(batch.records).not.toContain('tomorrow');
    batch.commit('## 完成事项\n- WorkBuddy 测试');
    expect(prepareAgentDigest(vaultPath, date, homeDir)).toBeNull();
  });

  it('respects the vault opt-out during sync and digest', async () => {
    append(user('excluded'));
    const cfg = loadVaultConfig(vaultPath);
    cfg.agents.workbuddy = false;
    saveVaultConfig(vaultPath, cfg);
    expect(() => sync()).toThrow('agents.workbuddy');
    expect(syncAllAgents({ homeDir, vaultPath }).agents.some(a => a.agent === 'workbuddy')).toBe(false);
    expect(fs.existsSync(mcp)).toBe(false);
    expect((await runDigest({ date, vaultPath, homeDir, dryRun: true })).sourcesChecked).not.toContain('workbuddy');
  });

  it('prints a guarded, reusable local task prompt without creating an automation', () => {
    const program = new Command();
    registerScheduleCommand(program);
    const argv = ['schedule', 'workbuddy', '--path', vaultPath];
    expect(() => program.parse(argv, { from: 'user' })).toThrow('当前 Agent');
    const cfg = loadVaultConfig(vaultPath);
    cfg.digest = { mode: 'agent' };
    saveVaultConfig(vaultPath, cfg);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    program.parse(argv, { from: 'user' });
    const prompt = log.mock.calls[0][0];
    expect(prompt.startsWith(DIGEST_MARKER)).toBe(true);
    expect(prompt).toMatch(/prepare_digest[\s\S]+commit_digest[\s\S]+hasMore/);
    expect(fs.existsSync(wb)).toBe(false);
  });
});
