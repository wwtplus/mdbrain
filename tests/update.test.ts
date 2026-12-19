import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerUpdateCommand } from '../src/cli/commands/update.js';
import { Updates } from '../src/core/update.js';
import { globalPackage, isNewer, VERSION } from '../src/core/update-install.js';
import * as notices from '../src/core/notifications.js';

const [major, minor, patch] = VERSION.split('.').map(Number);
const newer = [major, minor, patch + 1].join('.');
const majorRelease = [major + 1, 0, 0].join('.');
const day = 86_400_000;
let home: string;
let dir: string;
let entry: string;
let updates: Updates;
let settings: string;
let now: number;
let latest: string;
const fetchMock = vi.fn();
const desktop = vi.fn();
const calls = () => fs.existsSync(path.join(home, 'calls'))
  ? fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n') : [];

function seed(version: string) {
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'mdbrain-cli', version }));
  fs.writeFileSync(entry, 'console.log(' + JSON.stringify(version) + ')');
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-updates-')));
  dir = path.join(home, 'node_modules/mdbrain-cli');
  entry = path.join(dir, 'dist/cli/index.js');
  settings = path.join(home, '.config/mdbrain/updates.json');
  updates = new Updates(home, entry);
  seed(VERSION);
  // The only npm visible to the updater is this disposable executable.
  vi.stubEnv('HOME', home);
  vi.stubEnv('PATH', home);
  fs.writeFileSync(path.join(home, 'npm'), `#!${process.execPath}
const fs = require('node:fs');
const root = process.env.HOME + '/node_modules';
const dir = root + '/mdbrain-cli';
if (process.argv[2] === 'root') { console.log(root); process.exit(0); }
if (process.argv[2] !== 'install' || process.argv[3] !== '-g') process.exit(2);
const version = process.argv[4].split('@')[1];
fs.appendFileSync(process.env.HOME + '/calls', version + '\\n');
if (process.env.FAULT === 'install') process.exit(1);
fs.writeFileSync(dir + '/package.json', JSON.stringify({name: 'mdbrain-cli', version}));
const bad = process.env.FAULT === 'all' || process.env.FAULT === version;
fs.writeFileSync(dir + '/dist/cli/index.js', bad ? 'process.exit(1)' : 'console.log("' + version + '")');
`, { mode: 0o700 });
  latest = newer;
  now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  desktop.mockReset().mockReturnValue(true);
  vi.spyOn(notices, 'notifyDesktop').mockImplementation(desktop);
  fetchMock.mockReset().mockImplementation(async () => Response.json({ name: 'mdbrain-cli', version: latest }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('user update policy', () => {
  it('compares stable releases numerically', () => {
    expect(isNewer('0.2.9', '0.2.10')).toBe(true);
    for (const v of ['0.2.9', '0.1.99', '0.3.0-rc.1', '0.3.0;echo', '01.0.0']) {
      expect(isNewer('0.2.9', v)).toBe(false);
    }
  });

  it('offers auto by default only on an interactive first setup, preserving existing choices', async () => {
    const ask = vi.fn(async () => '');
    expect(updates.status().mode).toBe('notify');
    await updates.configure(ask, vi.fn());
    expect(updates.status().mode).toBe('auto');
    await updates.setMode('notify');
    await updates.configure(ask, vi.fn());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(updates.status().mode).toBe('notify');
    expect(fs.readdirSync(path.dirname(settings)).some((name) => name.startsWith('updates.json.bak.'))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('will not install into a linked checkout, even through the global npm bin', async () => {
    const source = path.join(home, 'checkout');
    fs.renameSync(dir, source);
    fs.symlinkSync(source, dir);
    expect(globalPackage(entry)).toBeUndefined();
    const ask = vi.fn();
    await updates.configure(ask, vi.fn());
    expect(ask).not.toHaveBeenCalled();
    await expect(updates.run('install')).rejects.toThrow(/npm/);
    await expect(updates.setMode('auto')).rejects.toThrow(/npm/);
    await updates.run('cli');
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await updates.run('check'))?.result).toBe('available');
    expect(calls()).toEqual([]);
  });

  it('honors off, permits manual checks, and fails closed for malformed preferences', async () => {
    await updates.configure(async () => '3', vi.fn());
    await updates.run('schedule');
    expect(fetchMock).not.toHaveBeenCalled();
    await updates.run('check');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fs.writeFileSync(settings, '{"mode":"auto"');
    expect(updates.status().mode).toBe('invalid');
    await expect(updates.run('cli')).rejects.toThrow(/更新设置/);
    expect(calls()).toEqual([]);
  });

  it('throttles failures, respects live locks and recovers stale locks and corrupt caches', async () => {
    const lock = path.join(home, '.cache/mdbrain/update.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, 'held');
    await expect(updates.run('check')).rejects.toThrow(/正在执行/);
    fs.utimesSync(lock, new Date(0), new Date(0));
    fs.writeFileSync(path.join(home, '.cache/mdbrain/updates.json'), 'bad');
    fetchMock.mockRejectedValueOnce(new Error('private network error'));
    expect((await updates.run('cli'))?.result).toBe('check-failed');
    expect(fs.existsSync(lock)).toBe(false);
    await updates.run('schedule');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(desktop).not.toHaveBeenCalled();
    expect(JSON.stringify(updates.history())).not.toContain('private');
  });

  it('reminds once for each new major version without auto-installing', async () => {
    latest = majorRelease;
    await updates.setMode('auto');
    await updates.run('schedule');
    now += day;
    await updates.run('cli');
    expect(desktop).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([]);
    await updates.run('install');
    expect(calls()).toEqual([majorRelease]);
    expect(desktop).toHaveBeenCalledTimes(1);
  });

  it('delivers pending reminders on the next terminal invocation, even within 24 hours', async () => {
    desktop.mockReturnValue(false);
    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    await updates.run('schedule');
    expect(updates.history()[0].channel).toBe('pending');
    expect(output).not.toHaveBeenCalled();
    await updates.run('cli');
    await updates.run('cli');
    now += day;
    await updates.run('schedule');
    expect(desktop).toHaveBeenCalledTimes(1);
    expect(output).toHaveBeenCalledTimes(1);
    expect(output.mock.calls[0][0]).toContain(newer);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(calls()).toEqual([]);
  });

  it('clears pending notifications when disabled', async () => {
    desktop.mockReturnValue(false);
    await updates.run('schedule');
    await updates.setMode('off');
    expect(updates.history()[0].channel).toBe('cleared');
  });

  it('installs the checked release and sends one success event, even with concurrent callers', async () => {
    await updates.setMode('auto');
    const first = updates.run('schedule');
    await expect(updates.run('cli')).rejects.toThrow(/正在执行/);
    expect(await first).toMatchObject({ result: 'installed', target: newer, channel: 'desktop' });
    expect(desktop).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([newer]);
    expect(updates.status().lastChange?.result).toBe('installed');
  });

  it.each([
    ['install', 'install', 'unchanged'],
    [newer, 'verify', 'restored'],
    ['all', 'verify', 'manual'],
  ])('handles %s failure and checks the recovery outcome', async (fault, stage, recovery) => {
    vi.stubEnv('FAULT', fault);
    await updates.setMode('auto');
    expect(await updates.run('schedule')).toMatchObject({ result: 'failed', stage, recovery });
    expect(calls()).toEqual(fault === 'install' ? [newer] : [newer, VERSION]);
    expect(desktop).toHaveBeenCalledTimes(1);
  });

  it('does not invoke the installer if the journal cannot be written', async () => {
    fs.writeFileSync(path.join(home, '.local'), 'not a directory');
    await expect(updates.run('install')).rejects.toThrow();
    expect(calls()).toEqual([]);
  });

  it('does not reinstall a skipped target automatically but allows an explicit upgrade', async () => {
    await updates.setMode('auto');
    fs.writeFileSync(settings, JSON.stringify({ mode: 'auto', skipped: newer }));
    expect((await updates.run('schedule'))?.result).toBe('skipped');
    expect(calls()).toEqual([]);
    expect((await updates.run('install'))?.result).toBe('installed');
    expect(updates.status().skipped).toBeUndefined();
  });

  it('rolls back to a verified version and records the skipped release', async () => {
    await updates.setMode('auto');
    const state = path.join(home, '.local/state/mdbrain/updates.json');
    fs.mkdirSync(path.dirname(state), { recursive: true });
    const prior = '0.0.0';
    fs.writeFileSync(state, JSON.stringify({ previous: { from: VERSION, to: prior }, history: [] }));
    expect((await updates.run('rollback'))?.result).toBe('rolled-back');
    expect(calls()).toEqual([prior]);
    expect(updates.status().skipped).toBe(VERSION);
    expect(desktop).not.toHaveBeenCalled();
  });
});

describe('automatic check triggers', () => {
  it.each([
    ['mcp', true, false, undefined],
    ['init', true, false, undefined],
    ['status --json', true, false, undefined],
    ['sync --dry-run', true, false, undefined],
    ['digest --no-llm', true, false, undefined],
    ['digest --trigger schedule', false, true, undefined],
    ['digest --trigger schedule', false, false, 'schedule'],
    ['logs', false, false, undefined],
    ['logs', true, false, 'cli'],
  ] as const)('runs the correct hook for %s (tty=%s ci=%s)', async (input, tty, ci, expected) => {
    vi.stubEnv('CI', ci ? 'true' : '');
    const program = new Command();
    registerUpdateCommand(program);
    const args = input.split(' ');
    program.command(args[0]).option('--json').option('--dry-run').option('--no-llm')
      .option('--trigger <source>').action(() => {});
    const run = vi.spyOn(Updates.prototype, 'run').mockRejectedValue(new Error('offline'));
    const streams = [process.stdout, process.stderr];
    const originals = streams.map((s) => Object.getOwnPropertyDescriptor(s, 'isTTY'));
    try {
      for (const stream of streams) Object.defineProperty(stream, 'isTTY', { configurable: true, value: tty });
      await program.parseAsync(args, { from: 'user' });
      if (expected) expect(run).toHaveBeenCalledWith(expected);
      else expect(run).not.toHaveBeenCalled();
    } finally {
      streams.forEach((stream, i) => {
        const descriptor = originals[i];
        if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
        else Reflect.deleteProperty(stream, 'isTTY');
      });
    }
  });
});
