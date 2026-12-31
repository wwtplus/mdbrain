import { peerReport } from '../../peer/files.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { checkDigestAlerts } from '../../core/digest-alerts.js';
import { collectActivity } from '../../core/activity.js';
import { digestHealth } from '../../core/digest-health.js';
import { statusStats } from '../../core/status-stats.js';
import { modelHealth, testModel } from '../../pipeline/model-health.js';
import { renderStatus } from './status-view.js';
import type { Command } from 'commander';
import {
  getIndexDbPath,
  loadVaultConfig,
  resolveVaultPath,
} from '../../core/config.js';
import { readLogEvents, type LogEvent } from '../../core/logger.js';
import {
  getScheduleStatus,
  type SchedulePlatform,
  type ScheduleStatusResult,
} from '../../core/schedule.js';
import {
  listApprovedSkills,
  syncAllAgents,
  type AgentId,
} from '../../core/sync.js';
import { listVaultMarkdownFiles } from '../../core/vault.js';
import { Updates, type UpdateStatus } from '../../core/update.js';
import { resolveApiKey } from '../../pipeline/llm.js';
import { probeCli, type CliProbe } from '../../pipeline/cli-provider.js';

export interface AgentHealthItem {
  id: AgentId;
  displayName: string;
  detected: boolean;
  ruleSynced: boolean;
  mcpSynced: boolean;
  skillsSynced: number;
  skillsTotal: number;
  ready: boolean;
  sessions: number;
  lastActivity?: string;
  mcpCalls: number;
  connected: boolean;
  clientTrust?: 'unverified';
}

export interface MdbrainStatusReport extends ReturnType<typeof statusStats> {
  peer?: ReturnType<typeof peerReport>;
  activity: ReturnType<typeof collectActivity>;
  digest: ReturnType<typeof digestHealth>;
  notifications: boolean;
  index: 'ready' | 'missing' | 'error';
  markdownBytes: number;
  vaultPath: string;
  initialized: boolean;
  coreLines: number;
  indexExists: boolean;
  counts: {
    total: number;
    daily: number;
    monthly: number;
    projects: number;
    notes: number;
    skills: number;
    skillsInbox: number;
  };
  agents: AgentHealthItem[];
  llm: {
    configured: boolean;
    provider?: string;
    model?: string;
    apiKeyReady: boolean;
    cli?: CliProbe;
    tested?: boolean;
    health: ReturnType<typeof modelHealth>;
  };
  schedule: ScheduleStatusResult;
  updates: UpdateStatus;
  lastDigest?: {
    timestamp: string;
    status: string;
    date?: string;
    totalTokens?: number;
  };
}

function checkIndex(file: string) {
  if (!fs.existsSync(file)) return 'missing';
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 250 });
    try {
      db.prepare("SELECT rowid FROM docs_fts WHERE docs_fts MATCH 'mdbrain' LIMIT 1").get();
      return 'ready';
    } finally { db.close(); }
  } catch { return 'error'; }
}

export function collectMdbrainStatus(
  vaultPath: string,
  options?: { homeDir?: string; platform?: SchedulePlatform; env?: NodeJS.ProcessEnv; now?: number; days?: number; testEvent?: LogEvent },
): MdbrainStatusReport {
  const root = path.resolve(vaultPath);
  const now = options?.now ?? Date.now();
  const days = options?.days ?? 7;
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('--days 请输入 1 到 30 之间的整数');
  const homeDir = options?.homeDir ?? os.homedir();
  const corePath = path.join(root, 'CORE.md');
  const initialized = fs.existsSync(corePath);
  const coreLines = initialized ? fs.readFileSync(corePath, 'utf8').match(/[^\n]*\n|[^\n]+$/g)?.length ?? 0 : 0;
  const indexExists = fs.existsSync(getIndexDbPath(root));

  const files = initialized ? listVaultMarkdownFiles(root, { includeSkillsInbox: true }) : [];
  const counts = {
    total: files.length,
    daily: 0,
    monthly: 0,
    projects: 0,
    notes: 0,
    skills: listApprovedSkills(root).length,
    skillsInbox: 0,
  };

  for (const f of files) {
    if (f.relativePath.startsWith('daily/')) counts.daily += 1;
    else if (f.relativePath.startsWith('monthly/')) counts.monthly += 1;
    else if (f.relativePath.startsWith('projects/')) counts.projects += 1;
    else if (f.relativePath.startsWith('notes/')) counts.notes += 1;
    else if (f.relativePath.startsWith('skills-inbox/')) counts.skillsInbox += 1;
  }

  const config = loadVaultConfig(root);
  const mode = config.digest?.mode;
  const llmCfg = mode ? undefined : config.llm;
  const cli = mode === 'codex' || mode === 'agy' ? probeCli(mode, options?.env) : undefined;
  const apiKeyReady = llmCfg
    ? llmCfg.provider === 'ollama' || Boolean(resolveApiKey(llmCfg, options?.env))
    : false;

  const schedule = getScheduleStatus({
    platform: options?.platform, vaultPath: root,
    homeDir,
  });

  const events = initialized ? readLogEvents(root) : [];
  const latest = events.find(e => e.type === 'digest');
  const plan = schedule.plan?.matchesVault && mode !== 'agent' ? schedule.plan : undefined;
  const activity = collectActivity(config, { now, days, homeDir, plan,
    adapters: initialized ? undefined : [] });
  const stats = statusStats(root, events, activity.since, now);
  const digest = digestHealth(config, events, schedule, activity, now);

  let agents: AgentHealthItem[] = [];
  if (initialized) {
    const drySync = syncAllAgents({ vaultPath: root, homeDir, dryRun: true });
    const skillsTotal = drySync.approvedSkills.length;
    agents = drySync.agents.map((a) => {
      const ruleSynced = a.rule?.status === 'unchanged';
      const mcpSynced = a.mcp?.status === 'unchanged';
      const skillsSynced = a.skills.filter((s) => s.result.status === 'unchanged').length;
      return {
        id: a.agent,
        sessions: activity.byAgent[a.agent]?.sessions ?? 0,
        lastActivity: activity.byAgent[a.agent]?.lastActivity,
        mcpCalls: stats.mcp.byClient[a.agent] ?? 0,
        connected: stats.mcp.live.includes(a.agent),
        displayName: a.displayName,
        detected: a.detected,
        ...(a.agent === 'workbuddy' && mcpSynced ? { clientTrust: 'unverified' as const } : {}),
        ruleSynced,
        mcpSynced,
        skillsSynced,
        skillsTotal,
        ready: a.detected && ruleSynced && mcpSynced && skillsSynced === skillsTotal,
      };
    });
  }

  return {
    vaultPath: root,
    peer: peerReport(root),
    initialized, digest, activity, ...stats,
    notifications: config.digest?.notifications !== false,
    markdownBytes: files.reduce((sum, f) => sum + (fs.statSync(f.absolutePath, { throwIfNoEntry: false })?.size ?? 0), 0),
    index: checkIndex(getIndexDbPath(root)),
    coreLines,
    indexExists,
    counts,
    agents,
    llm: {
      configured: Boolean(llmCfg || cli || mode === 'agent'),
      provider: mode ?? llmCfg?.provider,
      model: llmCfg?.model,
      apiKeyReady,
      health: modelHealth(config, options?.testEvent ? [options.testEvent] : events, now, apiKeyReady, cli),
      ...(options?.testEvent ? { tested: options.testEvent.status === 'ok' } : {}),
      ...(cli ? { cli } : {}),
    },
    schedule,
    updates: new Updates(homeDir).status(),
    ...(latest
      ? {
          lastDigest: {
            timestamp: latest.timestamp,
            status: latest.status,
            date: typeof latest.details?.date === 'string' ? latest.details.date : undefined,
            totalTokens: latest.usage?.totalTokens,
          },
        }
      : {}),
  };
}

export function registerStatusCommand(program: Command): void {
  program
    .command('status')
    .description('Show a one-screen health summary of the vault, agents, LLM, and scheduler')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('--json', 'Output raw JSON')
    .option('--days <n>', 'Session, digest and MCP statistics for the last 1–30 days', '7')
    .option('--verbose', 'Include agent configuration, tool and model breakdowns')
    .option('--test', 'Test the selected CLI or API with a fixed message (may consume quota)')
    .action(async (opts: { path?: string; json?: boolean; test?: boolean; days: string; verbose?: boolean }) => {
      if (!/^(?:[1-9]|[12]\d|30)$/.test(opts.days)) throw new Error('--days 请输入 1 到 30 之间的整数');
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      const testEvent = opts.test && fs.existsSync(path.join(vaultPath, 'CORE.md'))
        ? await testModel(vaultPath, loadVaultConfig(vaultPath)) : undefined;
      const report = collectMdbrainStatus(vaultPath, { days: Number(opts.days), testEvent });
      if (opts.test) {
        report.llm.tested ??= false;
        if (!report.initialized || testEvent?.status === 'error' || !report.llm.provider ||
            (report.llm.provider === 'agent' && !report.agents.some(a => a.mcpSynced || a.connected))) {
          process.exitCode = 1;
        }
      }
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(renderStatus(report, opts.verbose));
        if (!opts.test && process.stdout.isTTY && process.stderr.isTTY) checkDigestAlerts(vaultPath, true, report);
      }
    });
}
