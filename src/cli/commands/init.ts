import fs from 'node:fs';
import { stdin as input, stdout as output } from 'node:process';
import readline from 'node:readline/promises';
import type { Command } from 'commander';
import {
  loadVaultConfig,
  resolveVaultPath,
  saveVaultConfig,
} from '../../core/config.js';
import { openMemoryIndex } from '../../core/index-db.js';
import { initVault } from '../../core/vault.js';
import type { LlmConfig, LlmProviderType } from '../../pipeline/llm.js';

interface ProviderPreset {
  provider: LlmProviderType;
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultApiKeyEnv?: string;
}

const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  '1': {
    provider: 'openai',
    label: 'OpenAI / Compatible (DeepSeek, OpenRouter, etc.)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-5-mini',
    defaultApiKeyEnv: 'OPENAI_API_KEY',
  },
  '2': {
    provider: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-haiku-latest',
    defaultApiKeyEnv: 'ANTHROPIC_API_KEY',
  },
  '3': {
    provider: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    defaultApiKeyEnv: 'GEMINI_API_KEY',
  },
  '4': {
    provider: 'ollama',
    label: 'Local Ollama (100% offline, no API key)',
    defaultBaseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'qwen3:8b',
  },
};

export async function promptLlmConfig(
  ask: (question: string) => Promise<string>,
  log: (line: string) => void = console.log,
): Promise<LlmConfig | null> {
  const answer = (await ask('\nConfigure an LLM for daily digests now? [y/N]: ')).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    return null;
  }

  log('\nSelect LLM provider:');
  for (const [key, preset] of Object.entries(PROVIDER_PRESETS)) {
    log(`  ${key}) ${preset.label}`);
  }

  const choiceRaw = (await ask('Provider [1-4, default 1]: ')).trim() || '1';
  const preset =
    PROVIDER_PRESETS[choiceRaw] ??
    Object.values(PROVIDER_PRESETS).find((p) => p.provider === choiceRaw.toLowerCase()) ??
    PROVIDER_PRESETS['1'];

  const baseUrl =
    (await ask(`Base URL [${preset.defaultBaseUrl}]: `)).trim() || preset.defaultBaseUrl;
  const model = (await ask(`Model [${preset.defaultModel}]: `)).trim() || preset.defaultModel;

  if (preset.provider === 'ollama') {
    return {
      provider: 'ollama',
      model,
      baseUrl,
    };
  }

  const apiKeyEnv =
    (await ask(`API key env var [${preset.defaultApiKeyEnv}]: `)).trim() ||
    preset.defaultApiKeyEnv!;
  const apiKey = (
    await ask('Paste API key to save locally in gitignored config.json (leave blank to use env var): ')
  ).trim();

  return {
    provider: preset.provider,
    model,
    baseUrl,
    apiKeyEnv,
    ...(apiKey ? { apiKey } : {}),
  };
}

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('Initialize the local mdbrain Markdown vault, CORE.md, Git repo, and FTS5 index')
    .option('-p, --path <dir>', 'Vault directory path (default: ~/mdbrain)')
    .option('-y, --yes', 'Non-interactive mode (skip LLM setup wizard)')
    .option('--no-git', 'Skip running git init inside the vault')
    .option('--no-rc', 'Skip updating ~/.mdbrainrc with the vault path')
    .action(async (opts: { path?: string; yes?: boolean; git?: boolean; rc?: boolean }) => {
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      const result = initVault(vaultPath, {
        initGit: opts.git !== false,
        updateGlobalRc: opts.rc !== false,
      });

      const db = openMemoryIndex(result.vaultPath);
      const stats = db.syncIndex();
      db.close();

      console.log(`Initialized mdbrain vault at: ${result.vaultPath}`);
      if (result.createdDirs.length > 0) {
        console.log(`  Created directories: ${result.createdDirs.join(', ')}`);
      }
      console.log(`  CORE.md: ${result.coreCreated ? 'created' : 'already exists (kept)'}`);
      console.log(`  .gitignore: ${result.gitignoreCreated ? 'created' : 'already exists (kept)'}`);
      console.log(`  Config: ${result.configPath}`);
      if (result.globalRcPath) {
        console.log(`  Global pointer: ${result.globalRcPath}`);
      }
      if (result.gitInitialized) {
        console.log('  Git repository: initialized');
      }
      console.log(`  FTS5 index: ${stats.total} document(s) indexed`);

      if (!opts.yes && input.isTTY && output.isTTY) {
        const rl = readline.createInterface({ input, output });
        try {
          const llm = await promptLlmConfig((q) => rl.question(q));
          if (llm) {
            const cfg = loadVaultConfig(result.vaultPath);
            cfg.llm = llm;
            const cfgPath = saveVaultConfig(result.vaultPath, cfg);
            try {
              fs.chmodSync(cfgPath, 0o600);
            } catch {
              // ignore chmod errors on platforms that do not support POSIX modes
            }
            console.log(`  LLM configured: ${llm.provider}/${llm.model} (${cfgPath})`);
          }
        } finally {
          rl.close();
        }
      }

      console.log('\nNext step: run `mdbrain sync --dry-run` to preview agent integration.');
    });
}
