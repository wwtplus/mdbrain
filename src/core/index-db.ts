import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getIndexDbPath, getInternalDir } from './config.js';
import {
  listVaultMarkdownFiles,
  parseMarkdownDoc,
  type MemoryType,
} from './vault.js';

export interface SyncIndexStats {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  total: number;
}

export interface SearchMemoryOptions {
  query: string;
  type?: MemoryType | string;
  project?: string;
  limit?: number;
}

export interface SearchMemoryHit {
  path: string;
  title: string;
  type: string;
  project: string;
  tags: string[];
  updated: string;
  snippet: string;
  score: number;
}

export interface ListRecentOptions {
  days?: number;
  type?: MemoryType | string;
  limit?: number;
}

export interface RecentMemoryItem {
  path: string;
  title: string;
  type: string;
  project: string;
  tags: string[];
  updated: string;
  mtimeMs: number;
}

const CJK_CHAR_RE = /([\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g;
const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const ASCII_TOKEN_RE = /[A-Za-z0-9_]+/g;

/**
 * Separates CJK characters with spaces so SQLite FTS5 `unicode61`
 * indexes every CJK character as an individual token while keeping
 * ASCII/alphanumeric words intact.
 */
export function tokenizeForFts(text: string): string {
  return text.replace(CJK_CHAR_RE, ' $1 ').replace(/\s+/g, ' ').trim();
}

export function extractQueryTerms(rawQuery: string): string[] {
  const terms: string[] = [];
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return terms;
  }

  for (const match of trimmed.matchAll(CJK_RUN_RE)) {
    if (match[0]) {
      terms.push(match[0]);
    }
  }
  for (const match of trimmed.matchAll(ASCII_TOKEN_RE)) {
    if (match[0]) {
      terms.push(match[0]);
    }
  }

  return terms;
}

export function buildFtsMatchExpression(
  rawQuery: string,
  operator: 'AND' | 'OR' = 'AND',
): string {
  const terms = extractQueryTerms(rawQuery);
  if (terms.length === 0) {
    return '';
  }

  const clauses = terms.map((term) => {
    if (CJK_RUN_RE.test(term)) {
      CJK_RUN_RE.lastIndex = 0;
      const spaced = tokenizeForFts(term);
      return `"${spaced}"`;
    }
    const safe = term.replace(/"/g, '');
    return safe.length >= 2 ? `"${safe}"*` : `"${safe}"`;
  });

  return clauses.join(operator === 'OR' ? ' OR ' : ' ');
}

export function extractSnippet(body: string, rawQuery: string, maxLength = 220): string {
  const compact = body.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!compact) {
    return '';
  }

  const terms = extractQueryTerms(rawQuery);
  const lowerBody = compact.toLowerCase();
  let matchIndex = -1;

  for (const term of terms) {
    const idx = lowerBody.indexOf(term.toLowerCase());
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }

  if (matchIndex === -1) {
    return compact.length <= maxLength ? compact : `${compact.slice(0, maxLength)}...`;
  }

  const half = Math.floor(maxLength / 2);
  let start = Math.max(0, matchIndex - Math.floor(half / 2));
  let end = Math.min(compact.length, start + maxLength);
  if (end - start < maxLength && start > 0) {
    start = Math.max(0, end - maxLength);
  }

  const prefix = start > 0 ? '...' : '';
  const suffix = end < compact.length ? '...' : '';
  return `${prefix}${compact.slice(start, end).trim()}${suffix}`;
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

interface StoredDocRow {
  path: string;
  mtime_ms: number;
  content_hash: string;
}

interface SearchRow {
  path: string;
  title: string;
  type: string;
  project: string;
  tags: string;
  updated: string;
  body: string;
  rank: number;
}

interface RecentRow {
  path: string;
  title: string;
  type: string;
  project: string;
  tags: string;
  updated: string;
  mtime_ms: number;
}

export class MemoryIndexDb {
  readonly vaultPath: string;
  readonly dbPath: string;
  private db: Database.Database;

  constructor(vaultPath: string, dbPath?: string) {
    this.vaultPath = path.resolve(vaultPath);
    this.dbPath = dbPath ? path.resolve(dbPath) : getIndexDbPath(this.vaultPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        path TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        type TEXT NOT NULL,
        project TEXT NOT NULL,
        tags TEXT NOT NULL,
        updated TEXT NOT NULL,
        body TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        content_hash TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
        path UNINDEXED,
        title,
        tags,
        body,
        tokenize = 'unicode61'
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  syncIndex(): SyncIndexStats {
    const files = listVaultMarkdownFiles(this.vaultPath);
    const existingRows = this.db
      .prepare('SELECT path, mtime_ms, content_hash FROM docs')
      .all() as StoredDocRow[];

    const existingMap = new Map<string, StoredDocRow>();
    for (const row of existingRows) {
      existingMap.set(row.path, row);
    }

    const diskPaths = new Set<string>();
    let added = 0;
    let updated = 0;
    let removed = 0;
    let unchanged = 0;

    const deleteDocStmt = this.db.prepare('DELETE FROM docs WHERE path = ?');
    const deleteFtsStmt = this.db.prepare('DELETE FROM docs_fts WHERE path = ?');
    const updateMtimeStmt = this.db.prepare('UPDATE docs SET mtime_ms = ? WHERE path = ?');
    const upsertDocStmt = this.db.prepare(`
      INSERT INTO docs (path, title, type, project, tags, updated, body, mtime_ms, content_hash)
      VALUES (@path, @title, @type, @project, @tags, @updated, @body, @mtime_ms, @content_hash)
      ON CONFLICT(path) DO UPDATE SET
        title = excluded.title,
        type = excluded.type,
        project = excluded.project,
        tags = excluded.tags,
        updated = excluded.updated,
        body = excluded.body,
        mtime_ms = excluded.mtime_ms,
        content_hash = excluded.content_hash
    `);
    const insertFtsStmt = this.db.prepare(`
      INSERT INTO docs_fts (path, title, tags, body)
      VALUES (@path, @title, @tags, @body)
    `);

    const tx = this.db.transaction(() => {
      for (const file of files) {
        diskPaths.add(file.relativePath);
        const existing = existingMap.get(file.relativePath);

        if (existing && existing.mtime_ms === file.mtimeMs) {
          unchanged += 1;
          continue;
        }

        const raw = fs.readFileSync(file.absolutePath, 'utf8');
        const hash = sha256(raw);

        if (existing && existing.content_hash === hash) {
          updateMtimeStmt.run(file.mtimeMs, file.relativePath);
          unchanged += 1;
          continue;
        }

        const parsed = parseMarkdownDoc(
          this.vaultPath,
          file.relativePath,
          raw,
          new Date(file.mtimeMs),
        );
        const tagsStr = parsed.tags.join(', ');

        upsertDocStmt.run({
          path: parsed.path,
          title: parsed.title,
          type: parsed.type,
          project: parsed.project,
          tags: JSON.stringify(parsed.tags),
          updated: parsed.updated,
          body: parsed.body,
          mtime_ms: file.mtimeMs,
          content_hash: hash,
        });

        deleteFtsStmt.run(parsed.path);
        insertFtsStmt.run({
          path: parsed.path,
          title: tokenizeForFts(parsed.title),
          tags: tokenizeForFts(tagsStr),
          body: tokenizeForFts(parsed.body),
        });

        if (existing) {
          updated += 1;
        } else {
          added += 1;
        }
      }

      for (const existing of existingRows) {
        if (!diskPaths.has(existing.path)) {
          deleteDocStmt.run(existing.path);
          deleteFtsStmt.run(existing.path);
          removed += 1;
        }
      }
    });

    tx();

    return {
      added,
      updated,
      removed,
      unchanged,
      total: files.length,
    };
  }

  rebuild(): SyncIndexStats {
    this.db.exec('DELETE FROM docs; DELETE FROM docs_fts;');
    return this.syncIndex();
  }

  private runFtsQuery(
    matchExpr: string,
    options: { type?: string; project?: string; limit: number },
  ): SearchRow[] {
    const conditions: string[] = ['docs_fts MATCH @matchExpr'];
    const params: Record<string, unknown> = {
      matchExpr,
      limit: options.limit,
    };

    if (options.type && options.type.trim().length > 0) {
      conditions.push('docs.type = @type');
      params.type = options.type.trim();
    }

    if (options.project && options.project.trim().length > 0) {
      conditions.push('LOWER(docs.project) = LOWER(@project)');
      params.project = options.project.trim();
    }

    const sql = `
      SELECT
        docs.path,
        docs.title,
        docs.type,
        docs.project,
        docs.tags,
        docs.updated,
        docs.body,
        bm25(docs_fts, 0.0, 5.0, 3.0, 1.0) AS rank
      FROM docs_fts
      JOIN docs ON docs.path = docs_fts.path
      WHERE ${conditions.join(' AND ')}
      ORDER BY rank ASC, docs.updated DESC
      LIMIT @limit
    `;

    return this.db.prepare(sql).all(params) as SearchRow[];
  }

  search(options: SearchMemoryOptions): SearchMemoryHit[] {
    this.syncIndex();

    const limit = Math.max(1, Math.min(options.limit ?? 5, 50));
    const andExpr = buildFtsMatchExpression(options.query, 'AND');
    if (!andExpr) {
      return [];
    }

    let rows = this.runFtsQuery(andExpr, {
      type: options.type,
      project: options.project,
      limit,
    });

    // Fall back to OR if strict AND yields no matches for multi-term queries
    if (rows.length === 0 && extractQueryTerms(options.query).length > 1) {
      const orExpr = buildFtsMatchExpression(options.query, 'OR');
      if (orExpr) {
        rows = this.runFtsQuery(orExpr, {
          type: options.type,
          project: options.project,
          limit,
        });
      }
    }

    return rows.map((row) => {
      let tags: string[] = [];
      try {
        const parsed = JSON.parse(row.tags);
        if (Array.isArray(parsed)) {
          tags = parsed.map(String);
        }
      } catch {
        tags = [];
      }

      return {
        path: row.path,
        title: row.title,
        type: row.type,
        project: row.project,
        tags,
        updated: row.updated,
        snippet: extractSnippet(row.body, options.query),
        score: Number((-row.rank).toFixed(4)),
      };
    });
  }

  listRecent(options?: ListRecentOptions): RecentMemoryItem[] {
    this.syncIndex();

    const days = Math.max(1, Math.min(options?.days ?? 7, 365));
    const limit = Math.max(1, Math.min(options?.limit ?? 20, 100));
    const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
    const cutoffDate = new Date(cutoffMs);
    const pad = (n: number) => String(n).padStart(2, '0');
    const cutoffYmd = `${cutoffDate.getFullYear()}-${pad(cutoffDate.getMonth() + 1)}-${pad(cutoffDate.getDate())}`;

    const conditions: string[] = ['(updated >= @cutoffYmd OR mtime_ms >= @cutoffMs)'];
    const params: Record<string, unknown> = {
      cutoffYmd,
      cutoffMs,
      limit,
    };

    if (options?.type && options.type.trim().length > 0) {
      conditions.push('type = @type');
      params.type = options.type.trim();
    }

    const sql = `
      SELECT path, title, type, project, tags, updated, mtime_ms
      FROM docs
      WHERE ${conditions.join(' AND ')}
      ORDER BY updated DESC, mtime_ms DESC
      LIMIT @limit
    `;

    const rows = this.db.prepare(sql).all(params) as RecentRow[];
    return rows.map((row) => {
      let tags: string[] = [];
      try {
        const parsed = JSON.parse(row.tags);
        if (Array.isArray(parsed)) {
          tags = parsed.map(String);
        }
      } catch {
        tags = [];
      }
      return {
        path: row.path,
        title: row.title,
        type: row.type,
        project: row.project,
        tags,
        updated: row.updated,
        mtimeMs: row.mtime_ms,
      };
    });
  }
}

export function openMemoryIndex(vaultPath: string): MemoryIndexDb {
  fs.mkdirSync(getInternalDir(vaultPath), { recursive: true });
  return new MemoryIndexDb(vaultPath);
}
