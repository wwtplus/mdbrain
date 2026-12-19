import { describe, expect, it } from 'vitest';
import { promptLlmConfig } from '../src/cli/commands/init.js';

function makeMockAsk(answers: string[]): (q: string) => Promise<string> {
  let idx = 0;
  return async () => {
    const val = answers[idx] ?? '';
    idx += 1;
    return val;
  };
}

describe('mdbrain init interactive LLM wizard', () => {
  it('returns null when user declines LLM setup', async () => {
    const res = await promptLlmConfig(makeMockAsk(['n']), () => {});
    expect(res).toBeNull();
  });

  it('configures OpenAI-compatible provider with custom endpoint and optional local apiKey', async () => {
    const res = await promptLlmConfig(
      makeMockAsk([
        'y',
        '1',
        'https://api.deepseek.com/v1',
        'deepseek-chat',
        'DEEPSEEK_API_KEY',
        'sk-local-test-key',
      ]),
      () => {},
    );
    expect(res).toEqual({
      provider: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      apiKey: 'sk-local-test-key',
    });
  });

  it('configures offline Ollama without asking for API keys', async () => {
    const res = await promptLlmConfig(
      makeMockAsk(['yes', '4', '', 'qwen3:8b']),
      () => {},
    );
    expect(res).toEqual({
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3:8b',
    });
  });
});
