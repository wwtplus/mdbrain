import { formatTimeHm, type UnifiedSession } from '../adapters/types.js';
import { redactSensitiveText } from './redact.js';

export interface DehydrateOptions {
  maxBatchChars?: number;
  maxTurnChars?: number;
  maxCodeBlockChars?: number;
  maxCodeBlockLines?: number;
  maxTurnsPerSession?: number;
}

export interface DehydratedSession {
  id: string;
  sourceLabel: string;
  project: string;
  timeLabel: string;
  filesTouched: string[];
  commands: string[];
  transcript: string;
  rawChars: number;
  dehydratedChars: number;
  redactionCount: number;
}

export interface DehydrateBatchResult {
  sessions: DehydratedSession[];
  combinedText: string;
  rawChars: number;
  dehydratedChars: number;
  compressionRatio: number; // 0..1
  redactionCount: number;
}

const DATA_URI_RE = /data:[a-zA-Z0-9/+.-]+;base64,[A-Za-z0-9+/=]{64,}/g;
const LONG_BASE64_RE = /[A-Za-z0-9+/]{120,}={0,2}/g;
const FENCED_CODE_RE = /```([^\n]*)\n([\s\S]*?)```/g;

export function dehydrateTurnText(
  text: string,
  options?: Pick<DehydrateOptions, 'maxTurnChars' | 'maxCodeBlockChars' | 'maxCodeBlockLines'>,
): string {
  const maxTurnChars = options?.maxTurnChars ?? 500;
  const maxCodeBlockChars = options?.maxCodeBlockChars ?? 300;
  const maxCodeBlockLines = options?.maxCodeBlockLines ?? 10;

  let cleaned = text.replace(DATA_URI_RE, '[omitted data URI]');
  cleaned = cleaned.replace(LONG_BASE64_RE, '[omitted base64]');

  cleaned = cleaned.replace(FENCED_CODE_RE, (_full, lang: string, body: string) => {
    const lines = body.split('\n');
    if (lines.length <= maxCodeBlockLines && body.length <= maxCodeBlockChars) {
      return `\`\`\`${lang}\n${body.trim()}\n\`\`\``;
    }
    const preview = lines.slice(0, 3).join('\n').slice(0, 160).trim();
    return `[code block (${lang || 'text'}, ${lines.length} lines) omitted: ${preview} ...]`;
  });

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  if (cleaned.length > maxTurnChars) {
    const head = cleaned.slice(0, Math.floor(maxTurnChars * 0.7)).trimEnd();
    const tail = cleaned.slice(-Math.floor(maxTurnChars * 0.25)).trimStart();
    cleaned = `${head}\n...[truncated ${cleaned.length - maxTurnChars} chars]...\n${tail}`;
  }

  return cleaned;
}

export function dehydrateSession(
  session: UnifiedSession,
  options?: DehydrateOptions,
): DehydratedSession {
  const maxTurns = options?.maxTurnsPerSession ?? 24;
  const rawChars = session.turns.reduce((acc, t) => acc + t.text.length, 0);

  const filesSet = new Set<string>();
  const commandsSet = new Set<string>();
  const turnLines: string[] = [];

  // Keep earliest turns + latest turns if a session is very long
  let selectedTurns = session.turns;
  if (session.turns.length > maxTurns) {
    const headCount = Math.floor(maxTurns / 3);
    const tailCount = maxTurns - headCount;
    selectedTurns = [
      ...session.turns.slice(0, headCount),
      ...session.turns.slice(-tailCount),
    ];
  }

  for (const turn of session.turns) {
    for (const f of turn.filesTouched ?? []) filesSet.add(f);
    for (const c of turn.commands ?? []) commandsSet.add(c);
  }

  let redactionCount = 0;

  for (const turn of selectedTurns) {
    if (!turn.text.trim()) continue;
    const dehydrated = dehydrateTurnText(turn.text, options);
    const redacted = redactSensitiveText(dehydrated);
    redactionCount += redacted.redactionCount;
    const roleTag = turn.role === 'user' ? 'User' : 'Assistant';
    turnLines.push(`${roleTag}: ${redacted.text}`);
  }

  const redactField = (value: string) => {
    const result = redactSensitiveText(value);
    redactionCount += result.redactionCount;
    return result.text;
  };
  const project = redactField(session.project);
  const filesTouched = Array.from(filesSet).slice(0, 20).map(redactField);
  const commands = Array.from(commandsSet).slice(0, 10).map(redactField);

  const timeLabel = formatTimeHm(session.updatedAt || session.startedAt);
  const header = `### [${session.sourceLabel} | ${project} | ${timeLabel}]`;
  const metaLines: string[] = [header];
  if (filesTouched.length > 0) {
    metaLines.push(`Files: ${filesTouched.join(', ')}`);
  }
  if (commands.length > 0) {
    metaLines.push(`Commands: ${commands.join(' ; ')}`);
  }

  const transcript = [...metaLines, ...turnLines].join('\n');
  return {
    id: session.id,
    sourceLabel: session.sourceLabel,
    project,
    timeLabel,
    filesTouched,
    commands,
    transcript,
    rawChars,
    dehydratedChars: transcript.length,
    redactionCount,
  };
}

export function dehydrateSessions(
  sessions: UnifiedSession[],
  options?: DehydrateOptions,
): DehydrateBatchResult {
  const dehydrated: DehydratedSession[] = [];
  let used = 0;
  for (const session of sessions) {
    const item = dehydrateSession(session, options);
    // Never split a session across commits or drop a single oversized session.
    if (dehydrated.length && used + item.dehydratedChars > (options?.maxBatchChars ?? Infinity)) break;
    dehydrated.push(item);
    used += item.dehydratedChars + 2;
  }
  const combinedText = dehydrated.map((d) => d.transcript).join('\n\n');
  const rawChars = dehydrated.reduce((sum, d) => sum + d.rawChars, 0);
  const dehydratedChars = combinedText.length;
  const redactionCount = dehydrated.reduce((sum, d) => sum + d.redactionCount, 0);
  const compressionRatio =
    rawChars > 0 ? Math.max(0, Number((1 - dehydratedChars / rawChars).toFixed(3))) : 0;

  return {
    sessions: dehydrated,
    combinedText,
    rawChars,
    dehydratedChars,
    compressionRatio,
    redactionCount,
  };
}
