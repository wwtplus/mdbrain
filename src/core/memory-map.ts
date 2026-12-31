import { backupFileBeforeModify } from './symlink.js';
import fs from 'node:fs';
import path from 'node:path';
import { listVaultMarkdownFiles, parseMarkdownDoc } from './vault.js';

export const MEMORY_MAP_START = '<!-- mdbrain:memory-map:start -->';
export const MEMORY_MAP_END = '<!-- mdbrain:memory-map:end -->';

export interface MemoryMapOptions {
  backup?: boolean;
  maxEntries?: number; // Hard cap for projects/notes/skills lines (default 12)
  maxDailyDates?: number; // Max recent daily dates on the single daily line (default 5)
}

export interface MemoryMapResult {
  updated: boolean;
  entryCount: number;
  dailyCount: number;
  mapLines: string[];
}

interface CandidateEntry {
  path: string;
  title: string;
  tags: string[];
  pinned: boolean;
  updated: string;
  mtimeMs: number;
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function buildMemoryMapLines(
  vaultPath: string,
  options?: MemoryMapOptions,
): { lines: string[]; entryCount: number; dailyCount: number } {
  const maxEntries = Math.max(1, Math.min(options?.maxEntries ?? 12, 20));
  const maxDailyDates = Math.max(1, Math.min(options?.maxDailyDates ?? 5, 10));

  const files = listVaultMarkdownFiles(vaultPath, { includeSkillsInbox: false });
  const dailyDates: string[] = [];
  const candidates: CandidateEntry[] = [];

  for (const file of files) {
    if (file.relativePath === 'CORE.md') {
      continue;
    }

    if (file.relativePath.startsWith('daily/')) {
      const stem = /^daily\/(\d{4}-\d{2}-\d{2})\/[a-f0-9]{12}\.md$/.exec(file.relativePath)?.[1] ?? path.basename(file.relativePath, '.md');
      if (!dailyDates.includes(stem)) dailyDates.push(stem);
      continue;
    }

    if (file.relativePath.startsWith('monthly/')) {
      continue;
    }

    try {
      const raw = fs.readFileSync(file.absolutePath, 'utf8');
      const doc = parseMarkdownDoc(vaultPath, file.relativePath, raw, new Date(file.mtimeMs));
      candidates.push({
        path: doc.path,
        title: doc.title,
        tags: doc.tags,
        pinned: Boolean(doc.frontmatter.pinned),
        updated: doc.updated,
        mtimeMs: file.mtimeMs,
      });
    } catch {
      // Skip unreadable files
    }
  }

  dailyDates.sort((a, b) => b.localeCompare(a));
  const recentDaily = dailyDates.slice(0, maxDailyDates);

  candidates.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.updated !== b.updated) return b.updated.localeCompare(a.updated);
    return b.mtimeMs - a.mtimeMs;
  });

  const selected = candidates.slice(0, maxEntries);
  const lines: string[] = [];

  for (const item of selected) {
    const pinTag = item.pinned ? ' [pinned]' : '';
    const tagsPart =
      item.tags.length > 0 ? ` (${item.tags.slice(0, 4).join(', ')})` : '';
    const desc = truncateText(`${item.title}${tagsPart}`, 68);
    lines.push(`- \`${item.path}\`${pinTag} — ${desc}`);
  }

  if (recentDaily.length > 0) {
    lines.push(`- \`daily/\` — Recent digests: ${recentDaily.join(', ')}`);
  }

  if (lines.length === 0) {
    lines.push('- _(No notes indexed yet)_');
  }

  return {
    lines,
    entryCount: selected.length,
    dailyCount: recentDaily.length,
  };
}

/**
 * Updates the bounded Hot Memory Map block inside `<vault>/CORE.md`.
 * Preserves all user-authored rules outside the marker comments.
 */
export function updateCoreMemoryMap(
  vaultPath: string,
  options?: MemoryMapOptions,
): MemoryMapResult {
  const corePath = path.join(path.resolve(vaultPath), 'CORE.md');
  if (!fs.existsSync(corePath)) {
    return { updated: false, entryCount: 0, dailyCount: 0, mapLines: [] };
  }

  const { lines, entryCount, dailyCount } = buildMemoryMapLines(vaultPath, options);
  const block = `${MEMORY_MAP_START}\n${lines.join('\n')}\n${MEMORY_MAP_END}`;
  const current = fs.readFileSync(corePath, 'utf8');

  let next: string;
  const startIdx = current.indexOf(MEMORY_MAP_START);
  const endIdx = current.indexOf(MEMORY_MAP_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    next =
      current.slice(0, startIdx) +
      block +
      current.slice(endIdx + MEMORY_MAP_END.length);
  } else {
    next = `${current.trimEnd()}\n\n## 5. Hot Memory Map (Auto-maintained, capped <= 15 lines)\n${block}\n`;
  }

  if (next === current) {
    return { updated: false, entryCount, dailyCount, mapLines: lines };
  }

  if (options?.backup) backupFileBeforeModify(corePath);
  fs.writeFileSync(corePath, next, 'utf8');
  return { updated: true, entryCount, dailyCount, mapLines: lines };
}
