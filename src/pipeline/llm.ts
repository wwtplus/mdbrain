import type { TokenUsage } from '../core/logger.js';

export type LlmProviderType = 'openai' | 'anthropic' | 'gemini' | 'ollama';

export interface LlmConfig {
  provider: LlmProviderType;
  model: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  apiKey?: string;
}

export interface LlmGenerateRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
}

export interface LlmGenerateResponse {
  text: string;
  provider: LlmProviderType;
  model: string;
  durationMs: number;
  usage?: TokenUsage;
}

const DEFAULT_API_KEY_ENV: Record<LlmProviderType, string | undefined> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  ollama: undefined,
};

const DEFAULT_BASE_URL: Record<LlmProviderType, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://127.0.0.1:11434',
};

export function stripThinkingTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>\s*/gi, '').trim();
}

export function resolveApiKey(
  config: LlmConfig,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (config.provider === 'ollama') {
    return undefined;
  }
  const envName = config.apiKeyEnv || DEFAULT_API_KEY_ENV[config.provider];
  if (envName && env[envName]?.trim()) {
    return env[envName]!.trim();
  }
  if (env.MDBRAIN_API_KEY?.trim()) {
    return env.MDBRAIN_API_KEY.trim();
  }
  if (
    config.apiKey &&
    config.apiKey.trim().length > 0 &&
    !/^YOUR_|^<.*>$/i.test(config.apiKey.trim())
  ) {
    return config.apiKey.trim();
  }
  return undefined;
}

export async function generateWithLlm(
  config: LlmConfig,
  request: LlmGenerateRequest,
  options?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv },
): Promise<LlmGenerateResponse> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const baseUrl = (config.baseUrl || DEFAULT_BASE_URL[config.provider]).replace(/\/+$/, '');
  const apiKey = resolveApiKey(config, options?.env);
  const temperature = request.temperature ?? 0.2;
  const maxTokens = request.maxTokens ?? 8192;

  if (config.provider !== 'ollama' && !apiKey) {
    const envHint = config.apiKeyEnv || DEFAULT_API_KEY_ENV[config.provider] || 'MDBRAIN_API_KEY';
    throw new Error(
      `Missing API key for provider "${config.provider}". Set ${envHint} (or MDBRAIN_API_KEY), or use Ollama / --no-llm.`,
    );
  }

  const startedAt = Date.now();

  if (config.provider === 'openai') {
    const res = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: request.systemPrompt },
          { role: 'user', content: request.userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI API error (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const choice = data.choices?.[0];
    const text = stripThinkingTags(choice?.message?.content?.trim() ?? '');
    if (!text) {
      throw new Error(
        `OpenAI-compatible API returned empty content (finish_reason=${choice?.finish_reason ?? 'unknown'}). Try increasing maxTokens.`,
      );
    }
    const usage: TokenUsage | undefined = data.usage
      ? {
          inputTokens: data.usage.prompt_tokens ?? 0,
          outputTokens: data.usage.completion_tokens ?? 0,
          ...(data.usage.completion_tokens_details?.reasoning_tokens !== undefined
            ? { reasoningTokens: data.usage.completion_tokens_details.reasoning_tokens }
            : {}),
          ...(data.usage.prompt_tokens_details?.cached_tokens !== undefined
            ? { cachedTokens: data.usage.prompt_tokens_details.cached_tokens }
            : {}),
          totalTokens:
            data.usage.total_tokens ??
            (data.usage.prompt_tokens ?? 0) + (data.usage.completion_tokens ?? 0),
        }
      : undefined;
    return {
      text,
      provider: 'openai',
      model: config.model,
      durationMs: Date.now() - startedAt,
      usage,
    };
  }

  if (config.provider === 'anthropic') {
    const res = await fetchFn(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey!,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: maxTokens,
        temperature,
        system: request.systemPrompt,
        messages: [{ role: 'user', content: request.userPrompt }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic API error (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
      };
    };
    const text = stripThinkingTags(
      data.content
        ?.filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n')
        .trim() ?? '',
    );
    const usage: TokenUsage | undefined = data.usage
      ? {
          inputTokens: data.usage.input_tokens ?? 0,
          outputTokens: data.usage.output_tokens ?? 0,
          ...(data.usage.cache_read_input_tokens !== undefined
            ? { cachedTokens: data.usage.cache_read_input_tokens }
            : {}),
          totalTokens: (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0),
        }
      : undefined;
    return {
      text,
      provider: 'anthropic',
      model: config.model,
      durationMs: Date.now() - startedAt,
      usage,
    };
  }

  if (config.provider === 'gemini') {
    const url = `${baseUrl}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(apiKey!)}`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: request.userPrompt }] }],
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
        },
      }),
    });
    if (!res.ok) {
      throw new Error(`Gemini API error (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        cachedContentTokenCount?: number;
        totalTokenCount?: number;
      };
    };
    const text =
      data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('\n')
        .trim() ?? '';
    const usage: TokenUsage | undefined = data.usageMetadata
      ? {
          inputTokens: data.usageMetadata.promptTokenCount ?? 0,
          outputTokens: data.usageMetadata.candidatesTokenCount ?? 0,
          ...(data.usageMetadata.thoughtsTokenCount !== undefined
            ? { reasoningTokens: data.usageMetadata.thoughtsTokenCount }
            : {}),
          ...(data.usageMetadata.cachedContentTokenCount !== undefined
            ? { cachedTokens: data.usageMetadata.cachedContentTokenCount }
            : {}),
          totalTokens:
            data.usageMetadata.totalTokenCount ??
            (data.usageMetadata.promptTokenCount ?? 0) +
              (data.usageMetadata.candidatesTokenCount ?? 0),
        }
      : undefined;
    return {
      text,
      provider: 'gemini',
      model: config.model,
      durationMs: Date.now() - startedAt,
      usage,
    };
  }

  // Ollama (local, zero external network)
  const res = await fetchFn(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      stream: false,
      options: { temperature },
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userPrompt },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Ollama API error (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as {
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  const text = stripThinkingTags(data.message?.content?.trim() ?? '');
  const usage: TokenUsage | undefined =
    data.prompt_eval_count !== undefined || data.eval_count !== undefined
      ? {
          inputTokens: data.prompt_eval_count ?? 0,
          outputTokens: data.eval_count ?? 0,
          totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
        }
      : undefined;
  return {
    text,
    provider: 'ollama',
    model: config.model,
    durationMs: Date.now() - startedAt,
    usage,
  };
}
