import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerSetupCommands } from '../src/cli/commands/setup.js';
import { prepareSetup } from '../src/cli/commands/setup-plan.js';
import { loadVaultConfig, saveVaultConfig } from '../src/core/config.js';
import { inspectEnvironment } from '../src/core/doctor.js';
import { initVault } from '../src/core/vault.js';
import { readLogEvents } from '../src/core/logger.js';
import * as schedule from '../src/core/schedule.js';
import * as updateInstall from '../src/core/update-install.js';
import { Updates } from '../src/core/update.js';

// Keep repeated version/login probes deterministic. The actual model test
// still runs the fixture executable and checks what was sent on stdin.
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync(binary: string, args: string[]) {
    if (args.join(' ') === 'login status' && path.basename(binary) === 'codex') {
      return { status: 0, stdout: 'Logged in using ChatGPT', stderr: '' };
    }
    if (args.join(' ') !== '--version') throw new Error('Unexpected setup probe');
    return { status: binary === 'git' ? 1 : 0, stdout: '1.0.0', stderr: '' };
  },
}));

const installSchedule = schedule.installSchedule;
let home: string;
let vault: string;
let initialExit: typeof process.exitCode;
function script(name: string, body: string) {
  fs.writeFileSync(path.join(home, name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
}
function configureCodex(response = 'echo MDBRAIN_OK') {
  script('codex', `[ "$1" = exec ] || exit 1
  /bin/cat > "$HOME/probe"; ${response}`);
}

beforeEach(() => {
  initialExit = process.exitCode;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-setup-'));
  vault = path.join(home, 'vault');
  vi.stubEnv('HOME', home);
  vi.stubEnv('PATH', home);
  vi.stubEnv('MDBRAIN_VAULT', '');
  vi.stubEnv('OPENAI_API_KEY', 'sk-test-private');
  vi.stubEnv('CODEX_HOME', path.join(home,'.codex'));
  configureCodex();
  script('agy', 'echo 1.0.0');
  script('crontab', 'exit 0');
  fs.mkdirSync(path.join(home, '.codex'));
  fs.mkdirSync(path.join(home, '.workbuddy'));
  // Always use isolated launchd files and never invoke the host scheduler.
  const inspect = schedule.getScheduleStatus;
  const install = schedule.installSchedule;
  vi.spyOn(schedule, 'getScheduleStatus').mockImplementation(opts => inspect({ ...opts, homeDir: home, platform: 'darwin' }));
  vi.spyOn(schedule, 'installSchedule').mockImplementation(opts =>
    install({ ...opts, platform: 'darwin', homeDir: home, load: false }));
});
afterEach(() => {
  process.exitCode = initialExit;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

async function cli(...args: string[]) {
  const program = new Command();
  registerSetupCommands(program);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await program.parseAsync([...args, '--path', vault, '--json'], { from: 'user' });
    expect(log).toHaveBeenCalledTimes(1);
    return JSON.parse(log.mock.calls[0][0]);
  } finally { log.mockRestore(); }
}

describe('agent-assisted onboarding', () => {
  it('reports prerequisites, previews client files without inference or writes, and requires consent', async () => {
    const env = await cli('doctor');
    expect(env).toMatchObject({ ok: true, sqlite: true, recommendation: {
      agents: ['codex', 'workbuddy'], digest: 'codex', intervalHours: 3, idleMinutes: 15, notifications: true,
    } });
    expect(JSON.stringify(env)).not.toContain('sk-test-private');
    const preview = await cli('setup', '--dry-run', '--yes');
    expect(preview.plan.changes).toHaveLength(4);
    expect(preview.plan.schedule.action).toBe('install');
    expect((await cli('setup')).needsConfirmation).toBe(true);
    expect(process.exitCode).toBe(2);
    for (const name of ['vault', 'probe', '.mdbrainrc', '.config', '.codex/config.toml', '.workbuddy/mcp.json']) {
      expect(fs.existsSync(path.join(home, name))).toBe(false);
    }
    expect(schedule.installSchedule).not.toHaveBeenCalled();
  });

  it('applies, backs up, verifies, and leaves an existing schedule unchanged on a repeat run', async () => {
    const original = path.join(home, '.codex', 'AGENTS.md');
    fs.writeFileSync(original, 'personal rule');
    const args = ['setup', '--yes', '--agents', 'codex,workbuddy', '--digest', 'codex',
      '--interval-hours', '4', '--idle-minutes', '22', '--updates', 'off', '--notifications', 'off'];
    const result = await cli(...args);
    expect(result).toMatchObject({ ok: true, checks: {
      index: 'ready', model: 'verified', updates: 'off', notifications: false, lastScheduled: null, lastDigest: null,
      schedule: { matchesVault: true, intervalHours: 4, idleMinutes: 22 },
    } });
    expect(result.checks.clients.every((c: any) => c.configured && !c.connected)).toBe(true);
    expect(result.pending.join()).toContain('WorkBuddy');
    expect(fs.readFileSync(result.backups.find((f: string) => f.includes('AGENTS.md')), 'utf8')).toBe('personal rule');
    expect(fs.readFileSync(path.join(home, 'probe'), 'utf8')).not.toMatch(/private|personal rule/);
    expect(readLogEvents(vault, { type: 'model-test' })).toHaveLength(1);
    expect(readLogEvents(vault, { type: 'digest' })).toHaveLength(0);
    const rerun = await cli('setup', '--yes');
    expect(rerun.plan).toMatchObject({ changes: [], updates: 'off', notifications: 'off', digest: 'codex',
      schedule: { action: 'keep', plan: { intervalHours: 4, idleMinutes: 22 } } });
    expect(schedule.installSchedule).toHaveBeenCalledTimes(1);
    expect((await cli(...args)).backups).toEqual([]);
    expect(schedule.installSchedule).toHaveBeenCalledTimes(1);
  });

  it('reports a sanitized model failure before any setup changes', async () => {
    configureCodex('echo "429 private stderr" >&2; exit 1');
    const result = await cli('setup', '--yes');
    expect(process.exitCode).toBe(1);
    expect(result.error.code).toBe('model_quota');
    expect(JSON.stringify(result)).not.toContain('private');
    expect(fs.existsSync(vault)).toBe(false);
    expect(fs.existsSync(path.join(home, '.mdbrainrc'))).toBe(false);
    expect(schedule.installSchedule).not.toHaveBeenCalled();
  });

  it('backs up the Linux crontab, quotes paths and aborts when it cannot read existing jobs', () => {
    const cron = path.join(home, 'cron');
    const previous = '30 8 * * * echo morning\n';
    fs.writeFileSync(cron, previous);
    script('crontab', 'if [ "$1" = -l ]; then /bin/cat "$HOME/cron"; else /bin/cat > "$HOME/cron"; fi');
    const root = path.join(home, "Joe's $notes");
    const opts = { platform: 'linux' as const, homeDir: home, vaultPath: root, command: '/bin/my app',
      nodePath: '/bin/node', digestOnly: true, schedule: { digestIntervalHours: 3 } };
    const result = installSchedule(opts);
    const installed = fs.readFileSync(cron, 'utf8');
    expect(installed).toContain(previous);
    expect(installed).toContain("/bin/node '/bin/my app' digest");
    expect(schedule.parseDigestPlan(installed, 'linux', root)?.matchesVault).toBe(true);
    const backup = result.actions.find(a => a.startsWith('backed up'))!.split(' -> ')[1];
    expect(fs.readFileSync(backup, 'utf8')).toBe(previous);
    script('crontab', 'echo "permission denied" >&2; exit 1');
    expect(() => installSchedule(opts)).toThrow('Cannot read');
    expect(fs.readFileSync(cron, 'utf8')).toBe(installed);
  });

  it('supports client-managed setup and offline setup without inference or automatic schedules', async () => {
    const agent = await cli('setup', '--agents', 'workbuddy', '--digest', 'agent', '--yes');
    expect(agent.checks.model).toBe('client-managed');
    expect(fs.existsSync(path.join(home, '.codex', 'config.toml'))).toBe(false);
    const offline = await cli('setup', '--agents', 'none', '--digest', 'offline', '--yes');
    expect(offline.checks.clients).toHaveLength(0);
    expect(offline.checks.model).toBe('offline');
    expect(fs.existsSync(path.join(home, 'probe'))).toBe(false);
    expect(schedule.installSchedule).not.toHaveBeenCalled();
  });

  it('validates model responses without storing environment keys or changing the selected provider', async () => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: 'MDBRAIN_OK' } }] }));
    vi.stubGlobal('fetch', fetch);
    const result = await cli('setup', '--digest', 'openai', '--model', 'test', '--no-schedule', '--yes');
    expect(result.ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([result, loadVaultConfig(vault), readLogEvents(vault)])).not.toContain('sk-test-private');
    expect(inspectEnvironment(vault).recommendation.digest).toBe('existing');
    expect(result.checks.schedule).toBeNull();
  });

  it('leaves malformed MCP and vault files intact, with no private diagnostics', async () => {
    const file = path.join(home, '.codex', 'config.toml');
    fs.writeFileSync(file, 'private broken config');
    const result = await cli('setup', '--yes');
    expect(result.error.code).toBe('invalid_mcp');
    expect(JSON.stringify(result)).not.toContain('private');
    expect(fs.existsSync(vault)).toBe(false);
    initVault(vault, { initGit: false, updateGlobalRc: false });
    const cfg = path.join(vault, '.mdbrain', 'config.json');
    fs.writeFileSync(cfg, 'private broken config');
    const invalid = await cli('doctor');
    expect(invalid.ok).toBe(false);
    expect(JSON.stringify(invalid)).not.toContain('private');
    expect(fs.readFileSync(cfg, 'utf8')).toBe('private broken config');
    expect(fs.existsSync(path.join(home, 'probe'))).toBe(false);
  });

  it('preserves explicit preferences and refuses to replace another vault’s scheduled job', async () => {
    vi.spyOn(updateInstall, 'globalPackage').mockReturnValue(home);
    expect(inspectEnvironment(vault).recommendation.updates).toBe('auto');
    await new Updates().setMode('notify');
    expect(inspectEnvironment(vault).recommendation.updates).toBe('notify');
    schedule.installSchedule({ vaultPath: path.join(home, 'other'), digestOnly: true });
    const result = await cli('setup', '--interval-hours', '3', '--yes');
    expect(result.error.code).toBe('schedule_conflict');
    expect(fs.existsSync(vault)).toBe(false);
  });

  it('rechecks a changed vault before writing and respects opt-outs', async () => {
    initVault(vault, { initGit: false, updateGlobalRc: false });
    const { apply } = prepareSetup(vault, { digest: 'offline' });
    const config = loadVaultConfig(vault);
    config.agents.workbuddy = false;
    saveVaultConfig(vault, config);
    await expect(apply()).rejects.toThrow('已变更');
    expect(inspectEnvironment(vault).recommendation.agents).toEqual(['codex']);
    expect(fs.existsSync(path.join(home, '.mdbrainrc'))).toBe(false);
  });

  it.each([
    ['--agents', 'unknown'], ['--digest', 'invalid'], ['--updates', 'auto'], ['--notifications', 'yes'],
    ['--interval-hours', '0'], ['--interval-hours', '3.1'], ['--idle-minutes', '-1'],
    ['--digest', 'agent', '--interval-hours', '3'], ['--digest', 'ollama'],
    ['--no-schedule', '--interval-hours', '1'], ['--digest', 'existing'],
  ])('refuses invalid configuration %s %s without side effects', async (...args) => {
    expect((await cli('setup', '--yes', ...args)).ok).toBe(false);
    expect(fs.existsSync(vault)).toBe(false);
    expect(fs.existsSync(path.join(home, 'probe'))).toBe(false);
  });
});
