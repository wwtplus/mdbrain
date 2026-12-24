import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { collectAllSessions, getDefaultAdapters } from '../adapters/registry.js';
import type { LogAdapter, LogSourceId, UnifiedSession } from '../adapters/types.js';
import { getInternalDir, loadVaultConfig } from '../core/config.js';
import { openMemoryIndex } from '../core/index-db.js';
import { appendLogEvent, type EventTrigger, type TokenUsage } from '../core/logger.js';
import { updateCoreMemoryMap } from '../core/memory-map.js';
import { formatDateYmd, writeMemoryFile } from '../core/vault.js';
import { DIGEST_SYSTEM_PROMPT } from '../templates/digest-prompt.js';
import { dehydrateSessions, type DehydrateBatchResult, type DehydratedSession } from './dehydrate.js';
import { generateWithLlm, type LlmConfig } from './llm.js';
import { DIGEST_MARKER, runCli } from './cli-provider.js';
import { classifyFailure, modelIdentity } from './model-health.js';
import { redactSensitiveText } from './redact.js';

export interface DigestState {
  version: number;
  watermarks: Record<string, Record<string, string>>; // date -> { sessionId: watermark }
}

export interface RunDigestOptions {
  vaultPath: string;
  date?: string; // YYYY-MM-DD (defaults to today)
  homeDir?: string;
  dryRun?: boolean;
  force?: boolean;
  noLlm?: boolean;
  trigger?: EventTrigger;
  runId?: string;
  idleMinutes?: number;
  nowMs?: number;
  gitRepos?: string[];
  adapters?: LogAdapter[];
  llmOverride?: LlmConfig;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export interface RunDigestResult {
  date: string;
  dailyPath: string;
  dryRun: boolean;
  skipped: boolean;
  usedLlm: boolean;
  failure?: ReturnType<typeof classifyFailure>;
  llmProvider?: string;
  usage?: TokenUsage;
  durationMs: number;
  sourcesChecked: LogSourceId[];
  totalSessionsFound: number;
  newOrUpdatedSessions: number;
  skippedActiveSessions: number;
  rawChars: number;
  dehydratedChars: number;
  compressionRatio: number;
  redactionCount: number;
  warnings: string[];
  previewText: string;
  digestMarkdown: string;
}

const STATE_FILENAME = 'state.json';

export function getStatePath(vaultPath: string): string {
  return path.join(getInternalDir(vaultPath), STATE_FILENAME);
}

export function loadDigestState(vaultPath: string): DigestState {
  const statePath = getStatePath(vaultPath);
  if (!fs.existsSync(statePath)) {
    return { version: 1, watermarks: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<DigestState>;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      watermarks:
        parsed.watermarks && typeof parsed.watermarks === 'object' ? parsed.watermarks : {},
    };
  } catch {
    return { version: 1, watermarks: {} };
  }
}

export function saveDigestState(vaultPath: string, state: DigestState): string {
  const internalDir = getInternalDir(vaultPath);
  fs.mkdirSync(internalDir, { recursive: true });
  const statePath = getStatePath(vaultPath);
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return statePath;
}

function sessionSummary(s: DehydratedSession): string {
  const firstUserLine = s.transcript
    .split('\n')
    .find((l) => l.startsWith('User: '))
    ?.replace(/^User:\s*/, '')
    .slice(0, 120);
  const firstAssistantLine = s.transcript
    .split('\n')
    .find((l) => l.startsWith('Assistant: '))
    ?.replace(/^Assistant:\s*/, '')
    .slice(0, 120);

  return firstUserLine || firstAssistantLine || 'Session activity recorded';
}

function fingerprint(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

// Temporary entries are independently replaceable if some sessions are still active
// during a later scan. Keep manual edits by verifying the generated line first.
function buildRetryPreview(batch: DehydrateBatchResult): string {
  return batch.sessions
    .map((s) => {
      const tag = `[${s.sourceLabel} | ${s.project} | ${s.timeLabel}]`;
      const line = `- **待重试** ${sessionSummary(s)} ${tag}`.replace(/[\r\n\u2028\u2029]/g, ' ');
      return `${line} <!-- mdbrain:retry:${fingerprint(s.id)}:${fingerprint(line)} -->`;
    })
    .join('\n');
}

function replaceRetryPreview(raw: string, batch: DehydrateBatchResult, markdown: string): string | null {
  if (!raw.includes('<!-- mdbrain:retry:')) return null;
  const ids = new Set(batch.sessions.map((s) => fingerprint(s.id)));
  let replaced = false;
  const result = raw.replace(
    /^(.*) <!-- mdbrain:retry:([a-f0-9]{24}):([a-f0-9]{24}) -->(?:\r?\n|$)/gm,
    (original, line, id, checksum) => {
      if (!ids.has(id)) return original;
      const edited = fingerprint(line) !== checksum
        ? line.replace(/^- \*\*待重试\*\* /, '- ') + '\n'
        : '';
      if (replaced) return edited;
      replaced = true;
      return `${edited}${markdown.trimEnd()}\n`;
    },
  );
  return replaced ? result : null;
}

/**
 * Deterministic 0-token local fallback summary when no LLM is configured
 * or when the user explicitly passes `--no-llm`.
 */
export function buildLocalFallbackDigest(
  date: string,
  batch: DehydrateBatchResult,
): string {
  const completed: string[] = [];
  const filesSummary: string[] = [];

  for (const s of batch.sessions) {
    const tag = `[${s.sourceLabel} | ${s.project} | ${s.timeLabel}]`;
    const summary = sessionSummary(s);
    completed.push(`- ${summary} ${tag}`);
    if (s.filesTouched.length > 0) {
      filesSummary.push(`- 涉及文件（${s.project}）：\`${s.filesTouched.slice(0, 6).join('`, `')}\` ${tag}`);
    }
  }

  return [
    `## 完成事项`,
    ...(completed.length > 0 ? completed : ['- 无']),
    '',
    `## 关键决策`,
    ...(filesSummary.length > 0 ? filesSummary : ['- （本地离线模式生成，配置 LLM 后可自动提炼决策与踩坑）']),
    '',
    `## 踩坑与解法`,
    '- 无',
    '',
    `## 未完待办`,
    `- 如有需要，可在 \`daily/${date}.md\` 中手动补充待办。`,
  ].join('\n');
}

export function resolveDateRange(endDateYmd: string, lookbackDays = 1): string[] {
  const days = Math.max(1, Math.min(Math.floor(lookbackDays), 30));
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endDateYmd.trim());
  if (!match) {
    throw new Error(`Invalid date format "${endDateYmd}". Expected YYYY-MM-DD.`);
  }
  const base = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0, 0);
  const dates: string[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const d = new Date(base.getTime() - offset * 24 * 60 * 60 * 1000);
    dates.push(formatDateYmd(d));
  }
  return dates;
}

function scanDigest(options: RunDigestOptions, agentBatch = false) {
  const startedAt = Date.now();
  const nowMs = options.nowMs ?? startedAt;
  const vaultPath = path.resolve(options.vaultPath);
  const date = options.date ?? formatDateYmd(new Date(nowMs));
  if (resolveDateRange(date)[0] !== date) throw new Error('Invalid digest date');
  const dailyPath = `daily/${date}.md`;
  const force = options.force ?? false;
  const trigger: EventTrigger = options.trigger ?? 'manual';
  const idleMinutes = Math.max(0, options.idleMinutes ?? 0);
  const idleCutoffMs = idleMinutes > 0 ? nowMs - idleMinutes * 60 * 1000 : null;
  const config = loadVaultConfig(vaultPath);

  const mode = config.digest?.mode;
  if (agentBatch && mode !== 'agent') throw new Error('Agent mode is disabled.');
  if (mode === 'agent' && !options.noLlm && !options.dryRun && !agentBatch) {
    throw new Error('Agent mode: ask your MCP client to prepare and commit a digest, or use --no-llm.');
  }

  const gitRepos = Array.from(
    new Set([...(config.digest?.gitRepos ?? []), ...(options.gitRepos ?? [])]),
  );

  const collected = collectAllSessions({
    date,
    homeDir: options.homeDir,
    adapters: options.adapters ?? (config.agents.workbuddy === false
      ? getDefaultAdapters().filter((adapter) => adapter.id !== 'workbuddy')
      : undefined),
    gitRepos,
  });

  collected.sessions = collected.sessions.filter((s) =>
    !s.turns.some((turn) => turn.role === 'user' && turn.text.trimStart().startsWith(DIGEST_MARKER)),
  );
  const state = loadDigestState(vaultPath);
  const prevMarks = state.watermarks[date] ?? {};

  const changedSessions: UnifiedSession[] = force
    ? collected.sessions
    : collected.sessions.filter((s) => prevMarks[s.id] !== s.watermark);

  let skippedActiveSessions = 0;
  const pendingSessions: UnifiedSession[] = changedSessions.filter((s) => {
    if (idleCutoffMs === null || s.source === 'git') {
      return true;
    }
    const updatedMs = Date.parse(s.updatedAt);
    if (!Number.isNaN(updatedMs) && updatedMs > idleCutoffMs) {
      skippedActiveSessions += 1;
      return false;
    }
    return true;
  });

  const batch = dehydrateSessions(pendingSessions, agentBatch ? { maxBatchChars: 24000 } : undefined);
  const selected = pendingSessions.slice(0, batch.sessions.length);
  const hasMore = selected.length < pendingSessions.length;
  const marks = Object.fromEntries(selected.map((s) => [s.id, s.watermark]));
  const result: RunDigestResult = {
    date, dailyPath, dryRun: Boolean(options.dryRun), skipped: !pendingSessions.length,
    usedLlm: false, durationMs: Date.now() - startedAt,
    sourcesChecked: collected.sourcesChecked, totalSessionsFound: collected.sessions.length,
    newOrUpdatedSessions: selected.length, skippedActiveSessions,
    rawChars: batch.rawChars, dehydratedChars: batch.dehydratedChars,
    compressionRatio: batch.compressionRatio, redactionCount: batch.redactionCount,
    warnings: collected.warnings, previewText: batch.combinedText, digestMarkdown: '',
  };
  return { vaultPath, startedAt, trigger, runId: options.runId, force, prevMarks, batch, marks, result, hasMore, mode };
}

type DigestScan = ReturnType<typeof scanDigest>;

export function prepareAgentDigest(vaultPath: string, date?: string, homeDir?: string) {
  const scan = scanDigest({ vaultPath, date, homeDir, trigger: 'mcp' }, true);
  const { result } = scan;
  if (result.skipped) return null;
  return {
    date: result.date,
    instructions: DIGEST_SYSTEM_PROMPT,
    records: result.previewText,
    hasMore: scan.hasMore,
    commit(markdown: string) {
      if (loadVaultConfig(vaultPath).digest?.mode !== 'agent') throw new Error('Agent mode is disabled.');
      result.digestMarkdown = cleanSummary(markdown);
      result.usedLlm = true;
      result.llmProvider = 'agent/current';
      return persistDigest(scan, false).dailyPath;
    },
  };
}

function cleanSummary(markdown: string): string {
  const text = markdown.trim();
  if (!text || text.startsWith('---') || text.includes('<!-- mdbrain:') || text.includes(DIGEST_MARKER)) {
    throw new Error('Expected a Markdown summary without frontmatter or control markers.');
  }
  return redactSensitiveText(text).text;
}

export async function runDigest(options: RunDigestOptions): Promise<RunDigestResult> {
  const scan = scanDigest(options);
  const { result, vaultPath, trigger, batch } = scan;
  if (result.dryRun) return result;
  if (result.skipped) {
    appendLogEvent(vaultPath, {
      type: 'digest', trigger, status: result.warnings.length ? 'warn' : 'skipped',
      durationMs: result.durationMs, warnings: result.warnings,
      details: {
        date: result.date, runId: scan.runId, sources: result.sourcesChecked, sessionsFound: result.totalSessionsFound,
        sessionsProcessed: 0, skippedActiveSessions: result.skippedActiveSessions,
      },
    });
    return result;
  }

  const config = loadVaultConfig(vaultPath);
  if (config.digest?.mode !== scan.mode) throw new Error('Digest mode changed. Run again.');
  const mode = options.llmOverride ? undefined : scan.mode;
  const llm = options.llmOverride ?? config.llm;
  const cli = mode === 'codex' || mode === 'agy' ? mode : undefined;
  const useModel = !options.noLlm && Boolean(cli || (!mode && llm));
  if (useModel) {
    const userPrompt = `日期：${result.date}\n\n以下是当天脱水并脱敏后的跨工具会话记录，请生成今日结构化摘要：\n\n${batch.combinedText}`;
    try {
      if (cli) {
        const response = await runCli(cli, DIGEST_SYSTEM_PROMPT + '\n\n' + userPrompt, options.env);
        result.digestMarkdown = cleanSummary(response.text);
        result.llmProvider = cli + '/default';
        result.usage = response.usage;
      } else if (llm) {
        const response = await generateWithLlm(llm, {
          systemPrompt: DIGEST_SYSTEM_PROMPT, userPrompt,
        }, { fetchImpl: options.fetchImpl, env: options.env });
        if (!response.text.trim()) throw new Error('Empty LLM response');
        result.digestMarkdown = cleanSummary(response.text);
        result.llmProvider = response.provider + '/' + response.model;
        result.usage = response.usage;
      }
      result.usedLlm = true;
    } catch (err) {
      result.failure = classifyFailure(err);
      const reason = err instanceof Error && err.message === 'Empty LLM response' ? err.message : result.failure;
      result.warnings.push(
        `LLM digest failed (${reason}). Saving a local preview. Will retry on the next scan of this date.`,
      );
    }
  }

  const retryPending = Boolean(useModel && !result.usedLlm);
  if (!result.usedLlm) {
    result.digestMarkdown = retryPending ? buildRetryPreview(batch) : buildLocalFallbackDigest(result.date, batch);
  }
  return persistDigest(scan, retryPending, useModel ? modelIdentity(mode, llm) : undefined);
}

function persistDigest(scan: DigestScan, retryPending: boolean, identity?: ReturnType<typeof modelIdentity>): RunDigestResult {
  const { startedAt, vaultPath, trigger, result, prevMarks, marks, force, batch } = scan;
  const { date, dailyPath, digestMarkdown, warnings, usedLlm, usage, llmProvider } = result;
  const state = loadDigestState(vaultPath);
  if (JSON.stringify(state.watermarks[date] ?? {}) !== JSON.stringify(prevMarks)) {
    throw new Error('Digest progress changed. Prepare the batch again.');
  }
  const absDailyPath = path.join(vaultPath, dailyPath);
  const existing = !force && fs.existsSync(absDailyPath) ? fs.readFileSync(absDailyPath, 'utf8') : null;
  const replacement = existing && replaceRetryPreview(existing, batch, digestMarkdown);
  const writeMode = replacement ? 'replace-preview' : existing === null ? 'overwrite' : 'append';
  if (replacement) {
    if (replacement !== existing) fs.writeFileSync(absDailyPath, replacement, 'utf8');
  } else {
    const incremental = writeMode === 'append' && !retryPending;
    const content = incremental
      ? `---\n\n### 增量更新 (${new Date().toTimeString().slice(0, 5)})\n\n${digestMarkdown}`
      : digestMarkdown;
    writeMemoryFile(vaultPath, dailyPath, content, {
      mode: existing === null ? 'overwrite' : 'append',
      title: `${date} Daily Digest`,
      type: 'daily',
      tags: ['daily', 'digest'],
    });
  }

  // Unconfigured and explicit offline runs are final. Transient failures are not.
  if (!retryPending || force) {
    const nextDateMarks = force ? {} : { ...prevMarks };
    if (!retryPending) {
      Object.assign(nextDateMarks, marks);
    }
    state.watermarks[date] = nextDateMarks;
    saveDigestState(vaultPath, state);
  }

  // Refresh Hot Memory Map in CORE.md and incrementally sync SQLite FTS5 index
  updateCoreMemoryMap(vaultPath);
  const db = openMemoryIndex(vaultPath);
  try {
    db.syncIndex();
  } finally {
    db.close();
  }

  const durationMs = Date.now() - startedAt;
  appendLogEvent(vaultPath, {
    type: 'digest',
    status: warnings.length > 0 ? 'warn' : 'ok',
    trigger,
    durationMs,
    details: {
      date, runId: scan.runId, ...identity, failure: result.failure,
      sources: result.sourcesChecked,
      sessionsFound: result.totalSessionsFound,
      sessionsProcessed: result.newOrUpdatedSessions,
      rawChars: batch.rawChars,
      dehydratedChars: batch.dehydratedChars,
      compressionRatio: batch.compressionRatio,
      redactionCount: batch.redactionCount,
      mode: usedLlm ? 'llm' : retryPending ? 'retry-pending' : 'offline-fallback',
      ...(llmProvider ? {
        provider: llmProvider.split('/')[0], model: llmProvider.slice(llmProvider.indexOf('/') + 1),
      } : {}),
      writeMode,
      outputPath: dailyPath,
    },
    usage,
    warnings,
  });

  return { ...result, durationMs };
}
