import fs from 'node:fs';
import path from 'node:path';
import { getInternalDir } from './config.js';
import type { AgentId } from './sync.js';

export function clientId(name: unknown): AgentId | 'unknown' {
  switch (String(name).toLowerCase()) {
    case 'claude-code': case 'claude code': return 'claude-code';
    case 'codex': case 'codex-mcp-client': return 'codex';
    case 'antigravity': return 'antigravity';
    case 'opencode': return 'opencode';
    case 'dsh': case 'deepseek-harness': return 'deepseek-harness';
    case 'workbuddy': return 'workbuddy';
    default: return 'unknown';
  }
}

// Only initialized stdio sessions advertise presence. Ignore stale files after crashes.
export function trackConnection(root: string, name: unknown) {
  const dir = path.join(getInternalDir(root), 'connections');
  const file = path.join(dir, process.pid + '.json');
  const client = clientId(name);
  function refresh() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ client, at: Date.now() }), { mode: 0o600 });
    } catch { /* Presence is optional. */ }
  }
  refresh();
  const timer = setInterval(refresh, 60000);
  timer.unref();
  return () => {
    clearInterval(timer);
    try { fs.unlinkSync(file); } catch { /* already removed */ }
  };
}

export function liveClients(root: string, now: number) {
  const dir = path.join(getInternalDir(root), 'connections');
  const clients: ReturnType<typeof clientId>[] = [];
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return clients; }
  for (const file of names) {
    if (!/^[1-9]\d*\.json$/.test(file)) continue;
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (!Number.isFinite(record.at) || Math.abs(now - record.at) > 150000) continue;
      process.kill(parseInt(file, 10), 0);
      clients.push(clientId(record.client));
    } catch { /* unreadable, exited or being refreshed */ }
  }
  return clients;
}
