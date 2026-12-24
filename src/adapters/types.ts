import type { AgentId } from '../core/sync.js';

export type LogSourceId = AgentId | 'git';

export interface SessionTurn {
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp?: string;
  filesTouched?: string[];
  commands?: string[];
}

export interface UnifiedSession {
  id: string;
  source: LogSourceId;
  sourceLabel: string; // e.g. "Claude Code", "Codex", "Antigravity", "OpenCode", "Git"
  project: string;
  cwd?: string;
  startedAt: string; // ISO string
  updatedAt: string; // ISO string
  watermark: string; // Change detector (e.g. mtime:size or max_updated:msg_count)
  turns: SessionTurn[];
}

export interface CollectOptions {
  date: string; // YYYY-MM-DD (local date)
  homeDir?: string;
  extraPaths?: string[];
}

export interface LogAdapter {
  readonly id: LogSourceId;
  readonly displayName: string;
  detect(homeDir?: string): boolean;
  collect(options: CollectOptions): UnifiedSession[];
  collectRange?(options: CollectOptions, endDate: string): UnifiedSession[];
}

export function getLocalDateBounds(dateYmd: string): { startMs: number; endMs: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateYmd.trim());
  if (!match) {
    throw new Error(`Invalid date format "${dateYmd}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const start = new Date(year, month, day, 0, 0, 0, 0);
  const end = new Date(year, month, day, 23, 59, 59, 999);
  return { startMs: start.getTime(), endMs: end.getTime() };
}

export function isTimestampInDate(ts: string | number | undefined, bounds: { startMs: number; endMs: number }): boolean {
  if (ts === undefined || ts === null) {
    return false;
  }
  const ms = typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : Date.parse(ts);
  if (Number.isNaN(ms)) {
    return false;
  }
  return ms >= bounds.startMs && ms <= bounds.endMs;
}

export function projectNameFromCwd(cwd?: string): string {
  if (!cwd || !cwd.trim()) {
    return 'general';
  }
  const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || 'general';
}

export function formatTimeHm(isoOrMs: string | number): string {
  const d = new Date(typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs));
  if (Number.isNaN(d.getTime())) {
    return '00:00';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
