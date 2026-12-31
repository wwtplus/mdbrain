import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  CORE_MD_TEMPLATE,
  VAULT_GITIGNORE_TEMPLATE,
} from '../templates/core-template.js';
import {
  type MdbrainConfig,
  getVaultConfigPath,
  loadVaultConfig,
  saveVaultConfig,
  writeGlobalRc,
} from './config.js';
import { backupFileBeforeModify } from './symlink.js';

export type MemoryType = 'core' | 'daily' | 'monthly' | 'project' | 'note' | 'skill';

export interface ParsedMemoryDoc {
  path: string; // POSIX relative path inside vault
  absolutePath: string;
  title: string;
  type: MemoryType;
  project: string;
  tags: string[];
  updated: string;
  body: string;
  raw: string;
  frontmatter: Record<string, unknown>;
}

export interface InitVaultOptions {
  initialConfig?: MdbrainConfig;
  initGit?: boolean;
  updateGlobalRc?: boolean;
  homeDir?: string;
}

export interface InitVaultResult {
  vaultPath: string;
  createdDirs: string[];
  coreCreated: boolean;
  gitignoreCreated: boolean;
  gitignoreBackup?: string;
  configPath: string;
  gitInitialized: boolean;
  globalRcPath?: string;
}

export const VAULT_DIRS = [
  'daily',
  'monthly',
  'projects',
  'notes',
  'skills',
  'skills-inbox',
  '.mdbrain',
] as const;

const IGNORED_DIRS = new Set(['.git', '.mdbrain', 'node_modules']);

export function toPosixPath(relPath: string): string {
  return relPath.split(path.sep).join('/');
}

export function formatDateYmd(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Resolves a vault-relative path safely, preventing path traversal or writes
 * into `.git/` or `.mdbrain/`.
 */
export function resolveSafeVaultPath(
  vaultPath: string,
  relativePath: string,
  options?: { allowInternal?: boolean },
): { relativePath: string; absolutePath: string } {
  const cleaned = relativePath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned) {
    throw new Error('Memory path cannot be empty.');
  }
  if (path.isAbsolute(relativePath)) {
    throw new Error(`Memory path must be relative to the vault: ${relativePath}`);
  }

  const root = path.resolve(vaultPath);
  const abs = path.resolve(root, cleaned);
  const rel = path.relative(root, abs);

  if (rel.startsWith('..') || path.isAbsolute(rel) || rel === '') {
    throw new Error(`Path escapes vault root: ${relativePath}`);
  }

  const posixRel = toPosixPath(rel);
  const firstSegment = posixRel.split('/')[0];
  if (!options?.allowInternal && (firstSegment === '.git' || firstSegment === '.mdbrain')) {
    throw new Error(`Access to internal directory "${firstSegment}" is not allowed.`);
  }

  return { relativePath: posixRel, absolutePath: abs };
}

export function inferTypeFromPath(posixRelPath: string): MemoryType {
  if (posixRelPath === 'CORE.md') {
    return 'core';
  }
  const top = posixRelPath.split('/')[0];
  switch (top) {
    case 'daily':
      return 'daily';
    case 'monthly':
      return 'monthly';
    case 'projects':
      return 'project';
    case 'skills':
    case 'skills-inbox':
      return 'skill';
    default:
      return 'note';
  }
}

export function inferProjectFromPath(posixRelPath: string): string {
  const parts = posixRelPath.split('/');
  if (parts[0] === 'projects' && parts.length >= 2) {
    if (parts.length === 2) {
      return parts[1].replace(/\.md$/i, '');
    }
    return parts[1];
  }
  return '';
}

function extractFirstHeading(body: string): string | null {
  const match = body.match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1].trim() : null;
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,，\s]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function normalizeUpdated(raw: unknown, fallbackDate?: Date): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return formatDateYmd(raw);
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return fallbackDate ? formatDateYmd(fallbackDate) : '';
}

function normalizeType(raw: unknown, fallback: MemoryType): MemoryType {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (
      lower === 'core' ||
      lower === 'daily' ||
      lower === 'monthly' ||
      lower === 'project' ||
      lower === 'note' ||
      lower === 'skill'
    ) {
      return lower;
    }
  }
  return fallback;
}

// Markdown (including synchronized notes) is data. Never evaluate JS frontmatter.
function parseMatter(raw: string) {
  return matter(raw, { engines: { javascript: () => { throw new Error('Unsupported frontmatter'); } } });
}

export function parseMarkdownDoc(
  vaultPath: string,
  relativePath: string,
  rawContent: string,
  mtime?: Date,
): ParsedMemoryDoc {
  const { relativePath: posixRel, absolutePath } = resolveSafeVaultPath(vaultPath, relativePath);

  let data: Record<string, unknown> = {};
  let body = rawContent;

  try {
    const parsed = parseMatter(rawContent);
    if (parsed.data && typeof parsed.data === 'object') {
      data = parsed.data as Record<string, unknown>;
    }
    body = parsed.content;
  } catch {
    // Graceful fallback: plain Markdown or malformed frontmatter must still be readable & indexable
    data = {};
    body = rawContent;
  }

  const inferredType = inferTypeFromPath(posixRel);
  const type = normalizeType(data.type, inferredType);
  const titleFromFm = typeof data.title === 'string' ? data.title.trim() : '';
  const fallbackTitle = path.basename(posixRel, path.extname(posixRel));
  const title = titleFromFm || extractFirstHeading(body) || fallbackTitle;
  const project =
    typeof data.project === 'string' && data.project.trim().length > 0
      ? data.project.trim()
      : inferProjectFromPath(posixRel);
  const tags = normalizeTags(data.tags);
  const updated = normalizeUpdated(data.updated, mtime);

  return {
    path: posixRel,
    absolutePath,
    title,
    type,
    project,
    tags,
    updated,
    body,
    raw: rawContent,
    frontmatter: data,
  };
}

export function readMemoryFile(vaultPath: string, relativePath: string): ParsedMemoryDoc {
  const { relativePath: posixRel, absolutePath } = resolveSafeVaultPath(vaultPath, relativePath);
  const date = /^daily\/(\d{4}-\d{2}-\d{2})\.md$/.exec(posixRel)?.[1];
  if (date) {
    const dir = path.join(vaultPath, 'daily', date);
    if (fs.lstatSync(dir, {throwIfNoEntry: false})?.isDirectory()) {
      const parts = fs.readdirSync(dir, {withFileTypes: true})
        .filter(f => f.isFile() && /^[a-f0-9]{12}\.md$/.test(f.name))
        .map(f => '## Mac ' + f.name.slice(0, 12) + '\n\n' + fs.readFileSync(path.join(dir, f.name), 'utf8'));
      if (parts.length) {
        if (fs.existsSync(absolutePath)) parts.unshift(fs.readFileSync(absolutePath, 'utf8'));
        return parseMarkdownDoc(vaultPath, posixRel, parts.join('\n\n'), fs.statSync(dir).mtime);
      }
    }
  }
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Memory file not found: ${posixRel}`);
  }
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) {
    throw new Error(`Target is not a file: ${posixRel}`);
  }
  const raw = fs.readFileSync(absolutePath, 'utf8');
  return parseMarkdownDoc(vaultPath, posixRel, raw, stat.mtime);
}

export interface WriteMemoryOptions {
  mode?: 'overwrite' | 'append';
  title?: string;
  type?: MemoryType;
  project?: string;
  tags?: string[];
  now?: Date;
}

export function writeMemoryFile(
  vaultPath: string,
  relativePath: string,
  content: string,
  options?: WriteMemoryOptions,
): ParsedMemoryDoc {
  const normalizedInput = relativePath.trim().endsWith('.md')
    ? relativePath.trim()
    : `${relativePath.trim()}.md`;
  const { relativePath: posixRel, absolutePath } = resolveSafeVaultPath(vaultPath, normalizedInput);
  const mode = options?.mode ?? 'overwrite';
  const now = options?.now ?? new Date();
  const today = formatDateYmd(now);

  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });

  const exists = fs.existsSync(absolutePath);
  let finalRaw: string;

  if (mode === 'append' && exists) {
    const existingRaw = fs.readFileSync(absolutePath, 'utf8');
    const trimmedAppend = content.trim();
    try {
      const parsed = parseMatter(existingRaw);
      const hasFrontmatter = Object.keys(parsed.data || {}).length > 0;
      if (hasFrontmatter) {
        const updatedData = { ...parsed.data, updated: today };
        const mergedBody = `${parsed.content.trimEnd()}\n\n${trimmedAppend}\n`;
        finalRaw = matter.stringify(mergedBody, updatedData);
      } else {
        finalRaw = `${existingRaw.trimEnd()}\n\n${trimmedAppend}\n`;
      }
    } catch {
      finalRaw = `${existingRaw.trimEnd()}\n\n${trimmedAppend}\n`;
    }
  } else {
    // Overwrite or creating a brand-new file
    const hasExplicitFrontmatter = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(content);
    if (hasExplicitFrontmatter) {
      try {
        const parsed = parseMatter(content);
        const mergedData: Record<string, unknown> = {
          ...parsed.data,
          updated: parsed.data.updated ?? today,
        };
        if (options?.title && !mergedData.title) mergedData.title = options.title;
        if (options?.type && !mergedData.type) mergedData.type = options.type;
        if (options?.project && !mergedData.project) mergedData.project = options.project;
        if (options?.tags && !mergedData.tags) mergedData.tags = options.tags;
        finalRaw = matter.stringify(parsed.content.replace(/^\r?\n/, ''), mergedData);
      } catch {
        finalRaw = content.endsWith('\n') ? content : `${content}\n`;
      }
    } else if (posixRel === 'CORE.md') {
      finalRaw = content.endsWith('\n') ? content : `${content}\n`;
    } else {
      const inferredType = options?.type ?? inferTypeFromPath(posixRel);
      const inferredProject = options?.project ?? inferProjectFromPath(posixRel);
      const inferredTitle =
        options?.title ||
        extractFirstHeading(content) ||
        path.basename(posixRel, path.extname(posixRel));

      const fm: Record<string, unknown> = {
        title: inferredTitle,
        type: inferredType,
      };
      if (inferredProject) {
        fm.project = inferredProject;
      }
      if (options?.tags && options.tags.length > 0) {
        fm.tags = options.tags;
      }
      fm.updated = today;

      const normalizedBody = content.trimStart();
      finalRaw = matter.stringify(
        normalizedBody.endsWith('\n') ? normalizedBody : `${normalizedBody}\n`,
        fm,
      );
    }
  }

  fs.writeFileSync(absolutePath, finalRaw, 'utf8');
  return parseMarkdownDoc(vaultPath, posixRel, finalRaw, now);
}

export interface VaultFileEntry {
  relativePath: string;
  absolutePath: string;
  mtimeMs: number;
}

export function listVaultMarkdownFiles(
  vaultPath: string,
  options?: { includeSkillsInbox?: boolean },
): VaultFileEntry[] {
  const root = path.resolve(vaultPath);
  if (!fs.existsSync(root)) {
    return [];
  }

  const includeSkillsInbox = options?.includeSkillsInbox ?? false;
  const results: VaultFileEntry[] = [];

  function walk(dir: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const abs = path.join(dir, entry.name);
      const rel = toPosixPath(path.relative(root, abs));

      if (entry.isDirectory()) {
        if (!includeSkillsInbox && rel === 'skills-inbox') {
          continue;
        }
        walk(abs);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const stat = fs.statSync(abs);
        results.push({
          relativePath: rel,
          absolutePath: abs,
          mtimeMs: Math.floor(stat.mtimeMs),
        });
      }
    }
  }

  walk(root);
  results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return results;
}

export function initVault(vaultPath: string, options?: InitVaultOptions): InitVaultResult {
  const root = path.resolve(vaultPath);
  const createdDirs: string[] = [];

  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }

  for (const dir of VAULT_DIRS) {
    const target = path.join(root, dir);
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: true });
      createdDirs.push(dir);
    }
  }

  const corePath = path.join(root, 'CORE.md');
  let coreCreated = false;
  if (!fs.existsSync(corePath)) {
    fs.writeFileSync(corePath, CORE_MD_TEMPLATE, 'utf8');
    coreCreated = true;
  }

  const gitignorePath = path.join(root, '.gitignore');
  let gitignoreCreated = false;
  let gitignoreBackup: string | undefined;
  const ignoreStat = fs.lstatSync(gitignorePath, { throwIfNoEntry: false });
  if (!ignoreStat) {
    fs.writeFileSync(gitignorePath, VAULT_GITIGNORE_TEMPLATE, 'utf8');
    gitignoreCreated = true;
  } else {
    if (!ignoreStat.isFile()) {
      throw new Error(`Expected a regular .gitignore file at ${gitignorePath}`);
    }
    const original = fs.readFileSync(gitignorePath, 'utf8');
    // A later negation can re-include the directory. Put the final rule after it.
    let ignored = false;
    for (const line of original.split(/\r?\n/)) {
      if (/^\/?\.mdbrain\/? *$/.test(line)) ignored = true;
      if (line.startsWith('!')) ignored = false;
    }
    if (!ignored) {
      const eol = original.includes('\r\n') ? '\r\n' : '\n';
      const separator = original && !original.endsWith('\n') ? eol : '';
      gitignoreBackup = backupFileBeforeModify(gitignorePath);
      fs.appendFileSync(gitignorePath, `${separator}.mdbrain/${eol}`);
    }
  }

  const configPath = getVaultConfigPath(root);
  const config = loadVaultConfig(root);
  if (!fs.existsSync(configPath)) saveVaultConfig(root, options?.initialConfig ?? config);

  let globalRcPath: string | undefined;
  if (options?.updateGlobalRc !== false) {
    globalRcPath = writeGlobalRc(root, options?.homeDir);
  }

  let gitInitialized = false;
  if (options?.initGit !== false && !fs.existsSync(path.join(root, '.git'))) {
    try {
      execFileSync('git', ['init', '--quiet'], { cwd: root, stdio: 'ignore' });
      gitInitialized = true;
    } catch {
      gitInitialized = false;
    }
  }

  return {
    vaultPath: root,
    createdDirs,
    coreCreated,
    gitignoreCreated,
    gitignoreBackup,
    configPath,
    gitInitialized,
    globalRcPath,
  };
}
