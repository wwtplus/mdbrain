import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LlmConfig } from '../pipeline/llm.js';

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
  };
  llm?: LlmConfig;
  digest?: {
    gitRepos?: string[];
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

export function writeGlobalRc(vaultPath: string, homeDir = os.homedir()): string {
  const rcPath = getGlobalRcPath(homeDir);
  const resolved = path.resolve(expandHome(vaultPath, homeDir));
  const payload: MdbrainRc = { vaultPath: resolved };
  fs.writeFileSync(rcPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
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
    },
  };
}

export function loadVaultConfig(vaultPath: string): MdbrainConfig {
  const configPath = getVaultConfigPath(vaultPath);
  const defaults = createDefaultConfig(vaultPath);

  if (!fs.existsSync(configPath)) {
    return defaults;
  }

  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<MdbrainConfig>;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : defaults.version,
      vaultPath: path.resolve(vaultPath),
      mcp: {
        command: parsed.mcp?.command || defaults.mcp.command,
        args: Array.isArray(parsed.mcp?.args) ? parsed.mcp.args : defaults.mcp.args,
      },
      agents: {
        claudeCode: parsed.agents?.claudeCode ?? defaults.agents.claudeCode,
        codex: parsed.agents?.codex ?? defaults.agents.codex,
        antigravity: parsed.agents?.antigravity ?? defaults.agents.antigravity,
        opencode: parsed.agents?.opencode ?? defaults.agents.opencode,
        deepseekHarness: parsed.agents?.deepseekHarness ?? defaults.agents.deepseekHarness,
      },
      llm: parsed.llm,
      digest: parsed.digest,
    };
  } catch {
    return defaults;
  }
}

export function saveVaultConfig(vaultPath: string, config: MdbrainConfig): string {
  const internalDir = getInternalDir(vaultPath);
  fs.mkdirSync(internalDir, { recursive: true });
  const configPath = getVaultConfigPath(vaultPath);
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return configPath;
}
