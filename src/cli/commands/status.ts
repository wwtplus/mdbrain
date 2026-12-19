import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import { Updates, describeUpdate, type UpdateStatus } from '../../core/update.js';
import { resolveApiKey } from '../../pipeline/llm.js';
import { probeCli, testCli, type CliProbe } from '../../pipeline/cli-provider.js';

export interface AgentHealthItem {
  id: AgentId;
  displayName: string;
  detected: boolean;
  ruleSynced: boolean;
  mcpSynced: boolean;
  skillsSynced: number;
  skillsTotal: number;
  ready: boolean;
}

export interface MdbrainStatusReport {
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

export function collectMdbrainStatus(
  vaultPath: string,
  options?: { homeDir?: string; platform?: SchedulePlatform; env?: NodeJS.ProcessEnv },
): MdbrainStatusReport {
  const root = path.resolve(vaultPath);
  const homeDir = options?.homeDir ?? os.homedir();
  const corePath = path.join(root, 'CORE.md');
  const initialized = fs.existsSync(corePath);
  const coreLines = initialized ? fs.readFileSync(corePath, 'utf8').split('\n').length : 0;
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
        displayName: a.displayName,
        detected: a.detected,
        ruleSynced,
        mcpSynced,
        skillsSynced,
        skillsTotal,
        ready: a.detected && ruleSynced && mcpSynced && skillsSynced === skillsTotal,
      };
    });
  }

  const config = loadVaultConfig(root);
  const mode = config.digest?.mode;
  const llmCfg = mode ? undefined : config.llm;
  const cli = mode === 'codex' || mode === 'agy' ? probeCli(mode, options?.env) : undefined;
  const apiKeyReady = llmCfg
    ? llmCfg.provider === 'ollama' || Boolean(resolveApiKey(llmCfg, options?.env))
    : false;

  const schedule = getScheduleStatus({
    platform: options?.platform,
    homeDir,
  });

  const recentDigests: LogEvent[] = initialized
    ? readLogEvents(root, { type: 'digest', limit: 1 })
    : [];
  const latest = recentDigests[0];

  return {
    vaultPath: root,
    initialized,
    coreLines,
    indexExists,
    counts,
    agents,
    llm: {
      configured: Boolean(llmCfg || cli || mode === 'agent'),
      provider: mode ?? llmCfg?.provider,
      model: llmCfg?.model,
      apiKeyReady,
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
    .option('--test', 'Send a short test prompt to the configured CLI (may consume quota)')
    .action(async (opts: { path?: string; json?: boolean; test?: boolean }) => {
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      const report = collectMdbrainStatus(vaultPath);
      const cli = report.llm.cli;
      if (opts.test) {
        if (!cli) throw new Error('--test requires Codex or Antigravity CLI mode.');
        await testCli(cli.provider);
        report.llm.tested = true;
      }

      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }

      console.log(`mdbrain status — ${report.vaultPath}`);
      const update = report.updates;
      console.log(`  Version:  ${update.current} | npm: ${update.latest ?? 'unknown'} | updates: ${update.mode}`);
      if (update.mode === 'invalid') console.log('  更新配置或记录异常，已暂停自动更新。');
      if (update.attempted) console.log('  Last check: ' + new Date(update.attempted).toLocaleString());
      if (update.last) {
        console.log(`  Last update event: ${new Date(update.last.at).toLocaleString()} · ${describeUpdate(update.last)}`);
      }
      if (update.lastChange && update.lastChange.at !== update.last?.at) {
        console.log('  Last installation: ' + describeUpdate(update.lastChange));
      }
      if (update.skipped) console.log('  Skipping automatic upgrade to ' + update.skipped);
      if (!report.initialized) {
        console.log('  Vault: NOT initialized (run `mdbrain init` first)');
        return;
      }

      console.log(
        `  Vault:    CORE.md (${report.coreLines} lines) | FTS5 index: ${report.indexExists ? 'ready' : 'missing'}`,
      );
      console.log(
        `  Docs:     total=${report.counts.total} (daily=${report.counts.daily}, projects=${report.counts.projects}, notes=${report.counts.notes}, skills=${report.counts.skills}, inbox=${report.counts.skillsInbox})`,
      );

      console.log('\nAgents:');
      for (const a of report.agents) {
        if (!a.detected) {
          console.log(`  - ${a.displayName.padEnd(12)} not detected`);
          continue;
        }
        const badge = a.ready ? 'READY' : 'NEEDS SYNC';
        const ruleStr = a.ruleSynced ? 'rule=ok' : 'rule=pending';
        const mcpStr = a.mcpSynced ? 'mcp=ok' : 'mcp=pending';
        const skillsStr =
          a.skillsTotal > 0 ? ` skills=${a.skillsSynced}/${a.skillsTotal}` : '';
        console.log(`  - ${a.displayName.padEnd(12)} [${badge}] (${ruleStr}, ${mcpStr}${skillsStr})`);
      }

      console.log('\nLLM & Schedule:');
      if (cli) {
        console.log(`  CLI:      ${cli.provider} (${cli.status}, login: ${cli.login}, inference: ${report.llm.tested ? 'verified' : 'untested'})`);
      } else if (report.llm.provider === 'agent') {
        console.log('  Digest:   current Agent via MCP (manual only)');
      } else if (report.llm.provider === 'offline') {
        console.log('  Digest:   offline (no model calls)');
      } else if (report.llm.configured) {
        console.log(
          `  LLM:      ${report.llm.provider}/${report.llm.model} (key: ${report.llm.apiKeyReady ? 'ready' : 'missing'})`,
        );
      } else {
        console.log('  LLM:      not configured (offline fallback mode)');
      }
      console.log(
        `  Schedule: digest=${report.schedule.digestInstalled ? 'installed' : 'off'}, consolidate=${report.schedule.consolidateInstalled ? 'installed' : 'off'} (${report.schedule.platform})`,
      );

      if (report.lastDigest) {
        const tok =
          report.lastDigest.totalTokens !== undefined
            ? `, tokens=${report.lastDigest.totalTokens}`
            : '';
        console.log(
          `  Digest:   last=${report.lastDigest.timestamp} (${report.lastDigest.status}${report.lastDigest.date ? `, date=${report.lastDigest.date}` : ''}${tok})`,
        );
      }
    });
}
