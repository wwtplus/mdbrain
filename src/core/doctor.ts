import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { probeCli } from '../pipeline/cli-provider.js';
import { resolveApiKey } from '../pipeline/llm.js';
import { getVaultConfigPath, isVaultConfigTracked, loadVaultConfig, readGlobalRc } from './config.js';
import { getScheduleStatus } from './schedule.js';
import { detectAgent, getAgentTargets } from './sync.js';
import { Updates } from './update.js';
import { globalPackage, VERSION } from './update-install.js';

function version(binary: string) {
  const result = spawnSync(binary, ['--version'], {
    encoding: 'utf8', timeout: 3000, cwd: os.homedir(), stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) return null;
  return result.stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? 'available';
}

function sqliteAvailable() {
  try {
    const db = new Database(':memory:');
    try { db.exec('CREATE VIRTUAL TABLE probe USING fts5(body)'); }
    finally { db.close(); }
    return true;
  } catch { return false; }
}

function writableDirectory(dir: string) {
  try {
    while (!fs.existsSync(dir)) {
      const parent = path.dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
    return fs.statSync(dir).isDirectory();
  } catch { return false; }
}

export function inspectEnvironment(root: string) {
  const home = os.homedir();
  const config = loadVaultConfig(root);
  const initialized = fs.existsSync(path.join(root, 'CORE.md'));
  const configured = fs.existsSync(getVaultConfigPath(root));
  const existing = initialized || configured;
  const updates = new Updates();
  const installedGlobally = Boolean(globalPackage());
  const current = updates.status().mode;
  const clients = getAgentTargets().map(t => ({
    id: t.id, name: t.displayName, detected: detectAgent(t),
    enabled: t.id !== 'workbuddy' || config.agents.workbuddy !== false,
  }));
  const agents = clients.filter(c => c.detected && c.enabled).map(c => c.id);
  const codex = probeCli('codex');
  const agy = probeCli('agy');
  const ollama = process.env.OLLAMA_HOST ? null : version('ollama');
  const api = (['openai', 'anthropic', 'gemini'] as const).map(provider => ({
    provider, keyAvailable: Boolean(resolveApiKey({ provider, model: '' })),
  }));
  const schedule = getScheduleStatus({ vaultPath: root });
  const schedulerAvailable = process.platform === 'darwin' ? fs.existsSync('/bin/launchctl') :
    process.platform === 'linux' && (process.env.PATH ?? '').split(path.delimiter)
      .some(dir => path.isAbsolute(dir) && fs.existsSync(path.join(dir, 'crontab')));
  const digest = existing ? config.digest?.mode ?? (config.llm ? 'existing' : 'offline') :
    codex.login === 'chatgpt' ? 'codex' : agy.status === 'runnable' ? 'agy' :
    agents.length ? 'agent' : 'offline';
  const node = process.versions.node;
  const sqlite = sqliteAvailable();
  const writable = writableDirectory(path.join(root, '.mdbrain'));
  const eligible = schedulerAvailable && !schedule.digestInstalled && !existing;
  const ok = Number(node.split('.')[0]) >= 20 && sqlite && writable;
  return {
    ok, version: VERSION, platform: process.platform, arch: process.arch,
    node, npm: version('npm'), git: version('git'), sqlite, installedGlobally,
    vault: { path: root, initialized, configured, writable, previousDefault: readGlobalRc()?.vaultPath,
      configTracked: configured && isVaultConfigTracked(root) },
    clients, models: { codex, agy, ollama, api,
      existing: config.llm ? { provider: config.llm.provider, model: config.llm.model,
        keyAvailable: config.llm.provider === 'ollama' || Boolean(resolveApiKey(config.llm)) } : undefined },
    schedule, schedulerAvailable, updateMode: current,
    recommendation: {
      agents, digest,
      intervalHours: schedule.plan?.matchesVault ? schedule.plan.intervalHours :
        eligible && ['codex', 'agy'].includes(digest) ? 3 : undefined,
      idleMinutes: schedule.plan?.matchesVault ? schedule.plan.idleMinutes : 15,
      updates: !existing && installedGlobally && !updates.hasPreferences() ? 'auto' as const : current,
      notifications: config.digest?.notifications !== false,
    },
  };
}

export type EnvironmentReport = ReturnType<typeof inspectEnvironment>;
