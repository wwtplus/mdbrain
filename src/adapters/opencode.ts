import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  getLocalDateBounds,
  projectNameFromCwd,
  type CollectOptions,
  type LogAdapter,
  type SessionTurn,
  type UnifiedSession,
} from './types.js';

export function resolveOpenCodeDbPath(homeDir = os.homedir()): string | null {
  const candidates = [
    path.join(homeDir, '.local', 'share', 'opencode', 'opencode.db'),
    path.join(homeDir, '.config', 'opencode', 'opencode.db'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function normalizeEpochMs(ts: number): number {
  return ts < 1e12 ? ts * 1000 : ts;
}

function extractTextFromJsonPayload(rawData: string): { role?: 'user' | 'assistant'; text: string } {
  try {
    const obj = JSON.parse(rawData) as Record<string, unknown>;
    const roleRaw = String(obj.role ?? obj.type ?? '').toLowerCase();
    const role: 'user' | 'assistant' | undefined =
      roleRaw === 'user' ? 'user' : roleRaw === 'assistant' ? 'assistant' : undefined;

    if (typeof obj.text === 'string') {
      return { role, text: obj.text.trim() };
    }
    if (typeof obj.content === 'string') {
      return { role, text: obj.content.trim() };
    }
    const blocks = Array.isArray(obj.content)
      ? obj.content
      : Array.isArray(obj.parts)
        ? obj.parts
        : null;
    if (blocks) {
      const texts = blocks
        .map((p) => {
          if (typeof p === 'string') return p;
          if (p && typeof p === 'object') {
            const po = p as Record<string, unknown>;
            if (po.type === 'text' && typeof po.text === 'string') return po.text;
          }
          return '';
        })
        .filter(Boolean);
      return { role, text: texts.join('\n').trim() };
    }
    return { role, text: '' };
  } catch {
    return { text: '' };
  }
}

export function collectOpenCodeFromDb(
  dbPath: string,
  bounds: { startMs: number; endMs: number },
): UnifiedSession[] {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tables = new Set(tableRows.map((r) => r.name));

    // Support OpenCode v2 schema (session_v2 + session_message)
    if (tables.has('session_v2') && tables.has('session_message')) {
      const sessions = db
        .prepare(
          `SELECT id, directory, title FROM session_v2
           WHERE id IN (
             SELECT DISTINCT session_id FROM session_message
             WHERE (time_created >= ? AND time_created <= ?)
                OR (time_created >= ? AND time_created <= ?)
           )`,
        )
        .all(
          bounds.startMs,
          bounds.endMs,
          Math.floor(bounds.startMs / 1000),
          Math.floor(bounds.endMs / 1000),
        ) as Array<{ id: string; directory?: string; title?: string }>;

      const msgStmt = db.prepare(
        `SELECT type, time_created, data FROM session_message
         WHERE session_id = ?
         ORDER BY seq ASC, time_created ASC`,
      );

      const results: UnifiedSession[] = [];
      for (const s of sessions) {
        const rows = msgStmt.all(s.id) as Array<{
          type: string;
          time_created: number;
          data: string;
        }>;
        const turns: SessionTurn[] = [];
        let startedMs = Number.MAX_SAFE_INTEGER;
        let updatedMs = 0;

        for (const row of rows) {
          const ms = normalizeEpochMs(row.time_created);
          if (ms < bounds.startMs || ms > bounds.endMs) continue;
          const extracted = extractTextFromJsonPayload(row.data);
          const role: 'user' | 'assistant' | undefined =
            extracted.role ??
            (row.type === 'user' ? 'user' : row.type === 'assistant' ? 'assistant' : undefined);
          if (!role || !extracted.text) continue;

          if (ms < startedMs) startedMs = ms;
          if (ms > updatedMs) updatedMs = ms;
          turns.push({
            role,
            text: extracted.text,
            timestamp: new Date(ms).toISOString(),
          });
        }

        if (turns.length === 0) continue;
        results.push({
          id: `opencode:${s.id}`,
          source: 'opencode',
          sourceLabel: 'OpenCode',
          project: projectNameFromCwd(s.directory),
          cwd: s.directory,
          startedAt: new Date(startedMs).toISOString(),
          updatedAt: new Date(updatedMs).toISOString(),
          watermark: `${updatedMs}:${turns.length}`,
          turns,
        });
      }
      return results;
    }

    // Support OpenCode v1 schema (session + message + part)
    if (tables.has('session') && tables.has('message')) {
      const sessions = db
        .prepare(
          `SELECT id, directory, title FROM session
           WHERE (time_updated >= ? AND time_updated <= ?)
              OR (time_updated >= ? AND time_updated <= ?)`,
        )
        .all(
          bounds.startMs,
          bounds.endMs,
          Math.floor(bounds.startMs / 1000),
          Math.floor(bounds.endMs / 1000),
        ) as Array<{ id: string; directory?: string; title?: string }>;

      const hasPart = tables.has('part');
      const msgStmt = db.prepare(
        'SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created ASC',
      );
      const partStmt = hasPart
        ? db.prepare('SELECT data FROM part WHERE message_id = ? ORDER BY time_created ASC')
        : null;

      const results: UnifiedSession[] = [];
      for (const s of sessions) {
        const msgs = msgStmt.all(s.id) as Array<{ id: string; time_created: number; data: string }>;
        const turns: SessionTurn[] = [];
        let startedMs = Number.MAX_SAFE_INTEGER;
        let updatedMs = 0;

        for (const m of msgs) {
          const ms = normalizeEpochMs(m.time_created);
          if (ms < bounds.startMs || ms > bounds.endMs) continue;
          const base = extractTextFromJsonPayload(m.data);
          let text = base.text;
          if (!text && partStmt) {
            const parts = partStmt.all(m.id) as Array<{ data: string }>;
            text = parts
              .map((p) => extractTextFromJsonPayload(p.data).text)
              .filter(Boolean)
              .join('\n')
              .trim();
          }
          if (!base.role || !text) continue;
          if (ms < startedMs) startedMs = ms;
          if (ms > updatedMs) updatedMs = ms;
          turns.push({
            role: base.role,
            text,
            timestamp: new Date(ms).toISOString(),
          });
        }

        if (turns.length === 0) continue;
        results.push({
          id: `opencode:${s.id}`,
          source: 'opencode',
          sourceLabel: 'OpenCode',
          project: projectNameFromCwd(s.directory),
          cwd: s.directory,
          startedAt: new Date(startedMs).toISOString(),
          updatedAt: new Date(updatedMs).toISOString(),
          watermark: `${updatedMs}:${turns.length}`,
          turns,
        });
      }
      return results;
    }

    return [];
  } finally {
    db.close();
  }
}

export const opencodeAdapter: LogAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  detect(homeDir = os.homedir()): boolean {
    return resolveOpenCodeDbPath(homeDir) !== null;
  },
  collect(options: CollectOptions): UnifiedSession[] {
    const dbPath = resolveOpenCodeDbPath(options.homeDir);
    if (!dbPath) {
      return [];
    }
    const bounds = getLocalDateBounds(options.date);
    try {
      return collectOpenCodeFromDb(dbPath, bounds);
    } catch {
      return [];
    }
  },
};
