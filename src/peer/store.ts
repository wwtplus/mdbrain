import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { backupFileBeforeModify } from '../core/symlink.js';

export interface Link {
  id: string;
  remote: string;
  initiator: boolean;
  host?: string;
}

export interface Progress {
  remote: string;
  lastSync?: string;
  base: Record<string, string>;
  conflicts: { file: string; copy: string; deleted: boolean }[];
}

export function hash(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function local(vault: string, name: string) {
  return path.join(vault, '.mdbrain', 'peer', name);
}

export function atomic(file: string, text: string) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
  try { fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}

export function readLink(vault: string): Link | undefined {
  const file = local(vault, 'link.json');
  if (!fs.existsSync(file)) return;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data === null) return;
  if (![data.id, data.remote].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) ||
      data.id === data.remote) throw new Error('无效的配对配置');
  return data;
}

export function setLink(vault: string, link: Link | null) {
  const file = local(vault, 'link.json');
  if (link && readLink(vault)) throw new Error('已有配对，请先解除');
  backupFileBeforeModify(file);
  atomic(file, JSON.stringify(link));
  const state = local(vault, 'progress.json');
  if (fs.existsSync(state)) fs.renameSync(state, state + '.bak.' + Date.now());
}

export function progress(vault: string, link: Link): Progress {
  const file = local(vault, 'progress.json');
  if (fs.existsSync(file)) {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state.remote === link.remote) return state;
  }
  return { remote: link.remote, base: {}, conflicts: [] };
}

export function peerStatus(vault: string) {
  const link = readLink(vault);
  if (!link) return;
  const { lastSync, conflicts } = progress(vault, link);
  return { device: link.id.slice(0, 12), remote: link.remote.slice(0, 12), lastSync,
    conflicts: conflicts.length, recent: Boolean(lastSync && Date.now() - Date.parse(lastSync) < 150000) };
}
