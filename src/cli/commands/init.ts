import { stdin as input, stdout as output } from 'node:process';
import readline from 'node:readline/promises';
import type { Command } from 'commander';
import {
  isVaultConfigTracked,
  loadVaultConfig,
  resolveVaultPath,
  saveVaultConfig,
} from '../../core/config.js';
import { openMemoryIndex } from '../../core/index-db.js';
import { initVault } from '../../core/vault.js';
import { Updates } from '../../core/update.js';
import type { LlmConfig, LlmProviderType } from '../../pipeline/llm.js';
import { appendLogEvent, type LogEvent } from '../../core/logger.js';
import { modelIdentity } from '../../pipeline/model-health.js';
import { probeCli, testCli } from '../../pipeline/cli-provider.js';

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
  configure = false,
): Promise<LlmConfig | null> {
  const answer = configure ? 'y' : (await ask('\nConfigure an LLM for daily digests now? [y/N]: ')).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    return null;
  }

  log('\nSelect LLM provider:');
  for (const [key, preset] of Object.entries(PROVIDER_PRESETS)) {
    log(`  ${key}) ${preset.label}`);
  }

  const choiceRaw = (await ask('Provider [1-4, default 1]: ')).trim() || '1';
  const preset = Object.values(PROVIDER_PRESETS).find((p, index) =>
    String(index + 1) === choiceRaw || p.provider === choiceRaw.toLowerCase(),
  );
  if (!preset) throw new Error('Invalid provider. Configuration unchanged.');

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

export async function configureDigest(
  vaultPath: string,
  ask: (question: string) => Promise<string>,
  log: (line: string) => void = console.log,
  env = process.env,
): Promise<void> {
  const cfg = loadVaultConfig(vaultPath);
  const original = JSON.stringify(cfg);
  const codex = probeCli('codex', env);
  const agy = probeCli('agy', env);
  log(`\nDaily digests / 选择摘要方式（当前 ${cfg.digest?.mode ?? cfg.llm?.provider ?? 'offline'}）`);
  log(`  1. Codex CLI (ChatGPT) — ${codex.status}, login: ${codex.login}`);
  log(`  2. Antigravity CLI (Google) — ${agy.status}, login: ${agy.login}`);
  log('  3. 当前 Agent（含 WorkBuddy 桌面端，通过 MCP 生成日报）');
  log('  4. Ollama / API');
  log('  5. 离线摘要 (offline)');
  if (cfg.llm) log(`  6. 已有模型 ${cfg.llm.provider}/${cfg.llm.model}`);
  const choice = (await ask('选择编号，回车保留当前设置 / Enter to keep: ')).trim();
  if (!choice) return;
  let test: LogEvent | undefined;
  cfg.digest ??= {};
  if (choice === '4' || (choice === '6' && cfg.llm)) {
    if (choice === '4') {
      const llm = await promptLlmConfig(ask, log, true);
      if (!llm) return;
      cfg.llm = llm;
    }
    delete cfg.digest.mode;
  } else if (choice === '5') {
    cfg.digest.mode = 'offline';
  } else if (['1', '2', '3'].includes(choice)) {
    const selected = choice === '1' ? codex : choice === '2' ? agy : undefined;
    if (selected && !selected.binary) throw new Error('CLI unavailable. Check installation and PATH.');
    if (selected?.provider === 'codex' && selected.login !== 'chatgpt') {
      throw new Error('ChatGPT login required. Sign in with codex login, then run mdbrain init again.');
    }
    log('会将脱敏后的跨工具对话摘录、项目名、路径、命令和 Git 信息交给所选客户端，可能上传云端并消耗额度。');
    if (selected) {
      log(`将使用 ${selected.binary} 发送一条固定测试消息。请确认已登录预期账号并检查计费设置。`);
    } else {
      log('所有连接本库的 MCP 客户端均可请求这些材料。请只连接可信客户端，重启后生效。mdbrain 系统定时摘要暂停。');
    }
    if (!/^y(es)?$/i.test((await ask('同意并启用 / Continue? [y/N] ')).trim())) return;
    if (selected) {
      const start = Date.now();
      const usage = await testCli(selected.provider, env);
      test = { type: 'model-test', status: 'ok', trigger: 'manual', timestamp: new Date().toISOString(),
        durationMs: Date.now() - start, usage, details: modelIdentity(selected.provider) };
    }
    cfg.digest.mode = selected?.provider ?? 'agent';
  } else {
    throw new Error('Invalid choice. Configuration unchanged.');
  }
  if (JSON.stringify(loadVaultConfig(vaultPath)) !== original) {
    throw new Error('Configuration changed while setting up the digest. Run mdbrain init again.');
  }
  saveVaultConfig(vaultPath, cfg);
  if (test) appendLogEvent(vaultPath, test);
  log(`  Digest: ${cfg.digest.mode ?? cfg.llm?.provider}`);
  if (cfg.digest.mode === 'agent') {
    log('同步后重启 MCP 客户端，试着说“用 mdbrain 整理今天的工作并保存日报”。');
    log('WorkBuddy 用户可运行 mdbrain schedule workbuddy 获取本地定时任务提示词。');
  }
}

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('Initialize the local mdbrain Markdown vault, CORE.md, Git repo, and FTS5 index')
    .option('-p, --path <dir>', 'Vault directory path (default: ~/mdbrain)')
    .option('-y, --yes', 'Keep existing digest and update preferences without prompting')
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
      if (result.gitignoreBackup) {
        console.log(`  .gitignore: added .mdbrain/ (backup: ${result.gitignoreBackup})`);
      } else {
        console.log(`  .gitignore: ${result.gitignoreCreated ? 'created' : 'already exists (kept)'}`);
      }
      console.log(`  Config: ${result.configPath}`);
      if (isVaultConfigTracked(result.vaultPath)) {
        console.warn('[warn] Git already tracks .mdbrain/config.json. Use an environment variable for API keys.');
      }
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
          await configureDigest(result.vaultPath, (q) => rl.question(q));
          await new Updates().configure((q) => rl.question(q));
        } finally {
          rl.close();
        }
      }

      console.log('\nNext step: run `mdbrain sync --dry-run` to preview agent integration.');
    });
}
