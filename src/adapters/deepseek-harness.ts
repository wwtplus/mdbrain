import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  getLocalDateBounds,
  isTimestampInDate,
  projectNameFromCwd,
  type CollectOptions,
  type LogAdapter,
  type SessionTurn,
  type UnifiedSession,
} from './types.js';

function walkDshSessionFiles(dir: string, maxDepth = 4): string[] {
  if (maxDepth < 0 || !fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkDshSessionFiles(full, maxDepth - 1));
    } else if (
      entry.isFile() &&
      /^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(entry.name)
    ) {
      results.push(full);
    }
  }
  return results;
}

function readDshSessionRaw(filePath: string): string | null {
  if (filePath.endsWith('.zstd')) {
    const zstdDecompress = (
      zlib as unknown as { zstdDecompressSync?: (buf: Buffer) => Buffer }
    ).zstdDecompressSync;
    if (typeof zstdDecompress !== 'function') {
      return null;
    }
    try {
      const compressed = fs.readFileSync(filePath);
      return zstdDecompress(compressed).toString('utf8');
    } catch {
      return null;
    }
  }
  return fs.readFileSync(filePath, 'utf8');
}

function extractText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const o = item as Record<string, unknown>;
          if (typeof o.text === 'string') return o.text;
          if (typeof o.content === 'string') return o.content;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text.trim();
    if (typeof o.content === 'string') return o.content.trim();
    if (Array.isArray(o.content)) return extractText(o.content);
    if (Array.isArray(o.parts)) return extractText(o.parts);
  }
  return '';
}

export function parseDshSessionFile(
  filePath: string,
  bounds: { startMs: number; endMs: number },
): UnifiedSession | null {
  const stat = fs.statSync(filePath);
  if (stat.mtimeMs < bounds.startMs) {
    return null;
  }

  const raw = readDshSessionRaw(filePath);
  if (!raw) {
    return null;
  }

  const lines = raw.split('\n');
  const turns: SessionTurn[] = [];
  const sessionDirName = path.basename(path.dirname(filePath));
  const projectDirName = path.basename(path.dirname(path.dirname(filePath)));
  let sessionId = sessionDirName || path.basename(filePath);
  let cwd: string | undefined;
  let startedAt = '';
  let updatedAt = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof obj.sessionId === 'string' && obj.sessionId) {
      sessionId = obj.sessionId;
    } else if (typeof obj.id === 'string' && obj.type === 'session/header') {
      sessionId = obj.id;
    }

    if (typeof obj.cwd === 'string' && obj.cwd && !cwd) {
      cwd = obj.cwd;
    } else if (
      obj.header &&
      typeof obj.header === 'object' &&
      typeof (obj.header as Record<string, unknown>).cwd === 'string' &&
      !cwd
    ) {
      cwd = String((obj.header as Record<string, unknown>).cwd);
    }

    const rawTs = obj.timestamp ?? obj.ts ?? obj.createdAt;
    const tsIso =
      typeof rawTs === 'number'
        ? new Date(rawTs < 1e12 ? rawTs * 1000 : rawTs).toISOString()
        : typeof rawTs === 'string'
          ? rawTs
          : undefined;

    if (tsIso && !isTimestampInDate(tsIso, bounds)) {
      continue;
    }

    const typeStr = String(obj.type ?? '').toLowerCase();
    const roleRaw = String(
      obj.role ?? (obj.message as Record<string, unknown> | undefined)?.role ?? '',
    ).toLowerCase();

    let role: 'user' | 'assistant' | null = null;
    if (roleRaw === 'user' || typeStr.includes('user')) {
      role = 'user';
    } else if (roleRaw === 'assistant' || typeStr.includes('assistant')) {
      role = 'assistant';
    }

    if (!role) continue;

    const text = extractText(obj.message ?? obj.content ?? obj.payload ?? obj.text);
    if (!text) continue;

    if (tsIso) {
      if (!startedAt || tsIso < startedAt) startedAt = tsIso;
      if (!updatedAt || tsIso > updatedAt) updatedAt = tsIso;
    }

    turns.push({ role, text, timestamp: tsIso });
  }

  if (turns.length === 0) {
    return null;
  }

  const fallbackIso = new Date(stat.mtimeMs).toISOString();
  const effectiveUpdatedAt = updatedAt || fallbackIso;
  const fallbackProject = projectDirName.replace(/^--+|--+$/g, '').split('-').pop() || 'general';

  return {
    id: `deepseek-harness:${sessionId}`,
    source: 'deepseek-harness',
    sourceLabel: 'DeepSeek Harness',
    project: cwd ? projectNameFromCwd(cwd) : fallbackProject,
    cwd,
    startedAt: startedAt || fallbackIso,
    updatedAt: effectiveUpdatedAt,
    watermark: `${effectiveUpdatedAt}:${turns.length}`,
    turns,
  };
}

export const deepseekHarnessAdapter: LogAdapter = {
  id: 'deepseek-harness',
  displayName: 'DeepSeek Harness',
  detect(homeDir = os.homedir()): boolean {
    const sessionsDir = path.join(homeDir, '.dsh', 'sessions');
    return fs.existsSync(sessionsDir) && fs.statSync(sessionsDir).isDirectory();
  },
  collect(options: CollectOptions): UnifiedSession[] {
    const homeDir = options.homeDir ?? os.homedir();
    const sessionsDir = path.join(homeDir, '.dsh', 'sessions');
    if (!fs.existsSync(sessionsDir)) {
      return [];
    }
    const bounds = getLocalDateBounds(options.date);
    const files = walkDshSessionFiles(sessionsDir, 4);
    const sessions: UnifiedSession[] = [];
    for (const file of files) {
      try {
        const session = parseDshSessionFile(file, bounds);
        if (session) {
          sessions.push(session);
        }
      } catch {
        // Graceful degradation
      }
    }
    return sessions;
  },
};
