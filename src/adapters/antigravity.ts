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

function findTranscriptFiles(brainDir: string): string[] {
  if (!fs.existsSync(brainDir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const convDir = path.join(brainDir, entry.name);
    const nested = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
    const direct = path.join(convDir, 'transcript.jsonl');
    if (fs.existsSync(nested)) {
      results.push(nested);
    } else if (fs.existsSync(direct)) {
      results.push(direct);
    }
  }
  return results;
}

function extractTextFromAny(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => extractTextFromAny(item))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.response === 'string') return obj.response.trim();
    if (typeof obj.modifiedResponse === 'string') return obj.modifiedResponse.trim();
    if (typeof obj.content === 'string') return obj.content.trim();
    if (Array.isArray(obj.items)) return extractTextFromAny(obj.items);
    if (Array.isArray(obj.parts)) return extractTextFromAny(obj.parts);
  }
  return '';
}

export function parseAntigravityTranscript(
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
  const pathParts = filePath.split(path.sep);
  const brainIdx = pathParts.lastIndexOf('brain');
  const sessionId =
    brainIdx !== -1 && pathParts[brainIdx + 1]
      ? pathParts[brainIdx + 1]
      : path.basename(path.dirname(filePath));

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

    const ts =
      typeof obj.created_at === 'string'
        ? obj.created_at
        : typeof obj.timestamp === 'string'
          ? obj.timestamp
          : undefined;
    if (ts && !isTimestampInDate(ts, bounds)) {
      continue;
    }

    const type = String(obj.type ?? '').toUpperCase();
    const filesTouched: string[] = [];
    const commands: string[] = [];
    let role: 'user' | 'assistant' | null = null;
    let text = '';

    if (type === 'USER_INPUT' || obj.role === 'user') {
      role = 'user';
      text = extractTextFromAny(obj.content ?? obj.user_input ?? obj.message);
      // Clean XML wrapper tags if present
      text = text
        .replace(/<\/?USER_REQUEST>/g, '')
        .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
        .trim();
    } else if (
      type === 'PLANNER_RESPONSE' ||
      type === 'ASSISTANT_MESSAGE' ||
      type === 'MODEL_RESPONSE' ||
      obj.role === 'assistant'
    ) {
      role = 'assistant';
      text = extractTextFromAny(obj.content ?? obj.response ?? obj.message);
    } else if (type === 'WRITE_FILE' || type === 'EDIT_FILE' || type === 'READ_FILE') {
      const p = (obj.path ?? (obj.args as Record<string, unknown> | undefined)?.Path) as
        | string
        | undefined;
      if (typeof p === 'string' && p) {
        if (!cwd && path.isAbsolute(p) && !p.includes('.gemini')) {
          cwd = path.dirname(p);
        }
        if (type === 'WRITE_FILE' || type === 'EDIT_FILE') {
          role = 'assistant';
          filesTouched.push(p);
        }
      }
    } else if (type === 'RUN_COMMAND') {
      role = 'assistant';
      const cmd = (obj.command ?? (obj.args as Record<string, unknown> | undefined)?.CommandLine) as
        | string
        | undefined;
      if (typeof cmd === 'string' && cmd) {
        commands.push(cmd.slice(0, 200));
      }
    }

    if (!role || (!text && filesTouched.length === 0 && commands.length === 0)) {
      continue;
    }

    if (ts) {
      if (!startedAt || ts < startedAt) startedAt = ts;
      if (!updatedAt || ts > updatedAt) updatedAt = ts;
    }

    turns.push({
      role,
      text,
      timestamp: ts,
      filesTouched: filesTouched.length > 0 ? filesTouched : undefined,
      commands: commands.length > 0 ? commands : undefined,
    });
  }

  if (turns.length === 0) {
    return null;
  }

  const fallbackIso = new Date(stat.mtimeMs).toISOString();
  const effectiveUpdatedAt = updatedAt || fallbackIso;
  return {
    id: `antigravity:${sessionId}`,
    source: 'antigravity',
    sourceLabel: 'Antigravity',
    project: projectNameFromCwd(cwd),
    cwd,
    startedAt: startedAt || fallbackIso,
    updatedAt: effectiveUpdatedAt,
    watermark: `${effectiveUpdatedAt}:${turns.length}`,
    turns,
  };
}

export const antigravityAdapter: LogAdapter = {
  id: 'antigravity',
  displayName: 'Antigravity',
  detect(homeDir = os.homedir()): boolean {
    return fs.existsSync(path.join(homeDir, '.gemini', 'antigravity-cli', 'brain'));
  },
  collect(options: CollectOptions): UnifiedSession[] {
    const homeDir = options.homeDir ?? os.homedir();
    const brainDir = path.join(homeDir, '.gemini', 'antigravity-cli', 'brain');
    if (!fs.existsSync(brainDir)) {
      return [];
    }
    const bounds = getLocalDateBounds(options.date);
    const files = findTranscriptFiles(brainDir);
    const sessions: UnifiedSession[] = [];
    for (const file of files) {
      try {
        const session = parseAntigravityTranscript(file, bounds);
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
