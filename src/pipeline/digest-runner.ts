import fs from 'node:fs';
import path from 'node:path';
import { collectAllSessions } from '../adapters/registry.js';
import type { LogAdapter, LogSourceId, UnifiedSession } from '../adapters/types.js';
import { getInternalDir, loadVaultConfig } from '../core/config.js';
import { openMemoryIndex } from '../core/index-db.js';
import { appendLogEvent, type EventTrigger, type TokenUsage } from '../core/logger.js';
import { updateCoreMemoryMap } from '../core/memory-map.js';
import { formatDateYmd, writeMemoryFile } from '../core/vault.js';
import { DIGEST_SYSTEM_PROMPT } from '../templates/digest-prompt.js';
import { dehydrateSessions, type DehydrateBatchResult } from './dehydrate.js';
import { generateWithLlm, type LlmConfig } from './llm.js';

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

    const summary = firstUserLine || firstAssistantLine || 'Session activity recorded';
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

export async function runDigest(options: RunDigestOptions): Promise<RunDigestResult> {
  const startedAt = Date.now();
  const nowMs = options.nowMs ?? startedAt;
  const vaultPath = path.resolve(options.vaultPath);
  const date = options.date ?? formatDateYmd(new Date(nowMs));
  const dailyPath = `daily/${date}.md`;
  const dryRun = options.dryRun ?? false;
  const force = options.force ?? false;
  const trigger: EventTrigger = options.trigger ?? 'manual';
  const idleMinutes = Math.max(0, options.idleMinutes ?? 0);
  const idleCutoffMs = idleMinutes > 0 ? nowMs - idleMinutes * 60 * 1000 : null;
  const config = loadVaultConfig(vaultPath);

  const gitRepos = Array.from(
    new Set([...(config.digest?.gitRepos ?? []), ...(options.gitRepos ?? [])]),
  );

  const collected = collectAllSessions({
    date,
    homeDir: options.homeDir,
    adapters: options.adapters,
    gitRepos,
  });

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

  if (pendingSessions.length === 0) {
    const durationMs = Date.now() - startedAt;
    if (!dryRun) {
      appendLogEvent(vaultPath, {
        type: 'digest',
        status: collected.warnings.length > 0 ? 'warn' : 'skipped',
        trigger,
        durationMs,
        details: {
          date,
          sources: collected.sourcesChecked,
          sessionsFound: collected.sessions.length,
          sessionsProcessed: 0,
          ...(skippedActiveSessions > 0 ? { skippedActiveSessions } : {}),
        },
        warnings: collected.warnings,
      });
    }
    return {
      date,
      dailyPath,
      dryRun,
      skipped: true,
      usedLlm: false,
      durationMs,
      sourcesChecked: collected.sourcesChecked,
      totalSessionsFound: collected.sessions.length,
      newOrUpdatedSessions: 0,
      skippedActiveSessions,
      rawChars: 0,
      dehydratedChars: 0,
      compressionRatio: 0,
      redactionCount: 0,
      warnings: collected.warnings,
      previewText: '',
      digestMarkdown: '',
    };
  }

  const batch = dehydrateSessions(pendingSessions);
  const warnings = [...collected.warnings];

  if (dryRun) {
    return {
      date,
      dailyPath,
      dryRun: true,
      skipped: false,
      usedLlm: false,
      durationMs: Date.now() - startedAt,
      sourcesChecked: collected.sourcesChecked,
      totalSessionsFound: collected.sessions.length,
      newOrUpdatedSessions: pendingSessions.length,
      skippedActiveSessions,
      rawChars: batch.rawChars,
      dehydratedChars: batch.dehydratedChars,
      compressionRatio: batch.compressionRatio,
      redactionCount: batch.redactionCount,
      warnings,
      previewText: batch.combinedText,
      digestMarkdown: '',
    };
  }

  const llmConfig = options.llmOverride ?? config.llm;
  let digestMarkdown = '';
  let usedLlm = false;
  let llmProvider: string | undefined;
  let llmProviderName: string | undefined;
  let llmModelName: string | undefined;
  let usage: TokenUsage | undefined;

  if (!options.noLlm && llmConfig) {
    try {
      const userPrompt = `日期：${date}\n\n以下是当天脱水并脱敏后的跨工具会话记录，请生成今日结构化摘要：\n\n${batch.combinedText}`;
      const llmRes = await generateWithLlm(
        llmConfig,
        {
          systemPrompt: DIGEST_SYSTEM_PROMPT,
          userPrompt,
        },
        { fetchImpl: options.fetchImpl, env: options.env },
      );
      if (llmRes.text) {
        digestMarkdown = llmRes.text;
        usedLlm = true;
        llmProvider = `${llmRes.provider}/${llmRes.model}`;
        llmProviderName = llmRes.provider;
        llmModelName = llmRes.model;
        usage = llmRes.usage;
      }
    } catch (err) {
      warnings.push(
        `LLM digest failed (${err instanceof Error ? err.message : String(err)}); falling back to local offline summary.`,
      );
    }
  }

  if (!digestMarkdown) {
    digestMarkdown = buildLocalFallbackDigest(date, batch);
  }

  const absDailyPath = path.join(vaultPath, dailyPath);
  const alreadyExists = fs.existsSync(absDailyPath);
  const writeMode: 'overwrite' | 'append' = alreadyExists && !force ? 'append' : 'overwrite';
  const finalContent =
    writeMode === 'append'
      ? `---\n\n### 增量更新 (${new Date().toTimeString().slice(0, 5)})\n\n${digestMarkdown}`
      : digestMarkdown;

  writeMemoryFile(vaultPath, dailyPath, finalContent, {
    mode: writeMode,
    title: `${date} Daily Digest`,
    type: 'daily',
    tags: ['daily', 'digest'],
  });

  // Update watermarks for all processed sessions
  const nextDateMarks: Record<string, string> = force ? {} : { ...prevMarks };
  for (const s of pendingSessions) {
    nextDateMarks[s.id] = s.watermark;
  }
  state.watermarks[date] = nextDateMarks;
  saveDigestState(vaultPath, state);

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
      date,
      sources: collected.sourcesChecked,
      sessionsFound: collected.sessions.length,
      sessionsProcessed: pendingSessions.length,
      rawChars: batch.rawChars,
      dehydratedChars: batch.dehydratedChars,
      compressionRatio: batch.compressionRatio,
      redactionCount: batch.redactionCount,
      mode: usedLlm ? 'llm' : 'offline-fallback',
      ...(llmProviderName ? { provider: llmProviderName } : {}),
      ...(llmModelName ? { model: llmModelName } : {}),
      writeMode,
      outputPath: dailyPath,
    },
    usage,
    warnings,
  });

  return {
    date,
    dailyPath,
    dryRun: false,
    skipped: false,
    usedLlm,
    llmProvider,
    usage,
    durationMs,
    sourcesChecked: collected.sourcesChecked,
    totalSessionsFound: collected.sessions.length,
    newOrUpdatedSessions: pendingSessions.length,
    skippedActiveSessions,
    rawChars: batch.rawChars,
    dehydratedChars: batch.dehydratedChars,
    compressionRatio: batch.compressionRatio,
    redactionCount: batch.redactionCount,
    warnings,
    previewText: batch.combinedText,
    digestMarkdown,
  };
}
