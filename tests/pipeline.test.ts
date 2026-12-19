import { describe, expect, it } from 'vitest';
import type { UnifiedSession } from '../src/adapters/types.js';
import { dehydrateSessions } from '../src/pipeline/dehydrate.js';
import { generateWithLlm } from '../src/pipeline/llm.js';
import { redactSensitiveText } from '../src/pipeline/redact.js';

describe('redactor, dehydrator, and LLM provider', () => {
  it('redacts common API keys, tokens, PEM keys, and URL credentials', () => {
    const sample = [
      'OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      'AUTH=Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def',
      'GH=ghp_1234567890abcdefghijklmnopqrstuv',
      'AWS=AKIAIOSFODNN7EXAMPLE',
      'URL=https://alice:supersecretpass@example.com/repo.git',
      'password=mySecretPassword99',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----',
    ].join('\n');

    const res = redactSensitiveText(sample);
    expect(res.redactionCount).toBeGreaterThanOrEqual(7);
    expect(res.text).not.toContain('sk-proj-');
    expect(res.text).not.toContain('eyJhbGci');
    expect(res.text).not.toContain('ghp_123456');
    expect(res.text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(res.text).not.toContain('supersecretpass');
    expect(res.text).not.toContain('mySecretPassword99');
    expect(res.text).not.toContain('MIIEpAIBAAKCAQEA');
    expect(res.text).toContain('[REDACTED');
  });

  it('dehydrates noisy logs by >=80% while preserving decisions and redacting secrets', () => {
    const bigCode = Array.from({ length: 120 }, (_, i) => `const line_${i} = "some verbose boilerplate code";`).join('\n');
    const bigBase64 = 'A'.repeat(600);
    const session: UnifiedSession = {
      id: 'claude-code:noisy-1',
      source: 'claude-code',
      sourceLabel: 'Claude Code',
      project: 'mdbrain',
      startedAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T10:30:00.000Z',
      watermark: '1:1:2',
      turns: [
        {
          role: 'user',
          text: `请帮我检查这段输出：\n\`\`\`ts\n${bigCode}\n\`\`\`\ndata:image/png;base64,${bigBase64}\nkey=sk-ant-1234567890abcdefghij`,
        },
        {
          role: 'assistant',
          text: '已定位问题并修复了索引更新逻辑。',
          filesTouched: ['src/core/index-db.ts'],
          commands: ['pnpm test'],
        },
      ],
    };

    const batch = dehydrateSessions([session]);
    expect(batch.compressionRatio).toBeGreaterThanOrEqual(0.8);
    expect(batch.redactionCount).toBeGreaterThanOrEqual(1);
    expect(batch.combinedText).toContain('[Claude Code | mdbrain |');
    expect(batch.combinedText).toContain('src/core/index-db.ts');
    expect(batch.combinedText).toContain('已定位问题并修复了索引更新逻辑');
    expect(batch.combinedText).not.toContain('sk-ant-123456');
  });

  it('supports openai, anthropic, gemini, and ollama via native fetch', async () => {
    const makeMockFetch = (body: unknown): typeof fetch => {
      return (async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as unknown as typeof fetch;
    };

    const openai = await generateWithLlm(
      { provider: 'openai', model: 'gpt-4o-mini' },
      { systemPrompt: 'sys', userPrompt: 'hi' },
      {
        env: { OPENAI_API_KEY: 'test-key' },
        fetchImpl: makeMockFetch({ choices: [{ message: { content: 'openai-ok' } }] }),
      },
    );
    expect(openai.text).toBe('openai-ok');

    const anthropic = await generateWithLlm(
      { provider: 'anthropic', model: 'claude-3-5-haiku-latest' },
      { systemPrompt: 'sys', userPrompt: 'hi' },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        fetchImpl: makeMockFetch({ content: [{ type: 'text', text: 'anthropic-ok' }] }),
      },
    );
    expect(anthropic.text).toBe('anthropic-ok');

    const gemini = await generateWithLlm(
      { provider: 'gemini', model: 'gemini-2.5-flash' },
      { systemPrompt: 'sys', userPrompt: 'hi' },
      {
        env: { GEMINI_API_KEY: 'test-key' },
        fetchImpl: makeMockFetch({
          candidates: [{ content: { parts: [{ text: 'gemini-ok' }] } }],
        }),
      },
    );
    expect(gemini.text).toBe('gemini-ok');

    const ollama = await generateWithLlm(
      { provider: 'ollama', model: 'qwen2.5:7b' },
      { systemPrompt: 'sys', userPrompt: 'hi' },
      {
        env: {},
        fetchImpl: makeMockFetch({ message: { content: 'ollama-ok' } }),
      },
    );
    expect(ollama.text).toBe('ollama-ok');
  });
});
