import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, describe, expect, it } from 'vitest';
import { syncAllAgents } from '../src/core/sync.js';
import { initVault } from '../src/core/vault.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-sync-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('multi-agent sync', () => {
  it('syncs rules, approved skills (excluding skills-inbox), and MCP configs with automatic backups', () => {
    const home = makeTempDir();
    const vault = path.join(home, 'mdbrain');
    initVault(vault, { initGit: false, updateGlobalRc: false });

    // Create one approved skill and one unapproved draft skill in skills-inbox
    fs.mkdirSync(path.join(vault, 'skills', 'deploy-check'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'skills', 'deploy-check', 'SKILL.md'), '# deploy-check\n');
    fs.mkdirSync(path.join(vault, 'skills-inbox', 'draft-skill'), { recursive: true });
    fs.writeFileSync(path.join(vault, 'skills-inbox', 'draft-skill', 'SKILL.md'), '# draft\n');

    // Simulate all supported agents with pre-existing configs
    fs.mkdirSync(path.join(home, '.workbuddy'));
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Existing Claude Rules\n');
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ theme: 'dark' }, null, 2));

    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.codex', 'config.toml'),
      '# User codex comment\nmodel = "gpt-5"\n',
    );

    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });

    fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.config', 'opencode', 'opencode.json'),
      JSON.stringify({ model: 'claude-sonnet' }, null, 2),
    );

    fs.mkdirSync(path.join(home, '.dsh', 'profiles', 'web'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.dsh', 'profiles', 'web', 'cordis.patch.yml'),
      '# dsh patch comment\n[]\n',
    );

    // 1. Dry run must not mutate anything
    const dry = syncAllAgents({ vaultPath: vault, homeDir: home, dryRun: true });
    expect(dry.agents.every((a) => a.detected)).toBe(true);
    expect(dry.approvedSkills).toEqual(['deploy-check']);
    expect(fs.lstatSync(path.join(home, '.claude', 'CLAUDE.md')).isSymbolicLink()).toBe(false);

    // 2. Real sync
    const res = syncAllAgents({ vaultPath: vault, homeDir: home, dryRun: false });
    expect(res.agents).toHaveLength(6);

    // Claude Code: backed up old CLAUDE.md, symlinked CORE.md, backed up and updated ~/.claude.json
    const claude = res.agents.find((a) => a.agent === 'claude-code')!;
    expect(claude.rule?.status).toBe('backed_up_and_linked');
    expect(claude.rule?.backupPath && fs.existsSync(claude.rule.backupPath)).toBe(true);
    expect(claude.mcp?.status).toBe('updated');
    expect(claude.mcp?.backupPath && fs.existsSync(claude.mcp.backupPath)).toBe(true);
    const claudeJson = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    expect(claudeJson.theme).toBe('dark');
    expect(claudeJson.mcpServers.mdbrain).toEqual({ command: 'mdbrain', args: ['mcp'] });

    // Codex: preserved comment + added [mcp_servers.mdbrain]
    const codexRaw = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    expect(codexRaw).toContain('# User codex comment');
    const codexParsed = parseToml(codexRaw) as Record<string, any>;
    expect(codexParsed.model).toBe('gpt-5');
    expect(codexParsed.mcp_servers.mdbrain).toEqual({ command: 'mdbrain', args: ['mcp'] });

    // Antigravity: created mcp_config.json and linked GEMINI.md + deploy-check skill
    const agyJson = JSON.parse(
      fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'),
    );
    expect(agyJson.mcpServers.mdbrain).toEqual({ command: 'mdbrain', args: ['mcp'] });
    expect(
      fs.lstatSync(path.join(home, '.gemini', 'config', 'skills', 'deploy-check')).isSymbolicLink(),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(home, '.gemini', 'config', 'skills', 'draft-skill')),
    ).toBe(false);

    // OpenCode: preserved model + added mcp.mdbrain in OpenCode local format
    const opencodeJson = JSON.parse(
      fs.readFileSync(path.join(home, '.config', 'opencode', 'opencode.json'), 'utf8'),
    );
    expect(opencodeJson.model).toBe('claude-sonnet');
    expect(opencodeJson.mcp.mdbrain).toEqual({
      type: 'local',
      command: ['mdbrain', 'mcp'],
      enabled: true,
    });

    // DeepSeek Harness: preserved comment, injected @deepseek-ai/dsh-mcp-manager/server, linked AGENTS.md
    const dshPatch = fs.readFileSync(
      path.join(home, '.dsh', 'profiles', 'web', 'cordis.patch.yml'),
      'utf8',
    );
    expect(dshPatch).toContain('# dsh patch comment');
    expect(dshPatch).toContain('id: mcp-server-mdbrain');
    expect(dshPatch).toContain("@deepseek-ai/dsh-mcp-manager/server");
    expect(fs.lstatSync(path.join(home, '.dsh', 'AGENTS.md')).isSymbolicLink()).toBe(true);

    // 3. Repeat sync is 100% idempotent
    const repeat = syncAllAgents({ vaultPath: vault, homeDir: home, dryRun: false });
    for (const agent of repeat.agents) {
      expect(agent.rule?.status).toBe('unchanged');
      expect(agent.mcp?.status).toBe('unchanged');
      for (const s of agent.skills) {
        expect(s.result.status).toBe('unchanged');
      }
    }
  });

  it('skips undetected agents cleanly', () => {
    const home = makeTempDir();
    const vault = path.join(home, 'mdbrain');
    initVault(vault, { initGit: false, updateGlobalRc: false });
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });

    const res = syncAllAgents({ vaultPath: vault, homeDir: home });
    expect(res.agents.find((a) => a.agent === 'codex')?.detected).toBe(true);
    expect(res.agents.find((a) => a.agent === 'claude-code')?.detected).toBe(false);
    expect(res.agents.find((a) => a.agent === 'antigravity')?.detected).toBe(false);
    expect(res.agents.find((a) => a.agent === 'opencode')?.detected).toBe(false);
  });
});
