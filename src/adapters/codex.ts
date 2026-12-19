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

function extractCodexText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (
      (obj.type === 'input_text' || obj.type === 'output_text' || obj.type === 'text') &&
      typeof obj.text === 'string'
    ) {
      parts.push(obj.text);
    }
  }
  return parts.join('\n').trim();
}

export function parseCodexJsonl(
  filePath: string,
  bounds: { startMs: number; endMs: number },
): UnifiedSession | null {
  const stat = fs.statSync(filePath);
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

    const type = obj.type;
    const payload = (obj.payload ?? {}) as Record<string, unknown>;
    const ts = typeof obj.timestamp === 'string' ? obj.timestamp : undefined;

    if (type === 'session_meta') {
      if (typeof payload.id === 'string' && payload.id) {
        sessionId = payload.id;
      }
      if (typeof payload.cwd === 'string' && payload.cwd) {
        cwd = payload.cwd;
      }
      continue;
    }

    if (type === 'turn_context' && typeof payload.cwd === 'string' && payload.cwd && !cwd) {
      cwd = payload.cwd;
      continue;
    }

    if (type !== 'response_item') {
      continue;
    }

    if (ts && !isTimestampInDate(ts, bounds)) {
      continue;
    }

    if (payload.type === 'message') {
      const role = payload.role;
      if (role !== 'user' && role !== 'assistant') {
        continue;
      }
      const text = extractCodexText(payload.content);
      if (!text) continue;

      if (ts) {
        if (!startedAt || ts < startedAt) startedAt = ts;
        if (!updatedAt || ts > updatedAt) updatedAt = ts;
      }

      turns.push({ role, text, timestamp: ts });
    } else if (payload.type === 'function_call') {
      const name = String(payload.name ?? '');
      const argsStr = typeof payload.arguments === 'string' ? payload.arguments : '';
      let command: string | undefined;
      let touchedFile: string | undefined;

      try {
        const parsedArgs = JSON.parse(argsStr) as Record<string, unknown>;
        if (typeof parsedArgs.cmd === 'string') {
          command = parsedArgs.cmd.slice(0, 200);
        } else if (typeof parsedArgs.command === 'string') {
          command = parsedArgs.command.slice(0, 200);
        }
        if (typeof parsedArgs.path === 'string' && /write|edit|patch|create/i.test(name)) {
          touchedFile = parsedArgs.path;
        }
      } catch {
        // ignore unparseable args
      }

      if (command || touchedFile) {
        if (ts) {
          if (!startedAt || ts < startedAt) startedAt = ts;
          if (!updatedAt || ts > updatedAt) updatedAt = ts;
        }
        turns.push({
          role: 'assistant',
          text: '',
          timestamp: ts,
          commands: command ? [command] : undefined,
          filesTouched: touchedFile ? [touchedFile] : undefined,
        });
      }
    }
  }

  if (turns.length === 0) {
    return null;
  }

  const fallbackIso = new Date(stat.mtimeMs).toISOString();
  const effectiveUpdatedAt = updatedAt || fallbackIso;
  return {
    id: `codex:${sessionId}`,
    source: 'codex',
    sourceLabel: 'Codex',
    project: projectNameFromCwd(cwd),
    cwd,
    startedAt: startedAt || fallbackIso,
    updatedAt: effectiveUpdatedAt,
    watermark: `${effectiveUpdatedAt}:${turns.length}`,
    turns,
  };
}

export const codexAdapter: LogAdapter = {
  id: 'codex',
  displayName: 'Codex',
  detect(homeDir = os.homedir()): boolean {
    return fs.existsSync(path.join(homeDir, '.codex', 'sessions'));
  },
  collect(options: CollectOptions): UnifiedSession[] {
    const homeDir = options.homeDir ?? os.homedir();
    const root = path.join(homeDir, '.codex', 'sessions');
    if (!fs.existsSync(root)) {
      return [];
    }
    const bounds = getLocalDateBounds(options.date);
    const files = walkJsonlFiles(root, 4);
    const sessions: UnifiedSession[] = [];
    for (const file of files) {
      try {
        const session = parseCodexJsonl(file, bounds);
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
