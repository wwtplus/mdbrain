import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import {
  computeLogStats,
  pruneOldEventLogs,
  readLogEvents,
  type EventType,
  type LogEvent,
} from '../../core/logger.js';

const VALID_TYPES = new Set<EventType>([
  'digest',
  'model-test',
  'consolidate',
  'mcp',
  'sync',
  'reindex',
  'schedule',
  'skill',
]);

function formatLocalTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDuration(ms?: number): string {
  if (ms === undefined) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function summarizeEvent(ev: LogEvent): string {
  const d = ev.details ?? {};
  const parts: string[] = [];

  if (ev.type === 'model-test') return 'model test · ' + (ev.details?.failure ?? ev.status);
  if (ev.type === 'digest' || ev.type === 'consolidate') {
    if (d.date) parts.push(`date=${d.date}`);
    if (d.sessionsProcessed !== undefined) parts.push(`sessions=${d.sessionsProcessed}`);
    if (d.mode === 'llm' && d.model) {
      parts.push(`model=${d.provider ? `${d.provider}/` : ''}${d.model}`);
    } else if (d.mode) {
      parts.push(`mode=${d.mode}`);
    }
    if (ev.usage) {
      const r = ev.usage.reasoningTokens ? ` (think=${ev.usage.reasoningTokens})` : '';
      parts.push(
        `tokens=${ev.usage.totalTokens} [in=${ev.usage.inputTokens}, out=${ev.usage.outputTokens}${r}]`,
      );
    }
    if (typeof d.compressionRatio === 'number' && d.compressionRatio > 0) {
      parts.push(`reduced=${Math.round(d.compressionRatio * 100)}%`);
    }
    if (typeof d.redactionCount === 'number' && d.redactionCount > 0) {
      parts.push(`redacted=${d.redactionCount}`);
    }
    if (d.outputPath) parts.push(`-> ${d.outputPath}`);
  } else if (ev.type === 'mcp') {
    if (d.tool) parts.push(`tool=${d.tool}`);
    if (d.query) parts.push(`query="${d.query}"`);
    if (d.path) parts.push(`path=${d.path}`);
    if (d.mode) parts.push(`mode=${d.mode}`);
    if (d.hitCount !== undefined) parts.push(`hits=${d.hitCount}`);
    if (d.itemCount !== undefined) parts.push(`items=${d.itemCount}`);
    if (d.bytesRead !== undefined) parts.push(`read=${d.bytesRead}B`);
    if (d.bytesWritten !== undefined) parts.push(`written=${d.bytesWritten}B`);
  } else if (ev.type === 'sync') {
    if (Array.isArray(d.detectedAgents)) {
      parts.push(`agents=[${d.detectedAgents.join(',')}]`);
    }
    if (Array.isArray(d.backups) && d.backups.length > 0) {
      parts.push(`backups=${d.backups.length}`);
    }
  } else if (ev.type === 'reindex') {
    if (d.mode) parts.push(`mode=${d.mode}`);
    if (d.total !== undefined) parts.push(`total=${d.total}`);
    if (d.added !== undefined) parts.push(`+${d.added}/~${d.updated}/-${d.removed}`);
  } else {
    const brief = Object.entries(d)
      .slice(0, 4)
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(' ');
    if (brief) parts.push(brief);
  }

  if (ev.error) parts.push(`error="${ev.error}"`);
  if (ev.warnings && ev.warnings.length > 0) {
    parts.push(`warnings=${ev.warnings.length}`);
  }

  return parts.join(' | ');
}

export function registerLogsCommand(program: Command): void {
  program
    .command('logs')
    .description('Inspect local run logs, LLM token usage bills, and MCP audit events')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('-t, --type <type>', 'Filter by event type (digest|model-test|consolidate|mcp|sync|reindex|schedule|skill)')
    .option('-m, --month <YYYY-MM>', 'Filter by year-month shard (e.g. 2026-12)')
    .option('-e, --errors', 'Show only events with errors or warnings')
    .option('-s, --stats', 'Show aggregated token usage, dehydration, and MCP audit stats')
    .option('-n, --limit <n>', 'Max events to display (default 20)', '20')
    .option('--prune <months>', 'Prune monthly log files older than N months (e.g. 6)')
    .option('--json', 'Output raw JSON')
    .action(
      (opts: {
        path?: string;
        type?: string;
        month?: string;
        errors?: boolean;
        stats?: boolean;
        limit?: string;
        prune?: string;
        json?: boolean;
      }) => {
        const vaultPath = resolveVaultPath({ vaultPath: opts.path });

        if (opts.prune) {
          const keepMonths = Math.max(1, Number(opts.prune) || 6);
          const deleted = pruneOldEventLogs(vaultPath, keepMonths);
          if (opts.json) {
            console.log(JSON.stringify({ pruned: deleted, keepMonths }, null, 2));
          } else {
            console.log(
              deleted.length > 0
                ? `Pruned ${deleted.length} old log shard(s):\n${deleted.map((f) => `  - ${f}`).join('\n')}`
                : `No log shards older than ${keepMonths} month(s) found.`,
            );
          }
          return;
        }

        let typeFilter: EventType | undefined;
        if (opts.type) {
          if (!VALID_TYPES.has(opts.type as EventType)) {
            console.error(
              `Invalid --type "${opts.type}". Valid values: ${Array.from(VALID_TYPES).join(', ')}`,
            );
            process.exitCode = 1;
            return;
          }
          typeFilter = opts.type as EventType;
        }

        if (opts.stats) {
          const allEvents = readLogEvents(vaultPath, {
            type: typeFilter,
            month: opts.month,
            errorsOnly: Boolean(opts.errors),
          });
          const stats = computeLogStats(allEvents);
          if (opts.json) {
            console.log(JSON.stringify(stats, null, 2));
            return;
          }

          console.log(
            `mdbrain log stats (${opts.month ? `month: ${opts.month}` : 'all months'}):`,
          );
          console.log(
            `  Events: ${stats.totalEvents} (errors: ${stats.errorCount}, warnings: ${stats.warnCount})`,
          );
          if (Object.keys(stats.byType).length > 0) {
            const breakdown = Object.entries(stats.byType)
              .map(([k, v]) => `${k}=${v}`)
              .join(', ');
            console.log(`  By type: ${breakdown}`);
          }

          console.log('\nLLM Token Usage:');
          if (stats.llm.calls === 0) {
            console.log('  (no LLM calls recorded)');
          } else {
            console.log(
              `  Total: ${stats.llm.calls} call(s) | in=${stats.llm.inputTokens} | out=${stats.llm.outputTokens} | reasoning=${stats.llm.reasoningTokens} | total=${stats.llm.totalTokens}`,
            );
            for (const [modelKey, m] of Object.entries(stats.llm.byModel)) {
              console.log(
                `    - ${modelKey}: ${m.calls} call(s), total=${m.totalTokens} (in=${m.inputTokens}, out=${m.outputTokens}, reasoning=${m.reasoningTokens})`,
              );
            }
          }

          if (stats.dehydration.runs > 0) {
            console.log('\nDehydration & Privacy:');
            console.log(
              `  Runs: ${stats.dehydration.runs} | ${stats.dehydration.totalRawChars} -> ${stats.dehydration.totalDehydratedChars} chars (${Math.round(stats.dehydration.avgCompressionRatio * 100)}% reduced) | secrets redacted: ${stats.dehydration.totalRedactions}`,
            );
          }

          if (stats.mcp.totalCalls > 0) {
            console.log('\nMCP Audit:');
            const toolsStr = Object.entries(stats.mcp.byTool)
              .map(([k, v]) => `${k}=${v}`)
              .join(', ');
            const zeroHitNote =
              stats.mcp.searchCalls > 0
                ? ` | zero-hit searches: ${stats.mcp.zeroHitSearches}/${stats.mcp.searchCalls}`
                : '';
            console.log(`  Calls: ${stats.mcp.totalCalls} (${toolsStr})${zeroHitNote}`);
          }
          return;
        }

        const limit = Math.max(1, Number(opts.limit ?? 20) || 20);
        const events = readLogEvents(vaultPath, {
          type: typeFilter,
          month: opts.month,
          errorsOnly: Boolean(opts.errors),
          limit,
        });

        if (opts.json) {
          console.log(JSON.stringify(events, null, 2));
          return;
        }

        if (events.length === 0) {
          console.log('No log events found.');
          return;
        }

        for (const ev of events) {
          const ts = formatLocalTimestamp(ev.timestamp);
          const dur = formatDuration(ev.durationMs);
          const trig = ev.trigger ? `/${ev.trigger}` : '';
          const summary = summarizeEvent(ev);
          console.log(
            `${ts}  [${ev.type}${trig}]  ${ev.status.toUpperCase()}${dur ? ` (${dur})` : ''}  ${summary}`,
          );
        }
      },
    );
}
