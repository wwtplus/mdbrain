import fs from 'node:fs';
import path from 'node:path';
import { getInternalDir } from './config.js';

export type EventType =
  | 'digest'
  | 'model-test'
  | 'consolidate'
  | 'mcp'
  | 'sync'
  | 'reindex'
  | 'schedule'
  | 'skill';

export type EventStatus = 'ok' | 'warn' | 'error' | 'skipped';
export type EventTrigger = 'manual' | 'schedule' | 'mcp';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cachedTokens?: number;
  totalTokens: number;
}

export interface LogEvent {
  timestamp: string;
  type: EventType;
  status: EventStatus;
  trigger?: EventTrigger;
  durationMs?: number;
  details?: Record<string, unknown>;
  usage?: TokenUsage;
  warnings?: string[];
  error?: string;
}

export interface ReadLogsOptions {
  type?: EventType;
  month?: string; // YYYY-MM
  errorsOnly?: boolean;
  limit?: number;
}

export interface ModelUsageSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
}

export interface LogStatsSummary {
  totalEvents: number;
  errorCount: number;
  warnCount: number;
  byType: Record<string, number>;
  llm: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedTokens: number;
    totalTokens: number;
    byModel: Record<string, ModelUsageSummary>;
  };
  dehydration: {
    runs: number;
    totalRawChars: number;
    totalDehydratedChars: number;
    avgCompressionRatio: number;
    totalRedactions: number;
  };
  mcp: {
    totalCalls: number;
    searchCalls: number;
    zeroHitSearches: number;
    byTool: Record<string, number>;
  };
}

export function getLogsDir(vaultPath: string): string {
  return path.join(getInternalDir(vaultPath), 'logs');
}

export function formatYearMonth(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

export function getEventLogPath(vaultPath: string, date = new Date()): string {
  return path.join(getLogsDir(vaultPath), `events-${formatYearMonth(date)}.jsonl`);
}

/**
 * Appends a single structured JSONL event to `.mdbrain/logs/events-YYYY-MM.jsonl`.
 * Never throws so logging cannot disrupt MCP responses or pipeline runs.
 */
export function appendLogEvent(
  vaultPath: string,
  event: Omit<LogEvent, 'timestamp'> & { timestamp?: string },
): void {
  try {
    const timestamp = event.timestamp ?? new Date().toISOString();
    const parsedDate = new Date(timestamp);
    const fileDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
    const logPath = getEventLogPath(vaultPath, fileDate);

    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const record: LogEvent = {
      timestamp,
      type: event.type,
      status: event.status,
      ...(event.trigger ? { trigger: event.trigger } : {}),
      ...(event.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(event.durationMs)) } : {}),
      ...(event.details ? { details: event.details } : {}),
      ...(event.usage ? { usage: event.usage } : {}),
      ...(event.warnings && event.warnings.length > 0 ? { warnings: event.warnings } : {}),
      ...(event.error ? { error: event.error } : {}),
    };
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Non-blocking by design
  }
}

export function listEventLogFiles(vaultPath: string, month?: string): string[] {
  const logsDir = getLogsDir(vaultPath);
  if (!fs.existsSync(logsDir)) {
    return [];
  }
  if (month) {
    const exact = path.join(logsDir, `events-${month}.jsonl`);
    return fs.existsSync(exact) ? [exact] : [];
  }
  return fs
    .readdirSync(logsDir)
    .filter((name) => /^events-\d{4}-\d{2}\.jsonl$/.test(name))
    .sort()
    .reverse()
    .map((name) => path.join(logsDir, name));
}

export function readLogEvents(vaultPath: string, options?: ReadLogsOptions): LogEvent[] {
  const files = listEventLogFiles(vaultPath, options?.month);
  const events: LogEvent[] = [];

  for (const file of files) {
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = raw.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as LogEvent;
        if (typeof parsed?.timestamp !== 'string' || !Number.isFinite(Date.parse(parsed.timestamp))) continue;
        if (options?.type && parsed.type !== options.type) {
          continue;
        }
        if (options?.errorsOnly) {
          const hasProblem =
            parsed.status === 'error' ||
            parsed.status === 'warn' ||
            Boolean(parsed.error) ||
            (Array.isArray(parsed.warnings) && parsed.warnings.length > 0);
          if (!hasProblem) continue;
        }
        events.push(parsed);
      } catch {
        // Ignore malformed lines
      }
    }
  }

  events.reverse().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  if (options?.limit && options.limit > 0) {
    return events.slice(0, options.limit);
  }
  return events;
}

export function computeLogStats(events: LogEvent[]): LogStatsSummary {
  const byType: Record<string, number> = {};
  const byModel: Record<string, ModelUsageSummary> = {};
  const byTool: Record<string, number> = {};

  let errorCount = 0;
  let warnCount = 0;

  let llmCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let cachedTokens = 0;
  let totalTokens = 0;

  let dehydrationRuns = 0;
  let totalRawChars = 0;
  let totalDehydratedChars = 0;
  let totalRedactions = 0;

  let mcpTotalCalls = 0;
  let searchCalls = 0;
  let zeroHitSearches = 0;

  for (const ev of events) {
    byType[ev.type] = (byType[ev.type] ?? 0) + 1;
    if (ev.status === 'error') errorCount += 1;
    if (ev.status === 'warn' || (ev.warnings && ev.warnings.length > 0)) warnCount += 1;

    if (ev.usage) {
      llmCalls += 1;
      inputTokens += ev.usage.inputTokens || 0;
      outputTokens += ev.usage.outputTokens || 0;
      reasoningTokens += ev.usage.reasoningTokens || 0;
      cachedTokens += ev.usage.cachedTokens || 0;
      totalTokens += ev.usage.totalTokens || 0;

      const provider = String(ev.details?.provider ?? 'unknown');
      const model = String(ev.details?.model ?? 'unknown');
      const key = `${provider}/${model}`;
      if (!byModel[key]) {
        byModel[key] = {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
        };
      }
      byModel[key].calls += 1;
      byModel[key].inputTokens += ev.usage.inputTokens || 0;
      byModel[key].outputTokens += ev.usage.outputTokens || 0;
      byModel[key].reasoningTokens += ev.usage.reasoningTokens || 0;
      byModel[key].totalTokens += ev.usage.totalTokens || 0;
    }

    if (ev.type === 'digest' && ev.details && typeof ev.details.rawChars === 'number' && ev.details.rawChars > 0) {
      dehydrationRuns += 1;
      totalRawChars += ev.details.rawChars;
      totalDehydratedChars += Number(ev.details.dehydratedChars ?? 0);
      totalRedactions += Number(ev.details.redactionCount ?? 0);
    }

    if (ev.type === 'mcp' && ev.details) {
      mcpTotalCalls += 1;
      const tool = String(ev.details.tool ?? 'unknown');
      byTool[tool] = (byTool[tool] ?? 0) + 1;
      if (tool === 'search_memory') {
        searchCalls += 1;
        if (ev.details.hitCount === 0) {
          zeroHitSearches += 1;
        }
      }
    }
  }

  const avgCompressionRatio =
    totalRawChars > 0
      ? Math.max(0, Number((1 - totalDehydratedChars / totalRawChars).toFixed(3)))
      : 0;

  return {
    totalEvents: events.length,
    errorCount,
    warnCount,
    byType,
    llm: {
      calls: llmCalls,
      inputTokens,
      outputTokens,
      reasoningTokens,
      cachedTokens,
      totalTokens,
      byModel,
    },
    dehydration: {
      runs: dehydrationRuns,
      totalRawChars,
      totalDehydratedChars,
      avgCompressionRatio,
      totalRedactions,
    },
    mcp: {
      totalCalls: mcpTotalCalls,
      searchCalls,
      zeroHitSearches,
      byTool,
    },
  };
}

export function pruneOldEventLogs(
  vaultPath: string,
  keepMonths = 6,
  now = new Date(),
): string[] {
  const cutoff = new Date(now.getFullYear(), now.getMonth() - Math.max(1, keepMonths) + 1, 1);
  const cutoffYm = formatYearMonth(cutoff);
  const files = listEventLogFiles(vaultPath);
  const deleted: string[] = [];

  for (const file of files) {
    const match = /events-(\d{4}-\d{2})\.jsonl$/.exec(path.basename(file));
    if (!match) continue;
    if (match[1] < cutoffYm) {
      try {
        fs.unlinkSync(file);
        deleted.push(file);
      } catch {
        // ignore
      }
    }
  }
  return deleted;
}
