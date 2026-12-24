import { createHash } from 'node:crypto';
import type { MdbrainConfig } from '../core/config.js';
import { appendLogEvent, type LogEvent, type TokenUsage } from '../core/logger.js';
import { testCli, type CliProbe } from './cli-provider.js';
import { generateWithLlm, type LlmConfig } from './llm.js';

export const failureLabels = {
  auth: '凭据缺失或授权失败', quota: '限流或额度不足', network: '网络连接失败',
  timeout: '请求超时', unavailable: '服务或 CLI 不可用', response: '返回内容异常',
  unknown: '调用失败',
};

export function classifyFailure(error: unknown): keyof typeof failureLabels {
  const msg = error instanceof Error ? error.message : String(error);
  if (/\b(401|403)\b|missing API key|login not confirmed|unauthorized/i.test(msg)) return 'auth';
  if (/\b429\b|rate limit|insufficient_quota/i.test(msg)) return 'quota';
  if (/timeout|timed out|aborted/i.test(msg)) return 'timeout';
  if (/fetch failed|ECONN|ENOTFOUND|network/i.test(msg)) return 'network';
  if (/\b5\d\d\b|CLI unavailable/i.test(msg)) return 'unavailable';
  if (/response|invalid output|missing result|empty content|JSON/i.test(msg)) return 'response';
  return 'unknown';
}

// Compare endpoint and configuration without recording credentials or URLs.
export function modelIdentity(mode?: string, llm?: LlmConfig) {
  const provider = mode ?? llm?.provider;
  const model = mode ? 'default' : llm?.model;
  const profile = createHash('sha256').update(JSON.stringify([
    provider, model, !mode && llm?.baseUrl, !mode && llm?.apiKeyEnv,
  ])).digest('hex');
  return { provider, model, profile };
}

export function modelHealth(config: MdbrainConfig, events: LogEvent[], now: number,
  keyReady: boolean, cli?: CliProbe) {
  const mode = config.digest?.mode;
  const identity = modelIdentity(mode, config.llm);
  const last = events.find(e => {
    if (mode === 'agent') return e.type === 'digest' && e.trigger === 'mcp' && e.details?.mode === 'llm';
    if (mode === 'offline' || !identity.provider) return false;
    if (e.type !== 'model-test' && !(e.type === 'digest' &&
      ['llm', 'retry-pending'].includes(String(e.details?.mode)))) return false;
    return e.details?.profile ? e.details.profile === identity.profile :
      e.details?.provider === identity.provider && e.details?.model === identity.model && !config.llm?.baseUrl;
  });
  const failure = last?.details?.failure;
  const failed = last?.status === 'error' || last?.details?.mode === 'retry-pending';
  const recent = last && Date.parse(last.timestamp) <= now && now - Date.parse(last.timestamp) <= 86400000;
  const state = mode === 'agent' || mode === 'offline' ? mode :
    !identity.provider ? 'unconfigured' :
    cli && cli.status !== 'runnable' ? 'unavailable' :
    (cli?.provider === 'codex' && cli.login !== 'chatgpt') || (!cli && !keyReady) ? 'auth' :
    !recent ? 'unverified' : !failed ? 'verified' :
    typeof failure === 'string' && Object.hasOwn(failureLabels, failure) ? failure : 'unknown';
  return { state, lastCheck: last?.timestamp, source: last?.type, durationMs: last?.durationMs,
    lastResult: last ? (failed ? 'failed' : 'ok') : undefined, usage: last?.usage };
}

export async function testModel(root: string, config: MdbrainConfig,
  options?: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; record?: boolean }): Promise<LogEvent | undefined> {
  const mode = config.digest?.mode;
  if (mode === 'offline' || mode === 'agent' || (!mode && !config.llm)) return;
  const started = Date.now();
  let usage: TokenUsage | undefined;
  let failure: keyof typeof failureLabels | undefined;
  try {
    if (mode) {
      usage = await testCli(mode, options?.env);
    } else if (config.llm) {
      const response = await generateWithLlm(config.llm, {
        systemPrompt: 'Reply with exactly MDBRAIN_OK.', userPrompt: 'MDBRAIN_OK', maxTokens: 128,
      }, { env: options?.env, fetchImpl: (url, init) =>
        (options?.fetchImpl ?? fetch)(url, { ...init, signal: AbortSignal.timeout(30000) }) });
      usage = response.usage;
      if (response.text.trim() !== 'MDBRAIN_OK') failure = 'response';
    }
  } catch (err) {
    failure = classifyFailure(err);
  }
  const event: LogEvent = {
    timestamp: new Date().toISOString(), type: 'model-test', trigger: 'manual',
    status: failure ? 'error' : 'ok', durationMs: Date.now() - started, usage,
    details: { ...modelIdentity(mode, config.llm), failure },
  };
  if (options?.record !== false) appendLogEvent(root, event);
  return event;
}
