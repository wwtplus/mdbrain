import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CORE_MD_TEMPLATE } from '../templates/core-template.js';
import { listVaultMarkdownFiles } from '../core/vault.js';
import { openMemoryIndex } from '../core/index-db.js';
import { MEMORY_MAP_START, MEMORY_MAP_END, updateCoreMemoryMap } from '../core/memory-map.js';
import { backupFileBeforeModify } from '../core/symlink.js';
import { atomic, hash, local, peerStatus, progress, readLink, type Link, type Progress } from './store.js';

const day = /^daily\/(\d{4}-\d{2}-\d{2})\.md$/;
const shard = /^daily\/(\d{4}-\d{2}-\d{2})\/([a-f0-9]{12})\.md$/;
const roots = new Set(['daily', 'monthly', 'projects', 'notes', 'skills']);
const maxFile = 4 * 1024 * 1024;
const validHash = /^[a-f0-9]{64}$/;
type Manifest = Record<string, [string | null, string | null]>;
type Files = Record<string, string>;

// A local daily file retains its legacy path (including pending retry markers).
// On the wire each writer has its own stable file for that date.
function diskName(name: string, link: Link) {
  const m = shard.exec(name);
  return m && m[2] === link.id.slice(0, 12) ? 'daily/' + m[1] + '.md' : name;
}

function allowed(name: string) {
  const parts = name.split('/');
  return name === 'CORE.md' || (parts.length >= 2 && roots.has(parts[0]) &&
    name.length < 1024 && /\.md$/i.test(name) && !day.test(name) &&
    parts.every(p => p && !p.startsWith('.') && p !== 'node_modules' && p === p.trim() &&
      !/[\\\x00-\x1f\x7f]/.test(p)));
}

function checkedPath(vault: string, name: string) {
  let current = vault;
  const parts = name.split('/');
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
      throw new Error('不支持链接或非普通文件 ' + name);
    }
  }
  return current;
}

function read(file: string, core: boolean) {
  if (!fs.existsSync(file)) return undefined;
  if (fs.statSync(file).size > maxFile) throw new Error('同步文件超过 4 MiB ' + file);
  const text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));
  return core ? sharedCore(text) : text;
}

function sharedCore(text: string) {
  const start = text.indexOf(MEMORY_MAP_START);
  const end = text.indexOf(MEMORY_MAP_END);
  return start >= 0 && end > start ? text.slice(0, start) + MEMORY_MAP_START + '\n' + text.slice(end) : text;
}

function digest(text?: string) {
  return text === undefined ? null : hash(text);
}

function validate(manifest: Manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('同步清单无效');
  const seen = new Set<string>();
  for (const [name, pair] of Object.entries(manifest)) {
    const key = name.normalize('NFC').toLowerCase();
    if (!allowed(name) || seen.has(key) || !Array.isArray(pair) || pair.length !== 2 ||
        !pair.every(x => x === null || typeof x === 'string' && validHash.test(x))) {
      throw new Error('同步路径或文件摘要无效');
    }
    seen.add(key);
  }
}

export function snapshot(vault: string, link: Link) {
  const state = progress(vault, link);
  const files: Files = {};
  const manifest: Manifest = {};
  for (const {relativePath: file} of listVaultMarkdownFiles(vault)) {
    const key = file.replace(day, 'daily/$1/' + link.id.slice(0, 12) + '.md');
    if (!allowed(key)) continue;
    if (diskName(key, link) !== file) throw new Error('日报路径冲突 ' + file);
    const text = read(checkedPath(vault, file), file === 'CORE.md');
    if (text === undefined) throw new Error('读取期间发生变更，请重试');
    files[key] = text;
  }
  if (!files['CORE.md']) throw new Error('缺少 CORE.md，已暂停同步');
  for (const name of new Set([...Object.keys(files), ...Object.keys(state.base)])) {
    manifest[name] = [digest(files[name]), digest(state.base[name])];
  }
  validate(manifest);
  return { vault, link, state, files, manifest };
}
type Snapshot = ReturnType<typeof snapshot>;

export function delta(s: Snapshot, remote: Manifest): Files {
  validate(remote);
  validate({ ...s.manifest, ...remote });
  if (!remote['CORE.md']?.[0]) throw new Error('对端缺少 CORE.md');
  return Object.fromEntries(Object.entries(s.files).filter(([name]) => remote[name]?.[0] !== s.manifest[name][0]));
}

function merge(vault: string, first: string, base: string, second: string) {
  const temp = fs.mkdtempSync(local(vault, 'merge-'));
  try {
    const args = [first, base, second].map((value, i) => {
      const file = path.join(temp, String(i));
      fs.writeFileSync(file, value, {mode: 0o600});
      return file;
    });
    const result = spawnSync('/usr/bin/git', ['merge-file', '-p', ...args], {
      cwd: temp, encoding: 'utf8', timeout: 5000, maxBuffer: maxFile,
    });
    return result.status === 0 ? result.stdout : undefined;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function peerReport(vault: string) {
  const status = peerStatus(vault);
  if (!status) return;
  try {
    const {manifest} = snapshot(vault, readLink(vault)!);
    const pending = Object.values(manifest).filter(([now, base]) => now !== base).length;
    return {...status, pending};
  } catch {
    return {...status, pending: undefined};
  }
}

function saveCopy(vault: string, kind: string, name: string, text: string) {
  const file = local(vault, path.join(kind, hash(name), hash(text) + '.md'));
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(file)) atomic(file, text);
  return file;
}

export function apply(s: Snapshot, remote: Manifest, incoming: Files) {
  const { vault, link, files, state } = s;
  delta(s, remote);
  if (readLink(vault)?.remote !== link.remote) throw new Error('配对已变化');
  const current = progress(vault, link);
  if (current.lastSync !== state.lastSync) throw new Error('同步进度已变化，请重试');
  const next: Progress = { remote: link.remote, base: {}, conflicts: [] };
  const writes = new Map<string, string | undefined>();
  for (const name of new Set([...Object.keys(s.manifest), ...Object.keys(remote)])) {
    const ours = files[name];
    const [theirHash, theirBase] = remote[name] ?? [null, null];
    const same = digest(ours) === theirHash;
    const theirs = same ? ours : theirHash === null ? undefined : incoming[name];
    if ((theirs !== undefined && (typeof theirs !== 'string' || Buffer.byteLength(theirs) > maxFile)) ||
        (name === 'CORE.md' && !theirs?.trim()) || digest(theirs) !== theirHash) throw new Error('文件校验失败 ' + name);
    const base = state.base[name];
    let value: string | undefined = ours;
    let conflict = false;
    // A new vault has no preferences of its own. Ignore only the exact built-in
    // template, and only before this path has ever had a common version.
    if (!same && name === 'CORE.md' && base === undefined && theirBase === null &&
        (ours === sharedCore(CORE_MD_TEMPLATE) || theirs === sharedCore(CORE_MD_TEMPLATE))) {
      value = ours === sharedCore(CORE_MD_TEMPLATE) ? theirs : ours;
    } else if (!same) {
      if (digest(base) !== theirBase) conflict = true;
      else if (ours === base) value = theirs;
      else if (theirs !== base) {
        if (base !== undefined && ours !== undefined && theirs !== undefined) {
          value = link.id < link.remote ? merge(vault, ours, base, theirs) : merge(vault, theirs, base, ours);
          conflict = value === undefined;
        } else conflict = true;
      }
    }
    if (conflict) {
      const copy = saveCopy(vault, 'conflicts', name, theirs ?? '');
      next.conflicts.push({file: diskName(name, link), copy, deleted: theirs === undefined});
      if (base !== undefined) next.base[name] = base;
      continue;
    }
    if (value !== undefined) next.base[name] = value;
    if (value !== ours) writes.set(name, value);
  }
  // No asynchronous gaps between the final comparison and replacing the file.
  for (const [name, value] of writes) {
    const file = checkedPath(vault, diskName(name, link));
    const old = read(file, name === 'CORE.md');
    if (old !== files[name]) throw new Error('同步期间文件已改变 ' + name);
    if (name === 'CORE.md') backupFileBeforeModify(file);
    if (old !== undefined) saveCopy(vault, 'versions', name, fs.readFileSync(file, 'utf8'));
    if (value === undefined) fs.unlinkSync(file);
    else {
      fs.mkdirSync(path.dirname(file), {recursive: true});
      atomic(file, value);
    }
  }
  if (writes.size || !state.lastSync) {
    updateCoreMemoryMap(vault, {backup: !writes.has('CORE.md')});
    const db = openMemoryIndex(vault);
    try { db.syncIndex(); } finally { db.close(); }
  }
  next.lastSync = new Date().toISOString();
  atomic(local(vault, 'progress.json'), JSON.stringify(next));
  return { changed: writes.size, conflicts: next.conflicts.length };
}
