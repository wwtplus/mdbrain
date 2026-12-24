import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectMdbrainStatus, registerStatusCommand } from '../src/cli/commands/status.js';
import { renderStatus } from '../src/cli/commands/status-view.js';
import { collectActivity } from '../src/core/activity.js';
import { loadVaultConfig, saveVaultConfig, type MdbrainConfig } from '../src/core/config.js';
import { deliverDigestAlert } from '../src/core/digest-alerts.js';
import { digestHealth } from '../src/core/digest-health.js';
import { appendLogEvent, readLogEvents, type LogEvent } from '../src/core/logger.js';
import { liveClients, trackConnection } from '../src/core/mcp-clients.js';
import { buildCrontabBlock, installSchedule, parseDigestPlan, type ScheduleStatusResult } from '../src/core/schedule.js';
import { initVault, formatDateYmd } from '../src/core/vault.js';
import { runDigest } from '../src/pipeline/digest-runner.js';
import { testModel } from '../src/pipeline/model-health.js';

let home: string;
let root: string;
let config: MdbrainConfig;
const hour = 3600000;
const now = new Date(2026, 11, 21, 12).getTime();
const stamp = (offset: number) => new Date(now + offset * hour).toISOString();
const today = formatDateYmd(new Date(now));
const schedule: ScheduleStatusResult = {
  platform: 'darwin', digestInstalled: true, consolidateInstalled: false, details: [],
  plan: { matchesVault: true, intervalHours: 3, minute: 0, idleMinutes: 15, lookbackDays: 2 },
};

function message(time: string, text: string) {
  return JSON.stringify({ timestamp: time, type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
}
function sessions(...offsets: number[]) {
  const dir = path.join(home, '.codex', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'a.jsonl');
  fs.writeFileSync(file, offsets.map(n => message(stamp(n), 'private text')).join('\n'));
  fs.utimesSync(file, now / 1000, now / 1000);
}
function activity() {
  return collectActivity(config, { now, homeDir: home, days: 7, plan: schedule.plan });
}
const status = () => collectMdbrainStatus(root, { homeDir: home, platform: 'darwin', env: {} });
function event(n: number, mode: string, runId?: string): LogEvent {
  return { type: 'digest', trigger: 'schedule', timestamp: stamp(n),
    status: mode === 'retry-pending' ? 'warn' : mode === 'skip' ? 'skipped' : 'ok',
    details: { mode, runId, date: today, sessionsProcessed: mode === 'skip' ? 0 : 1 } };
}
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-health-'));
  root = path.join(home, 'vault & notes');
  initVault(root, { initGit: false, updateGlobalRc: false });
  config = loadVaultConfig(root);
  config.llm = { provider: 'openai', model: 'small', apiKey: 'sk-private' };
  saveVaultConfig(root, config);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(home, { force: true, recursive: true });
});

describe('model health', () => {
  it.each([
    ['openai', { choices: [{ message: { content: 'MDBRAIN_OK' } }], usage: { total_tokens: 4 } }],
    ['anthropic', { content: [{ type: 'text', text: 'MDBRAIN_OK' }], usage: { input_tokens: 3, output_tokens: 1 } }],
    ['gemini', { candidates: [{ content: { parts: [{ text: 'MDBRAIN_OK' }] } }], usageMetadata: { totalTokenCount: 4 } }],
    ['ollama', { message: { content: 'MDBRAIN_OK' }, prompt_eval_count: 3, eval_count: 1 }],
  ] as const)('tests %s only by request, invalidates stale or changed results', async (provider, data) => {
    config.llm!.provider = provider;
    saveVaultConfig(root, config);
    const fetchImpl = vi.fn(async () => Response.json(data));
    vi.stubGlobal('fetch', fetchImpl);
    expect(status().llm.health.state).toBe('unverified');
    expect(fetchImpl).not.toHaveBeenCalled();
    const result = await testModel(root, config, { env: {} });
    expect(result?.status).toBe('ok');
    expect(fetchImpl.mock.calls[0][1].body).toContain('MDBRAIN_OK');
    expect(fetchImpl.mock.calls[0][1].body).not.toMatch(/private|vault|CORE.md/);
    const report = status();
    expect(report.llm.health.state).toBe('verified');
    expect(report.tokens.today.totalTokens).toBe(4);
    expect(report.digest.lastSuccess).toBeUndefined();
    expect(collectMdbrainStatus(root, { homeDir: home, now: Date.now() + 25 * hour }).llm.health.state).toBe('unverified');
    config.llm!.baseUrl = 'http://example.invalid/private';
    saveVaultConfig(root, config);
    expect(status().llm.health.state).toBe('unverified');
    expect(JSON.stringify(status())).not.toContain('private');
  });

  it.each([[403, 'auth'], [429, 'quota'], [502, 'unavailable'], [200, 'response']] as const)(
    'categorizes %i without logging service content', async (code, state) => {
      await testModel(root, config, { fetchImpl: async () => Response.json(
        { choices: [{ message: { content: 'private model error' } }] }, { status: code }) });
      expect(status().llm.health.state).toBe(state);
      expect(JSON.stringify(readLogEvents(root))).not.toContain('private');
      expect(renderStatus(status())).toContain('整理模型');
    });

  it('leaves JSON parseable on failed probes and rejects invalid windows before inference', async () => {
    const program = new Command();
    registerStatusCommand(program);
    const fetchImpl = vi.fn(async () => { throw new Error('fetch failed: private'); });
    vi.stubGlobal('fetch', fetchImpl);
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    const initial = process.exitCode;
    try {
      const args = ['status', '--test', '--json', '--path', root];
      await expect(program.parseAsync([...args, '--days', '31'], { from: 'user' })).rejects.toThrow('--days');
      expect(fetchImpl).not.toHaveBeenCalled();
      await program.parseAsync([...args, '--days', '1'], { from: 'user' });
      const report = JSON.parse(output.mock.calls[0][0]);
      expect(report.llm.health.state).toBe('network');
      expect(report.activity.days).toBe(1);
      expect(process.exitCode).toBe(1);
    } finally { process.exitCode = initial; }
  });

  it('does not send tests for current-agent or offline mode', async () => {
    const fetchImpl = vi.fn();
    for (const mode of ['agent', 'offline'] as const) {
      config.digest = { mode };
      await testModel(root, config, { fetchImpl });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('real activity and health', () => {
  it('counts unique sessions, daily watermarks, active and out-of-range work separately', async () => {
    sessions(-72, -1, 0);
    expect(activity()).toMatchObject({ sessions: 1, pending: { count: 1, active: 1, outsideSchedule: 1 } });
    await runDigest({ vaultPath: root, homeDir: home, date: formatDateYmd(new Date(now - 72 * hour)), noLlm: true });
    expect(activity().pending.count).toBe(0);
    await runDigest({ vaultPath: root, homeDir: home, date: today, fetchImpl: async () => new Response('private', { status: 429 }) });
    const report = status();
    expect(report.llm.health.state).toBe('quota');
    expect(report.digest.lastSuccess?.mode).toBe('offline-fallback');
    expect(report.digest.lastOutcome).toBe('failed');
    expect(report.digest.consecutiveFailures).toBe(1);
    expect(JSON.stringify(readLogEvents(root))).not.toContain('private');
    expect(JSON.stringify(report)).not.toContain('private');
  });

  it('keeps skipped dates distinct from failed batches and ignores idle, manual and offline work', () => {
    sessions(-1);
    const events = [event(0, 'skip'), event(-1, 'retry-pending', 'a'), event(-2, 'retry-pending', 'a'),
      event(-3, 'retry-pending', 'b'), event(-4, 'llm', 'c')];
    const health = () => digestHealth(config, events, schedule, activity(), now);
    expect(health()).toMatchObject({ consecutiveFailures: 2, state: 'retry', lastOutcome: 'skipped',
      lastSuccess: { timestamp: stamp(-4) }, counts: { success: 1, failed: 3, skipped: 1, processed: 1 } });
    events.unshift(event(0, 'retry-pending', 'd'));
    expect(health().issue).toBe('failures');
    expect(digestHealth(config, events, { ...schedule, plan: undefined }, activity(), now).issue).toBeUndefined();
    for (const mode of ['offline', 'agent'] as const) {
      config.digest = { mode };
      expect(health().issue).toBeUndefined();
    }
    delete config.digest;
    sessions(0);
    expect(health().issue).toBeUndefined();
  });

  it('detects stalled jobs and backlog only when records are pending', () => {
    const events = [event(-8, 'skip')];
    const health = () => digestHealth(config, events, schedule, activity(), now);
    expect(health().issue).toBeUndefined();
    sessions(-30);
    expect(health().issue).toBe('missed');
    events.unshift(event(-1, 'skip'));
    expect(health().issue).toBe('backlog');
    expect(health().next).toBe(stamp(2));
    expect(digestHealth(config, events, { ...schedule, plan: { ...schedule.plan!, matchesVault: false } },
      activity(), now).issue).toBeUndefined();
  });

  it('does not notify for history that was never covered by the new schedule', () => {
    sessions(-120);
    const plan = { ...schedule.plan!, installedAt: now - 36 * hour };
    const before = collectActivity(config, { days: 7, now, homeDir: home, plan });
    expect(before.pending.beforeSchedule).toBe(1);
    expect(digestHealth(config, [], { ...schedule, plan }, before, now).issue).toBeUndefined();
  });

  it('parses generated schedules including escaped paths and distinguishes another vault', () => {
    installSchedule({ vaultPath: root, homeDir: home, platform: 'darwin', load: false });
    expect(status().schedule.plan).toMatchObject({ matchesVault: true, hour: 22, minute: 30, lookbackDays: 2 });
    const raw = buildCrontabBlock({ command: 'mdbrain', vaultPath: root, schedule: {
      digestIntervalHours: 4, digestHour: 0, digestMinute: 0, digestIdleMinutes: 10, digestLookbackDays: 5,
      consolidateWeekday: 0, consolidateHour: 1, consolidateMinute: 2,
    } });
    expect(parseDigestPlan(raw, 'linux', root)).toMatchObject({ matchesVault: true, intervalHours: 4, idleMinutes: 10 });
    expect(parseDigestPlan(raw, 'linux', home)?.matchesVault).toBe(false);
  });

  it('separates configured MCP, active connections, unknown clients, search results and unreported usage', () => {
    const stop = trackConnection(root, 'codex-mcp-client');
    try {
      expect(liveClients(root, Date.now() + 180000)).toEqual([]);
      for (const hitCount of [0, 3, undefined]) appendLogEvent(root, { type: 'mcp', status: hitCount === undefined ? 'error' : 'ok',
        details: { tool: 'search_memory', hitCount, client: hitCount ? 'codex' : 'unnamed-private' } });
      appendLogEvent(root, { type: 'digest', status: 'ok', details: { mode: 'llm', sessionsProcessed: 1 } });
      const report = status();
      expect(report.mcp).toMatchObject({ totalCalls: 3, hitRate: 0.5, byClient: { codex: 1, unknown: 2 } });
      expect(report.agents.find(a => a.id === 'codex')).toMatchObject({ connected: true, ready: false, mcpCalls: 1 });
      expect(report.tokens.today).toMatchObject({ totalTokens: 0, missing: 1 });
      expect(renderStatus(report)).toContain('未上报');
      expect(JSON.stringify(report)).not.toContain('private');
    } finally { stop(); }
    expect(liveClients(root, Date.now())).toEqual([]);
  });
});

describe('digest notifications', () => {
  it('throttles by vault, day and issue, falls back once, then reports actual recovery once', () => {
    sessions(-35);
    const state = digestHealth(config, [event(-1, 'skip')], schedule, activity(), now);
    const notify = vi.fn(() => false);
    const print = vi.fn();
    const send = (interactive: boolean, at = now, health = state) =>
      deliverDigestAlert(root, health, { now: at, interactive, notify, print });
    send(false);
    send(false);
    expect(print).not.toHaveBeenCalled();
    send(true);
    send(true);
    expect(print).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockReturnValue(true);
    send(false, now + 24 * hour);
    expect(notify).toHaveBeenCalledTimes(2);
    sessions(0);
    send(true, now + 25 * hour, digestHealth(config, [event(25, 'skip')], schedule, activity(), now + 25 * hour));
    expect(notify).toHaveBeenCalledTimes(2);
    sessions();
    const recovered = digestHealth(config, [event(26, 'llm')], schedule, activity(), now + 26 * hour);
    send(true, now + 26 * hour, recovered);
    send(true, now + 27 * hour, recovered);
    expect(notify).toHaveBeenCalledTimes(3);
    expect(notify.mock.calls[2][0]).toContain('恢复');
  });
});
