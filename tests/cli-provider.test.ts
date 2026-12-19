import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureDigest } from '../src/cli/commands/init.js';
import { collectMdbrainStatus } from '../src/cli/commands/status.js';
import { loadVaultConfig, saveVaultConfig } from '../src/core/config.js';
import { initVault } from '../src/core/vault.js';
import { DIGEST_MARKER, probeCli, testCli } from '../src/pipeline/cli-provider.js';
import { loadDigestState, runDigest } from '../src/pipeline/digest-runner.js';
import type { LogAdapter, UnifiedSession } from '../src/adapters/types.js';

let home: string;
let vaultPath: string;
let env: NodeJS.ProcessEnv;
const date = '2026-12-13';
const session: UnifiedSession = {
  id: 's1', source: 'codex', sourceLabel: 'Codex', project: 'demo',
  startedAt: date, updatedAt: date, watermark: 'v1',
  turns: [{ role: 'user', text: 'summarize me password=abcdefghi', filesTouched: ['token/api_key=abcdefghi'] }],
};
const adapter: LogAdapter = {
  id: 'codex', displayName: 'Codex', detect: () => true,
  collect: () => [
    session,
    { ...session, id: 'self', turns: [{ role: 'user', text: DIGEST_MARKER + ' recursive' }] },
  ],
};

function script(name: string, body: string) {
  fs.writeFileSync(path.join(home, name), '#!/bin/sh\n' + body, { mode: 0o700 });
}

function wizard(...answers: string[]) {
  return configureDigest(vaultPath, async () => answers.shift() ?? '', () => {}, env);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-cli-test-'));
  env = { HOME: home, PATH: home, OPENAI_API_KEY: 'dummy', GOOGLE_API_KEY: 'dummy' };
  vaultPath = path.join(home, 'vault');
  initVault(vaultPath, { updateGlobalRc: false, initGit: false });
  const cfg = loadVaultConfig(vaultPath);
  cfg.llm = { provider: 'ollama', model: 'previous' };
  saveVaultConfig(vaultPath, cfg);
  script('codex', String.raw`
case "$1" in
  --version) echo codex; exit 0;;
  login) echo 'Logged in using ChatGPT' >&2; exit 0;;
esac
[ -z "$OPENAI_API_KEY" ] || exit 1
echo "$@" > "$HOME/args"
/bin/cat > "$HOME/input"
if /usr/bin/grep -q MDBRAIN_OK "$HOME/input"; then echo MDBRAIN_OK; else echo '## 完成事项'; fi
`);
});

afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('official CLI providers', () => {
  it('ignores broken binaries and only probes the model after opt-in', async () => {
    const broken = path.join(home, 'broken');
    fs.mkdirSync(broken);
    script('broken/codex', 'exit 1');
    env.PATH = broken + path.delimiter + home;
    expect(probeCli('codex', env)).toMatchObject({ binary: path.join(home, 'codex'), login: 'chatgpt' });
    expect(probeCli('agy', env).status).toBe('missing');
    await wizard('1', 'n');
    expect(loadVaultConfig(vaultPath).digest).toBeUndefined();
    expect(fs.existsSync(path.join(home, 'input'))).toBe(false);
    await wizard('1', 'y');
    expect(fs.readFileSync(path.join(home, 'input'), 'utf8')).toContain('MDBRAIN_OK');
    expect(loadVaultConfig(vaultPath).llm?.model).toBe('previous');
    expect(collectMdbrainStatus(vaultPath, { homeDir: home, env }).llm.cli?.login).toBe('chatgpt');
    const opts = { vaultPath, date, env, adapters: [adapter] };
    const dry = await runDigest({ ...opts, dryRun: true });
    expect(dry.newOrUpdatedSessions).toBe(1);
    expect(fs.readFileSync(path.join(home, 'input'), 'utf8')).not.toContain('summarize me');
    const result = await runDigest(opts);
    expect(result.llmProvider).toBe('codex/default');
    const args = fs.readFileSync(path.join(home, 'args'), 'utf8');
    expect(args).toContain('--ephemeral');
    expect(args).toContain('read-only');
    expect(args).not.toContain('summarize me');
    const input = fs.readFileSync(path.join(home, 'input'), 'utf8');
    expect(input).toContain('summarize me');
    expect(input).not.toMatch(/abcdefghi|recursive/);
    expect((await runDigest(opts)).skipped).toBe(true);
    await wizard('5');
    expect((await runDigest({ ...opts, force: true })).usedLlm).toBe(false);
    await wizard('6');
    expect(loadVaultConfig(vaultPath).digest?.mode).toBeUndefined();
  });

  it('refuses API-key or unconfirmed Codex login without changing config', async () => {
    script('codex', 'echo "Logged in using API key"');
    await expect(wizard('1', 'y')).rejects.toThrow(/ChatGPT login/);
    expect(loadVaultConfig(vaultPath).digest).toBeUndefined();
  });

  it('uses agy stream JSON, rejects failed results and never switches to a stored API', async () => {
    script('agy', String.raw`
[ "$1" = --version ] && exit 0
[ -z "$GOOGLE_API_KEY" ] || exit 1
echo "$@" > "$HOME/args"
/bin/cat > "$HOME/input"
echo '{"event":"init"}'
echo '{"event":"result","result":{"status":"SUCCESS","response":"MDBRAIN_OK","usage":{"input_tokens":3,"output_tokens":1,"total_tokens":4}}}'
`);
    await wizard('2', 'yes');
    const input = JSON.parse(fs.readFileSync(path.join(home, 'input'), 'utf8'));
    expect(input.message.content).toContain('MDBRAIN_OK');
    expect(fs.readFileSync(path.join(home, 'args'), 'utf8')).toContain('mcp(*)');
    script('agy', 'echo \'{"event":"result","result":{"status":"ERROR","response":"private"}}\'');
    const fetchImpl = vi.fn();
    const opts = { vaultPath, env, date, adapters: [adapter], fetchImpl };
    const failed = await runDigest(opts);
    expect(failed.warnings.join()).not.toContain('private');
    expect(failed.digestMarkdown).toContain('待重试');
    expect(loadDigestState(vaultPath).watermarks[date]).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    script('agy', 'echo \'{"event":"result","result":{"status":"SUCCESS","response":"## 完成事项","usage":{"total_tokens":8}}}\'');
    expect((await runDigest(opts)).usage?.totalTokens).toBe(8);
    await expect(testCli('agy', env)).rejects.toThrow(/expected test response/);
  });
});
