import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadVaultConfig,
  resolveVaultPath,
  saveVaultConfig,
  writeGlobalRc,
} from '../src/core/config.js';
import {
  initVault,
  parseMarkdownDoc,
  readMemoryFile,
  resolveSafeVaultPath,
  VAULT_DIRS,
  writeMemoryFile,
} from '../src/core/vault.js';
import { CORE_MD_TEMPLATE } from '../src/templates/core-template.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'mdbrain-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('config & vault', () => {
  it.each(['*.tmp', '.mdbrain/\r\n!.mdbrain/\r\n'])('repairs existing ignore rules once: %j', (original) => {
    const vault = makeTempDir();
    const ignore = path.join(vault, '.gitignore');
    fs.writeFileSync(ignore, original);
    const first = initVault(vault, { updateGlobalRc: false });
    expect(fs.readFileSync(first.gitignoreBackup!, 'utf8')).toBe(original);
    const updated = fs.readFileSync(ignore, 'utf8');
    expect(updated.startsWith(original)).toBe(true);
    expect(updated.endsWith(original.includes('\r\n') ? '.mdbrain/\r\n' : '.mdbrain/\n')).toBe(true);
    execFileSync('git', ['check-ignore', '-q', '.mdbrain/config.json'], { cwd: vault });
    const second = initVault(vault, { updateGlobalRc: false });
    expect(second.gitignoreBackup).toBeUndefined();
    expect(fs.readFileSync(ignore, 'utf8')).toBe(updated);
  });

  it('keeps Git-tracked configs free of newly supplied local keys', () => {
    const vault = makeTempDir();
    const { configPath } = initVault(vault, { updateGlobalRc: false });
    execFileSync('git', ['add', '-f', '.mdbrain/config.json'], { cwd: vault });
    const cfg = loadVaultConfig(vault);
    cfg.llm = { provider: 'openai', model: 'demo', apiKey: 'dummy-test-key' };
    expect(() => saveVaultConfig(vault, cfg)).toThrow(/Git-tracked/);
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain('dummy-test-key');
  });

  it.each(['{"llm":{"apiKey":"test-secret"', 'null', '[]'])('keeps malformed config intact: %j', (raw) => {
    const home = makeTempDir();
    const vault = path.join(home, 'vault');
    const { configPath } = initVault(vault, { initGit: false, updateGlobalRc: false });
    fs.writeFileSync(configPath, raw);
    expect(() => initVault(vault, { initGit: false, homeDir: home })).toThrow(/Invalid JSON.*config.json/);
    expect(() => loadVaultConfig(vault)).not.toThrow(/test-secret/);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(raw);
    expect(fs.existsSync(path.join(home, '.mdbrainrc'))).toBe(false);
  });

  it('leaves existing config untouched and backs up only changed files', () => {
    const home = makeTempDir();
    const vault = path.join(home, 'vault');
    const opts = { homeDir: home, initGit: false };
    const { configPath, globalRcPath } = initVault(vault, opts);
    const raw = '{"custom":true,"mcp":{"extension":42}}';
    fs.writeFileSync(configPath, raw);
    initVault(vault, opts);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(raw);
    const backups = (file: string) => fs.readdirSync(path.dirname(file))
      .filter((name) => name.startsWith(path.basename(file) + '.bak.'))
      .map((name) => path.join(path.dirname(file), name));
    expect(backups(configPath)).toEqual([]);
    expect(backups(globalRcPath!)).toEqual([]);
    const cfg = loadVaultConfig(vault);
    cfg.llm = { provider: 'ollama', model: 'demo' };
    saveVaultConfig(vault, cfg);
    saveVaultConfig(vault, cfg);
    expect(backups(configPath)).toHaveLength(1);
    expect(fs.readFileSync(backups(configPath)[0], 'utf8')).toBe(raw);
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(loadVaultConfig(vault)).toMatchObject({ custom: true, mcp: { extension: 42 } });
    writeGlobalRc(path.join(home, 'other'), home);
    expect(JSON.parse(fs.readFileSync(backups(globalRcPath!)[0], 'utf8')).vaultPath).toBe(vault);
  });

  it('resolves vault path with priority: explicit > env > rc > default', () => {
    const home = makeTempDir();
    const rcVault = path.join(home, 'from-rc');
    writeGlobalRc(rcVault, home);

    expect(resolveVaultPath({ homeDir: home, env: {} })).toBe(rcVault);
    expect(
      resolveVaultPath({
        homeDir: home,
        env: { MDBRAIN_VAULT: '~/from-env' },
      }),
    ).toBe(path.join(home, 'from-env'));
    expect(
      resolveVaultPath({
        vaultPath: '~/from-arg',
        homeDir: home,
        env: { MDBRAIN_VAULT: '~/from-env' },
      }),
    ).toBe(path.join(home, 'from-arg'));
  });

  it('initializes vault structure, concise CORE.md, git repo, and preserves existing CORE.md', () => {
    const home = makeTempDir();
    const vaultPath = path.join(home, 'my-brain');

    const res1 = initVault(vaultPath, { homeDir: home });
    expect(res1.coreCreated).toBe(true);
    expect(res1.gitignoreCreated).toBe(true);
    expect(res1.gitInitialized).toBe(true);
    for (const dir of VAULT_DIRS) {
      expect(fs.existsSync(path.join(vaultPath, dir))).toBe(true);
    }

    const coreContent = fs.readFileSync(path.join(vaultPath, 'CORE.md'), 'utf8');
    expect(coreContent.split('\n').length).toBeLessThan(200);
    expect(coreContent).toContain('On-Demand Retrieval Only');
    expect(coreContent).toContain('takes precedence');
    expect(CORE_MD_TEMPLATE.split('\n').length).toBeLessThan(200);

    // Customize CORE.md and re-run initVault: must never overwrite
    fs.writeFileSync(path.join(vaultPath, 'CORE.md'), '# My Custom CORE\n', 'utf8');
    const res2 = initVault(vaultPath, { homeDir: home });
    expect(res2.coreCreated).toBe(false);
    expect(fs.readFileSync(path.join(vaultPath, 'CORE.md'), 'utf8')).toBe('# My Custom CORE\n');

    const cfg = loadVaultConfig(vaultPath);
    expect(cfg.vaultPath).toBe(path.resolve(vaultPath));
    expect(cfg.mcp.command).toBe('mdbrain');
    expect(cfg.mcp.args).toEqual(['mcp']);
  });

  it('blocks path traversal and internal directory access', () => {
    const vaultPath = makeTempDir();
    expect(() => resolveSafeVaultPath(vaultPath, '../outside.md')).toThrow(/escapes vault root/i);
    expect(() => resolveSafeVaultPath(vaultPath, '/etc/passwd')).toThrow(/must be relative/i);
    expect(() => resolveSafeVaultPath(vaultPath, '.git/config')).toThrow(/internal directory/i);
    expect(() => resolveSafeVaultPath(vaultPath, '.mdbrain/config.json')).toThrow(/internal directory/i);
  });

  it('parses both structured frontmatter and plain Markdown without frontmatter', () => {
    const vaultPath = makeTempDir();

    const plain = parseMarkdownDoc(
      vaultPath,
      'notes/plain.md',
      '# 随手笔记\n\n没有任何 frontmatter 也能正常解析。',
    );
    expect(plain.title).toBe('随手笔记');
    expect(plain.type).toBe('note');
    expect(plain.tags).toEqual([]);

    const malformed = parseMarkdownDoc(
      vaultPath,
      'notes/broken.md',
      '---\ntitle: [unclosed\n---\n# Fallback Heading\nbody',
    );
    expect(malformed.title).toBe('Fallback Heading');
  });

  it('writes and appends memory files with normalized frontmatter', () => {
    const vaultPath = makeTempDir();
    initVault(vaultPath, { initGit: false, updateGlobalRc: false });

    const written = writeMemoryFile(vaultPath, 'projects/api-gateway.md', '## 决策\n采用 JWT 鉴权。', {
      title: 'API Gateway 鉴权决策',
      tags: ['auth', 'jwt'],
      now: new Date('2026-12-13T10:00:00Z'),
    });
    expect(written.type).toBe('project');
    expect(written.project).toBe('api-gateway');
    expect(written.tags).toEqual(['auth', 'jwt']);

    const appended = writeMemoryFile(vaultPath, 'projects/api-gateway.md', '## 踩坑\n刷新令牌需要轮换。', {
      mode: 'append',
      now: new Date('2026-12-14T10:00:00Z'),
    });
    const reread = readMemoryFile(vaultPath, 'projects/api-gateway.md');
    expect(appended.updated).toBe('2026-12-14');
    expect(reread.body).toContain('采用 JWT 鉴权');
    expect(reread.body).toContain('刷新令牌需要轮换');
  });
});
