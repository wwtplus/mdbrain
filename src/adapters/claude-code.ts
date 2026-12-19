import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getLocalDateBounds,
  isTimestampInDate,
  projectNameFromCwd,
  type CollectOptions,
  type LogAdapter,
  type SessionTurn,
  type UnifiedSession,
} from './types.js';

function walkJsonlFiles(dir: string, maxDepth = 4): string[] {
  if (maxDepth < 0 || !fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsonlFiles(full, maxDepth - 1));
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      results.push(full);
    }
  }
  return results;
}

function extractClaudeMessageContent(
  content: unknown,
): { text: string; filesTouched: string[]; commands: string[] } {
  const filesTouched: string[] = [];
  const commands: string[] = [];

  if (typeof content === 'string') {
    return { text: content, filesTouched, commands };
  }
  if (!Array.isArray(content)) {
    return { text: '', filesTouched, commands };
  }

  const textParts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') {
      continue;
    }
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string') {
      textParts.push(b.text);
    } else if (b.type === 'tool_use') {
      const name = String(b.name ?? '');
      const input = (b.input ?? {}) as Record<string, unknown>;
      const filePath =
        typeof input.file_path === 'string'
          ? input.file_path
          : typeof input.path === 'string'
            ? input.path
            : undefined;
      if (filePath && /write|edit|create|patch/i.test(name)) {
        filesTouched.push(filePath);
      }
      if (typeof input.command === 'string' && /bash|shell|exec/i.test(name)) {
        commands.push(input.command.slice(0, 200));
      }
    }
    // Intentionally skip `tool_result` raw content (heavy noise)
  }

  return { text: textParts.join('\n').trim(), filesTouched, commands };
}

export function parseClaudeCodeJsonl(
  filePath: string,
  bounds: { startMs: number; endMs: number },
): UnifiedSession | null {
  const stat = fs.statSync(filePath);
  // Fast pre-filter: if file was last modified before the target day started, skip reading
  if (stat.mtimeMs < bounds.startMs) {
    return null;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const turns: SessionTurn[] = [];
  let sessionId = path.basename(filePath, '.jsonl');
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
    }
    if (typeof obj.cwd === 'string' && obj.cwd && !cwd) {
      cwd = obj.cwd;
    }

    const type = obj.type;
    if (type !== 'user' && type !== 'assistant') {
      continue;
    }

    const ts = typeof obj.timestamp === 'string' ? obj.timestamp : undefined;
    if (ts && !isTimestampInDate(ts, bounds)) {
      continue;
    }

    const msg = obj.message as Record<string, unknown> | undefined;
    const role = msg?.role === 'assistant' || type === 'assistant' ? 'assistant' : 'user';
    const extracted = extractClaudeMessageContent(msg?.content ?? obj.content);

    if (!extracted.text && extracted.filesTouched.length === 0 && extracted.commands.length === 0) {
      continue;
    }

    if (ts) {
      if (!startedAt || ts < startedAt) startedAt = ts;
      if (!updatedAt || ts > updatedAt) updatedAt = ts;
    }

    turns.push({
      role,
      text: extracted.text,
      timestamp: ts,
      filesTouched: extracted.filesTouched.length > 0 ? extracted.filesTouched : undefined,
      commands: extracted.commands.length > 0 ? extracted.commands : undefined,
    });
  }

  if (turns.length === 0) {
    return null;
  }

  const fallbackIso = new Date(stat.mtimeMs).toISOString();
  const effectiveUpdatedAt = updatedAt || fallbackIso;
  const fileStem = path.basename(filePath, '.jsonl');
  const uniqueId = fileStem === sessionId ? sessionId : `${sessionId}:${fileStem}`;
  return {
    id: `claude-code:${uniqueId}`,
    source: 'claude-code',
    sourceLabel: 'Claude Code',
    project: projectNameFromCwd(cwd),
    cwd,
    startedAt: startedAt || fallbackIso,
    updatedAt: effectiveUpdatedAt,
    watermark: `${effectiveUpdatedAt}:${turns.length}`,
    turns,
  };
}

export const claudeCodeAdapter: LogAdapter = {
  id: 'claude-code',
  displayName: 'Claude Code',
  detect(homeDir = os.homedir()): boolean {
    return fs.existsSync(path.join(homeDir, '.claude', 'projects'));
  },
  collect(options: CollectOptions): UnifiedSession[] {
    const homeDir = options.homeDir ?? os.homedir();
    const root = path.join(homeDir, '.claude', 'projects');
    if (!fs.existsSync(root)) {
      return [];
    }
    const bounds = getLocalDateBounds(options.date);
    const files = walkJsonlFiles(root, 3);
    const sessions: UnifiedSession[] = [];
    for (const file of files) {
      try {
        const session = parseClaudeCodeJsonl(file, bounds);
        if (session) {
          sessions.push(session);
        }
      } catch {
        // Graceful degradation per file
      }
    }
    return sessions;
  },
};
