import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectMdbrainStatus } from '../src/cli/commands/status.js';
import { loadVaultConfig, saveVaultConfig } from '../src/core/config.js';
import { openMemoryIndex } from '../src/core/index-db.js';
import { syncAllAgents } from '../src/core/sync.js';
import { initVault, writeMemoryFile } from '../src/core/vault.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-status-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('mdbrain status', () => {
  it('reports vault counts, agent sync readiness, LLM key readiness, and schedule status', () => {
    const home = makeTempDir();
    const vault = path.join(home, 'mdbrain');
    initVault(vault, { initGit: false, updateGlobalRc: false });

    writeMemoryFile(vault, 'daily/2026-12-19.md', 'daily', { title: '2026-12-19' });
    writeMemoryFile(vault, 'notes/servers.md', 'ubuntu', { title: 'Servers' });

    const db = openMemoryIndex(vault);
    db.syncIndex();
    db.close();

    const cfg = loadVaultConfig(vault);
    cfg.llm = { provider: 'openai', model: 'MiniMax-M4', apiKey: 'sk-test-123' };
    saveVaultConfig(vault, cfg);

    // Simulate Claude Code + Codex installed; sync them
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });

    const beforeSync = collectMdbrainStatus(vault, { homeDir: home, platform: 'darwin', env: {} });
    expect(beforeSync.initialized).toBe(true);
    expect(beforeSync.indexExists).toBe(true);
    expect(beforeSync.counts.daily).toBe(1);
    expect(beforeSync.counts.notes).toBe(1);
    expect(beforeSync.llm.configured).toBe(true);
    expect(beforeSync.llm.apiKeyReady).toBe(true);
    expect(beforeSync.agents.find((a) => a.id === 'claude-code')?.ready).toBe(false);

    syncAllAgents({ vaultPath: vault, homeDir: home });

    const afterSync = collectMdbrainStatus(vault, { homeDir: home, platform: 'darwin', env: {} });
    expect(afterSync.agents.find((a) => a.id === 'claude-code')?.ready).toBe(true);
    expect(afterSync.agents.find((a) => a.id === 'codex')?.ready).toBe(true);
    expect(afterSync.agents.find((a) => a.id === 'opencode')?.detected).toBe(false);
  });
});
