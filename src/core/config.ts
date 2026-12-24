import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { CliProvider } from '../pipeline/cli-provider.js';
import type { LlmConfig } from '../pipeline/llm.js';
import { backupFileBeforeModify } from './symlink.js';

export interface MdbrainRc {
  vaultPath: string;
}

export interface MdbrainConfig {
  version: number;
  vaultPath: string;
  mcp: {
    command: string;
    args: string[];
  };
  agents: {
    claudeCode: boolean;
    codex: boolean;
    antigravity: boolean;
    opencode: boolean;
    deepseekHarness: boolean;
    workbuddy?: boolean;
  };
  llm?: LlmConfig;
  digest?: {
    mode?: CliProvider | 'agent' | 'offline';
    gitRepos?: string[];
    notifications?: boolean;
  };
}

export const DEFAULT_VAULT_DIRNAME = 'mdbrain';
export const INTERNAL_DIRNAME = '.mdbrain';
export const CONFIG_FILENAME = 'config.json';
export const INDEX_FILENAME = 'index.sqlite';
export const GLOBAL_RC_FILENAME = '.mdbrainrc';

export function expandHome(inputPath: string, homeDir = os.homedir()): string {
  if (inputPath === '~') {
    return homeDir;
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(homeDir, inputPath.slice(2));
  }
  return inputPath;
}

export function getGlobalRcPath(homeDir = os.homedir()): string {
  return path.join(homeDir, GLOBAL_RC_FILENAME);
}

export function readGlobalRc(homeDir = os.homedir()): MdbrainRc | null {
  const rcPath = getGlobalRcPath(homeDir);
  if (!fs.existsSync(rcPath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(rcPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<MdbrainRc>;
    if (typeof parsed.vaultPath === 'string' && parsed.vaultPath.trim().length > 0) {
      return { vaultPath: path.resolve(expandHome(parsed.vaultPath.trim(), homeDir)) };
    }
    return null;
  } catch {
    return null;
  }
}

function writeConfigFile(file: string, value: unknown): void {
  const content = `${JSON.stringify(value, null, 2)}\n`;
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, 'utf8') === content) return;
    const backup = backupFileBeforeModify(file);
    if (backup) fs.chmodSync(backup, 0o600);
    fs.chmodSync(file, 0o600);
  }
  fs.writeFileSync(file, content, { mode: 0o600 });
}

export function writeGlobalRc(vaultPath: string, homeDir = os.homedir()): string {
  const rcPath = getGlobalRcPath(homeDir);
  const resolved = path.resolve(expandHome(vaultPath, homeDir));
  const payload: MdbrainRc = { vaultPath: resolved };
  writeConfigFile(rcPath, payload);
  return rcPath;
}

export function resolveVaultPath(options?: {
  vaultPath?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const homeDir = options?.homeDir ?? os.homedir();
  const env = options?.env ?? process.env;

  if (options?.vaultPath && options.vaultPath.trim().length > 0) {
    return path.resolve(expandHome(options.vaultPath.trim(), homeDir));
  }

  if (env.MDBRAIN_VAULT && env.MDBRAIN_VAULT.trim().length > 0) {
    return path.resolve(expandHome(env.MDBRAIN_VAULT.trim(), homeDir));
  }

  const rc = readGlobalRc(homeDir);
  if (rc) {
    return rc.vaultPath;
  }

  return path.resolve(path.join(homeDir, DEFAULT_VAULT_DIRNAME));
}

export function getInternalDir(vaultPath: string): string {
  return path.join(vaultPath, INTERNAL_DIRNAME);
}

export function getVaultConfigPath(vaultPath: string): string {
  return path.join(getInternalDir(vaultPath), CONFIG_FILENAME);
}

export function getIndexDbPath(vaultPath: string): string {
  return path.join(getInternalDir(vaultPath), INDEX_FILENAME);
}

export function createDefaultConfig(vaultPath: string): MdbrainConfig {
  return {
    version: 1,
    vaultPath: path.resolve(vaultPath),
    mcp: {
      command: 'mdbrain',
      args: ['mcp'],
    },
    agents: {
      claudeCode: true,
      codex: true,
      antigravity: true,
      opencode: true,
      deepseekHarness: true,
      workbuddy: true,
    },
  };
}

export function loadVaultConfig(vaultPath: string): MdbrainConfig {
  const configPath = getVaultConfigPath(vaultPath);
  const defaults = createDefaultConfig(vaultPath);

  if (!fs.existsSync(configPath)) {
    return defaults;
  }

  const raw = fs.readFileSync(configPath, 'utf8');
  try {
    const parsed = JSON.parse(raw) as Partial<MdbrainConfig>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected a JSON object');
    }
    const mode = parsed.digest?.mode;
    if (mode !== undefined && !['codex', 'agy', 'agent', 'offline'].includes(mode)) {
      throw new Error('Invalid digest mode');
    }
    return {
      ...parsed,
      version: typeof parsed.version === 'number' ? parsed.version : defaults.version,
      vaultPath: path.resolve(vaultPath),
      mcp: {
        ...parsed.mcp,
        command: parsed.mcp?.command || defaults.mcp.command,
        args: Array.isArray(parsed.mcp?.args) ? parsed.mcp.args : defaults.mcp.args,
      },
      agents: {
        ...parsed.agents,
        claudeCode: parsed.agents?.claudeCode ?? defaults.agents.claudeCode,
        codex: parsed.agents?.codex ?? defaults.agents.codex,
        antigravity: parsed.agents?.antigravity ?? defaults.agents.antigravity,
        opencode: parsed.agents?.opencode ?? defaults.agents.opencode,
        deepseekHarness: parsed.agents?.deepseekHarness ?? defaults.agents.deepseekHarness,
        workbuddy: parsed.agents?.workbuddy ?? defaults.agents.workbuddy,
      },
      llm: parsed.llm,
      digest: parsed.digest,
    };
  } catch {
    // Parser diagnostics may include fragments of a locally stored API key.
    throw new Error(`Invalid JSON configuration at ${configPath}. Fix the file before retrying. Original file kept.`);
  }
}

export function isVaultConfigTracked(vaultPath: string): boolean {
  try {
    const tracked = execFileSync('git', ['ls-files', '--', `${INTERNAL_DIRNAME}/${CONFIG_FILENAME}`], {
      cwd: vaultPath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    return tracked.length > 0;
  } catch {
    // A vault can run without Git.
    return false;
  }
}

export function saveVaultConfig(vaultPath: string, config: MdbrainConfig): string {
  const internalDir = getInternalDir(vaultPath);
  fs.mkdirSync(internalDir, { recursive: true });
  const configPath = getVaultConfigPath(vaultPath);
  if (config.llm?.apiKey && isVaultConfigTracked(vaultPath)) {
    throw new Error(`Refusing to save an API key in Git-tracked ${configPath}. Use an environment variable instead.`);
  }
  writeConfigFile(configPath, config);
  return configPath;
}
