import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';
import { loadVaultConfig } from './config.js';
import { appendLogEvent } from './logger.js';
import {
  backupFileBeforeModify,
  ensureSymlink,
  type SymlinkResult,
} from './symlink.js';

export type AgentId =
  | 'claude-code'
  | 'codex'
  | 'antigravity'
  | 'opencode'
  | 'deepseek-harness'
  | 'workbuddy';

export interface AgentTarget {
  id: AgentId;
  displayName: string;
  detectPaths: string[];
  requireDirectory?: boolean;
  ruleTargetPath: string;
  skillsDir: string;
  mcpConfigPath: string;
  mcpFormat: 'claude-json' | 'codex-toml' | 'antigravity-json' | 'opencode-json' | 'dsh-yaml' | 'workbuddy-json';
}

export type McpSyncStatus =
  | 'unchanged'
  | 'created'
  | 'updated'
  | 'would_create'
  | 'would_update'
  | 'error';

export interface McpSyncResult {
  status: McpSyncStatus;
  configPath: string;
  backupPath?: string;
  error?: string;
}

export interface AgentSyncResult {
  agent: AgentId;
  displayName: string;
  detected: boolean;
  rule?: SymlinkResult;
  skills: Array<{ name: string; result: SymlinkResult }>;
  mcp?: McpSyncResult;
}

export interface SyncAllOptions {
  vaultPath: string;
  homeDir?: string;
  dryRun?: boolean;
  agents?: AgentId[];
  previewInitialization?: boolean;
  mcpCommand?: string;
  mcpArgs?: string[];
  now?: Date;
}

export interface SyncAllResult {
  vaultPath: string;
  dryRun: boolean;
  approvedSkills: string[];
  agents: AgentSyncResult[];
}

export function getAgentTargets(homeDir = os.homedir()): AgentTarget[] {
  return [
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      detectPaths: [path.join(homeDir, '.claude'), path.join(homeDir, '.claude.json')],
      ruleTargetPath: path.join(homeDir, '.claude', 'CLAUDE.md'),
      skillsDir: path.join(homeDir, '.claude', 'skills'),
      mcpConfigPath: path.join(homeDir, '.claude.json'),
      mcpFormat: 'claude-json',
    },
    {
      id: 'codex',
      displayName: 'Codex',
      detectPaths: [path.join(homeDir, '.codex')],
      ruleTargetPath: path.join(homeDir, '.codex', 'AGENTS.md'),
      skillsDir: path.join(homeDir, '.codex', 'skills'),
      mcpConfigPath: path.join(homeDir, '.codex', 'config.toml'),
      mcpFormat: 'codex-toml',
    },
    {
      id: 'antigravity',
      displayName: 'Antigravity',
      detectPaths: [
        path.join(homeDir, '.gemini', 'antigravity-cli'),
        path.join(homeDir, '.gemini', 'config'),
        path.join(homeDir, '.gemini', 'antigravity'),
      ],
      ruleTargetPath: path.join(homeDir, '.gemini', 'config', 'GEMINI.md'),
      skillsDir: path.join(homeDir, '.gemini', 'config', 'skills'),
      mcpConfigPath: path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
      mcpFormat: 'antigravity-json',
    },
    {
      id: 'opencode',
      displayName: 'OpenCode',
      detectPaths: [path.join(homeDir, '.config', 'opencode')],
      ruleTargetPath: path.join(homeDir, '.config', 'opencode', 'AGENTS.md'),
      skillsDir: path.join(homeDir, '.config', 'opencode', 'skills'),
      mcpConfigPath: path.join(homeDir, '.config', 'opencode', 'opencode.json'),
      mcpFormat: 'opencode-json',
    },
    {
      id: 'deepseek-harness',
      displayName: 'DeepSeek Harness',
      detectPaths: [path.join(homeDir, '.dsh')],
      requireDirectory: true,
      ruleTargetPath: path.join(homeDir, '.dsh', 'AGENTS.md'),
      skillsDir: path.join(homeDir, '.dsh', 'skills'),
      mcpConfigPath: path.join(homeDir, '.dsh', 'profiles', 'web', 'cordis.patch.yml'),
      mcpFormat: 'dsh-yaml',
    },
    {
      id: 'workbuddy',
      displayName: 'WorkBuddy',
      detectPaths: [path.join(homeDir, '.workbuddy')],
      requireDirectory: true,
      ruleTargetPath: path.join(homeDir, '.workbuddy', 'rules', 'mdbrain.md'),
      skillsDir: path.join(homeDir, '.workbuddy', 'skills'),
      mcpConfigPath: path.join(homeDir, '.workbuddy', 'mcp.json'),
      mcpFormat: 'workbuddy-json',
    },
  ];
}

export function detectAgent(target: AgentTarget): boolean {
  return target.detectPaths.some((p) => {
    if (!fs.existsSync(p)) return false;
    if (target.requireDirectory) {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    }
    return true;
  });
}

/**
 * Lists approved skill directories under `<vault>/skills/`.
 * Explicitly ignores `<vault>/skills-inbox/` so unapproved drafts are never synced.
 */
export function listApprovedSkills(vaultPath: string): Array<{ name: string; sourceDir: string }> {
  const skillsRoot = path.join(path.resolve(vaultPath), 'skills');
  if (!fs.existsSync(skillsRoot)) {
    return [];
  }

  const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
  const approved: Array<{ name: string; sourceDir: string }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue;
    }
    const sourceDir = path.join(skillsRoot, entry.name);
    approved.push({ name: entry.name, sourceDir });
  }

  approved.sort((a, b) => a.name.localeCompare(b.name));
  return approved;
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function syncJsonMcpConfig(
  configPath: string,
  topKey: 'mcpServers' | 'mcp',
  desiredEntry: Record<string, unknown>,
  options: { dryRun: boolean; now: Date; preserveServerOptions?: boolean },
): McpSyncResult {
  const exists = fs.existsSync(configPath);
  let rootObj: Record<string, unknown> = {};

  if (exists) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8').trim();
      if (raw.length > 0) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          rootObj = parsed as Record<string, unknown>;
        } else {
          return {
            status: 'error',
            configPath,
            error: 'Existing JSON config is not an object; skipping to avoid data loss.',
          };
        }
      }
    } catch {
      // JSON.parse diagnostics can contain credentials from another connector.
      return {
        status: 'error',
        configPath,
        error: 'Cannot read or parse existing JSON config. Original file kept.',
      };
    }
  }

  const section = rootObj[topKey];
  if (section !== undefined && (!section || typeof section !== 'object' || Array.isArray(section))) {
    return { status: 'error', configPath, error: `Expected an object at ${topKey}. Original file kept.` };
  }
  const existingSection = (section ?? {}) as Record<string, unknown>;
  if (options.preserveServerOptions && existingSection.mdbrain !== undefined) {
    const current = existingSection.mdbrain;
    if (!current || typeof current !== 'object' || Array.isArray(current) || 'url' in current) {
      return { status: 'error', configPath, error: 'Unexpected mdbrain server configuration. Original file kept.' };
    }
    // Keep client preferences, environment variables and disabled tools across syncs.
    desiredEntry = { ...current, ...desiredEntry };
  }

  if (deepEqualJson(existingSection.mdbrain, desiredEntry)) {
    return {
      status: 'unchanged',
      configPath,
    };
  }

  const nextObj: Record<string, unknown> = {
    ...rootObj,
    [topKey]: {
      ...existingSection,
      mdbrain: desiredEntry,
    },
  };

  if (options.dryRun) {
    const backupPath = exists
      ? backupFileBeforeModify(configPath, { dryRun: true, now: options.now })
      : undefined;
    return {
      status: exists ? 'would_update' : 'would_create',
      configPath,
      backupPath,
    };
  }

  const backupPath = exists
    ? backupFileBeforeModify(configPath, { dryRun: false, now: options.now })
    : undefined;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(nextObj, null, 2)}\n`, 'utf8');

  return {
    status: exists ? 'updated' : 'created',
    configPath,
    backupPath,
  };
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}

function buildCodexMcpBlock(command: string, args: string[]): string {
  const argsLiteral = `[${args.map(formatTomlString).join(', ')}]`;
  return `[mcp_servers.mdbrain]\ncommand = ${formatTomlString(command)}\nargs = ${argsLiteral}\n`;
}

function syncCodexTomlMcpConfig(
  configPath: string,
  command: string,
  args: string[],
  options: { dryRun: boolean; now: Date },
): McpSyncResult {
  const exists = fs.existsSync(configPath);
  let raw = '';

  if (exists) {
    raw = fs.readFileSync(configPath, 'utf8');
    try {
      const parsed = parseToml(raw) as Record<string, unknown>;
      const servers = parsed.mcp_servers as Record<string, unknown> | undefined;
      const current = servers?.mdbrain as Record<string, unknown> | undefined;
      if (
        current &&
        current.command === command &&
        Array.isArray(current.args) &&
        deepEqualJson(current.args, args)
      ) {
        return {
          status: 'unchanged',
          configPath,
        };
      }
    } catch (err) {
      return {
        status: 'error',
        configPath,
        error: 'Failed to parse existing TOML config. Original file kept.',
      };
    }
  }

  const block = buildCodexMcpBlock(command, args);
  const sectionRe = /^\[mcp_servers\.mdbrain\]\r?\n(?:(?!^\[)[\s\S])*/m;
  let nextContent: string;

  if (sectionRe.test(raw)) {
    nextContent = raw.replace(sectionRe, block);
  } else if (raw.trim().length === 0) {
    nextContent = block;
  } else {
    nextContent = `${raw.trimEnd()}\n\n${block}`;
  }

  if (options.dryRun) {
    const backupPath = exists
      ? backupFileBeforeModify(configPath, { dryRun: true, now: options.now })
      : undefined;
    return {
      status: exists ? 'would_update' : 'would_create',
      configPath,
      backupPath,
    };
  }

  const backupPath = exists
    ? backupFileBeforeModify(configPath, { dryRun: false, now: options.now })
    : undefined;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, nextContent, 'utf8');

  return {
    status: exists ? 'updated' : 'created',
    configPath,
    backupPath,
  };
}

function buildDshMcpYamlBlock(command: string, args: string[]): string {
  const argsYaml = args.map((a) => `          - ${JSON.stringify(a)}`).join('\n');
  return [
    '- insert:',
    '    - id: mcp-server-mdbrain',
    "      name: '@deepseek-ai/dsh-mcp-manager/server'",
    '      config:',
    '        serverName: mdbrain',
    '        transport: stdio',
    `        command: ${JSON.stringify(command)}`,
    '        args:',
    argsYaml,
  ].join('\n');
}

function syncDshYamlMcpConfig(
  configPath: string,
  command: string,
  args: string[],
  options: { dryRun: boolean; now: Date },
): McpSyncResult {
  const exists = fs.existsSync(configPath);
  const raw = exists ? fs.readFileSync(configPath, 'utf8') : '';
  const desiredBlock = buildDshMcpYamlBlock(command, args);

  // Idempotency check: exact managed block already present
  if (raw.includes(desiredBlock)) {
    return {
      status: 'unchanged',
      configPath,
    };
  }

  let nextContent: string;
  const managedRe =
    /- insert:\r?\n\s+- id: mcp-server-mdbrain[\s\S]*?(?=\r?\n(?:- |\S)|\s*$)/;
  const trimmedNoComments = raw
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n')
    .trim();

  if (managedRe.test(raw)) {
    nextContent = raw.replace(managedRe, desiredBlock);
    if (!nextContent.endsWith('\n')) nextContent += '\n';
  } else if (trimmedNoComments === '' || trimmedNoComments === '[]') {
    const commentHeader = raw
      .split('\n')
      .filter((l) => l.trim().startsWith('#'))
      .join('\n');
    nextContent = commentHeader ? `${commentHeader}\n${desiredBlock}\n` : `${desiredBlock}\n`;
  } else {
    nextContent = `${raw.trimEnd()}\n\n${desiredBlock}\n`;
  }

  if (options.dryRun) {
    const backupPath = exists
      ? backupFileBeforeModify(configPath, { dryRun: true, now: options.now })
      : undefined;
    return {
      status: exists ? 'would_update' : 'would_create',
      configPath,
      backupPath,
    };
  }

  const backupPath = exists
    ? backupFileBeforeModify(configPath, { dryRun: false, now: options.now })
    : undefined;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, nextContent, 'utf8');

  return {
    status: exists ? 'updated' : 'created',
    configPath,
    backupPath,
  };
}

// The desktop app may not inherit the interactive shell's PATH or MDBRAIN_VAULT.
// tsup bundles this module into both dist/index.js and dist/cli/index.js.
function workBuddyServer(command: string, args: string[], vaultPath: string) {
  if (command !== 'mdbrain' || args.length !== 1 || args[0] !== 'mcp') {
    return { command, args };
  }
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const cli = path.basename(dir) === 'cli' ? path.join(dir, 'index.js')
    : path.basename(dir) === 'core' ? path.resolve(dir, '../../dist/cli/index.js')
    : path.join(dir, 'cli/index.js');
  const pinned = ['mcp', '--path', vaultPath];
  return fs.existsSync(cli) ? { command: process.execPath, args: [cli, ...pinned] }
    : { command, args: pinned };
}

function syncAgentMcp(
  target: AgentTarget,
  command: string,
  args: string[],
  options: { dryRun: boolean; now: Date; vaultPath: string },
): McpSyncResult {
  switch (target.mcpFormat) {
    case 'workbuddy-json':
      return syncJsonMcpConfig(
        target.mcpConfigPath, 'mcpServers', workBuddyServer(command, args, options.vaultPath),
        { ...options, preserveServerOptions: true },
      );
    case 'claude-json':
    case 'antigravity-json':
      return syncJsonMcpConfig(
        target.mcpConfigPath,
        'mcpServers',
        { command, args },
        options,
      );
    case 'opencode-json':
      return syncJsonMcpConfig(
        target.mcpConfigPath,
        'mcp',
        { type: 'local', command: [command, ...args], enabled: true },
        options,
      );
    case 'codex-toml':
      return syncCodexTomlMcpConfig(target.mcpConfigPath, command, args, options);
    case 'dsh-yaml':
      return syncDshYamlMcpConfig(target.mcpConfigPath, command, args, options);
  }
}

export function syncAllAgents(options: SyncAllOptions): SyncAllResult {
  const vaultPath = path.resolve(options.vaultPath);
  const corePath = path.join(vaultPath, 'CORE.md');
  if (!fs.existsSync(corePath) && !(options.dryRun && options.previewInitialization)) {
    throw new Error(
      `CORE.md not found at ${corePath}. Run \`mdbrain init\` first before syncing.`,
    );
  }

  const config = loadVaultConfig(vaultPath);
  const mcpCommand = options.mcpCommand ?? config.mcp.command;
  const mcpArgs = options.mcpArgs ?? config.mcp.args;
  const dryRun = options.dryRun ?? false;
  const now = options.now ?? new Date();
  const approvedSkills = listApprovedSkills(vaultPath);
  if (config.agents.workbuddy === false && options.agents?.includes('workbuddy')) {
    throw new Error('WorkBuddy is disabled in this vault. Check agents.workbuddy in .mdbrain/config.json.');
  }
  const targets = getAgentTargets(options.homeDir).filter(
    (t) => (!options.agents || options.agents.includes(t.id)) &&
      (t.id !== 'workbuddy' || config.agents.workbuddy !== false),
  );

  const startedAt = Date.now();
  const results: AgentSyncResult[] = [];

  for (const target of targets) {
    const detected = detectAgent(target);
    if (!detected) {
      results.push({
        agent: target.id,
        displayName: target.displayName,
        detected: false,
        skills: [],
      });
      continue;
    }

    const mcp = syncAgentMcp(target, mcpCommand, mcpArgs, { dryRun, now, vaultPath });
    if (mcp.status === 'error') {
      results.push({ agent: target.id, displayName: target.displayName, detected, skills: [], mcp });
      continue;
    }
    const rule = ensureSymlink(corePath, target.ruleTargetPath, { dryRun, now });

    const skills: Array<{ name: string; result: SymlinkResult }> = [];
    for (const skill of approvedSkills) {
      const linkTarget = path.join(target.skillsDir, skill.name);
      const res = ensureSymlink(skill.sourceDir, linkTarget, { dryRun, now });
      skills.push({ name: skill.name, result: res });
    }

    results.push({
      agent: target.id,
      displayName: target.displayName,
      detected: true,
      rule,
      skills,
      mcp,
    });
  }

  if (!dryRun) {
    const detectedAgents = results.filter((r) => r.detected).map((r) => r.agent);
    const backups: string[] = [];
    const errors: string[] = [];
    for (const r of results) {
      if (r.rule?.backupPath) backups.push(r.rule.backupPath);
      if (r.mcp?.backupPath) backups.push(r.mcp.backupPath);
      if (r.mcp?.error) errors.push(`${r.agent}: ${r.mcp.error}`);
      for (const s of r.skills) {
        if (s.result.backupPath) backups.push(s.result.backupPath);
      }
    }
    appendLogEvent(vaultPath, {
      type: 'sync',
      status: errors.length > 0 ? 'warn' : 'ok',
      trigger: 'manual',
      durationMs: Date.now() - startedAt,
      details: {
        detectedAgents,
        approvedSkills: approvedSkills.map((s) => s.name),
        backups,
      },
      warnings: errors,
    });
  }

  return {
    vaultPath,
    dryRun,
    approvedSkills: approvedSkills.map((s) => s.name),
    agents: results,
  };
}
