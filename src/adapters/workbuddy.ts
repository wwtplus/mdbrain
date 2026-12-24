import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIGEST_MARKER } from '../pipeline/cli-provider.js';
import { walkJsonlFiles } from './jsonl.js';
import {
  getLocalDateBounds,
  isTimestampInDate,
  projectNameFromCwd,
  type LogAdapter,
  type SessionTurn,
  type UnifiedSession,
} from './types.js';

// Desktop transcripts include tool calls both directly and wrapped by DeferExecuteTool.
// Inspect only the tool name, never the arguments or result as conversation text.
function isDigestCall(name: unknown, args: unknown): boolean {
  if (name === 'DeferExecuteTool') {
    try {
      const input = typeof args === 'string' ? JSON.parse(args) : args;
      name = input?.toolName;
    } catch {
      return false;
    }
  }
  return typeof name === 'string' && /^mcp__mdbrain(?:-[\w-]+)?__(prepare|commit)_digest$/.test(name);
}

export function parseWorkBuddyJsonl(
  file: string,
  bounds: ReturnType<typeof getLocalDateBounds>,
): UnifiedSession | null {
  if (fs.statSync(file).mtimeMs < bounds.startMs) return null;

  const turns: SessionTurn[] = [];
  let sessionId = path.basename(file, '.jsonl');
  let cwd: string | undefined;
  let requestStart = 0;
  let digestRequest = false;

  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // A live transcript can end in a partial line.
    }
    if (!row || typeof row !== 'object') continue;
    if (row.type === 'function_call' && isDigestCall(row.name, row.arguments)) {
      // Exclude just the digest exchange, retaining other work in the same chat.
      turns.length = requestStart;
      digestRequest = true;
      continue;
    }
    if (row.type !== 'message' || !Array.isArray(row.content)) continue;
    const role = row.role;
    if (role !== 'user' && !(role === 'assistant' && row.status === 'completed')) continue;

    // A single user message can include private context and error recovery
    // instructions alongside the actual query. Only accept known text blocks.
    const parts: string[] = [];
    for (const part of row.content) {
      if (typeof part?.text !== 'string') continue;
      if (role === 'user' && part.type === 'input_text') {
        const query = part.text.trim().match(/^<user_query>([\s\S]*?)<\/user_query>$/);
        if (query) parts.push(query[1]);
      } else if (role === 'assistant' && part.type === 'output_text') {
        parts.push(part.text);
      }
    }
    const text = parts.join('\n').trim();
    if (!text) continue;
    if (role === 'user') {
      requestStart = turns.length;
      digestRequest = text.startsWith(DIGEST_MARKER);
    }
    const ts = row.timestamp;
    if (digestRequest || (typeof ts !== 'number' && typeof ts !== 'string') ||
        !isTimestampInDate(ts, bounds)) continue;
    if (typeof row.sessionId === 'string' && row.sessionId) sessionId = row.sessionId;
    if (typeof row.cwd === 'string' && path.isAbsolute(row.cwd)) cwd ??= row.cwd;
    const timestamp = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts).toISOString();
    turns.push({ role, text, timestamp });
  }

  if (!turns.length) return null;
  return {
    id: `workbuddy:${sessionId}`,
    source: 'workbuddy',
    sourceLabel: 'WorkBuddy',
    project: projectNameFromCwd(cwd),
    cwd,
    startedAt: turns[0].timestamp!,
    updatedAt: turns[turns.length - 1].timestamp!,
    // A later day's append or usage update must not replay a previous day's work.
    watermark: createHash('sha256').update(JSON.stringify(turns)).digest('hex'),
    turns,
  };
}

export const workbuddyAdapter: LogAdapter = {
  id: 'workbuddy',
  displayName: 'WorkBuddy',
  detect(homeDir = os.homedir()) {
    return fs.statSync(path.join(homeDir, '.workbuddy', 'projects'), { throwIfNoEntry: false })?.isDirectory() ?? false;
  },
  collect({ date, homeDir = os.homedir() }) {
    const root = path.join(homeDir, '.workbuddy', 'projects');
    const bounds = getLocalDateBounds(date);
    const sessions: UnifiedSession[] = [];
    for (const file of walkJsonlFiles(root)) {
      try {
        const session = parseWorkBuddyJsonl(file, bounds);
        if (session) sessions.push(session);
      } catch {
        // One unreadable or removed file should not block other conversations.
      }
    }
    return sessions;
  },
};
