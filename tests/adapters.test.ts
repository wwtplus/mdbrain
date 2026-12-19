import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { antigravityAdapter } from '../src/adapters/antigravity.js';
import { claudeCodeAdapter } from '../src/adapters/claude-code.js';
import { codexAdapter } from '../src/adapters/codex.js';
import { deepseekHarnessAdapter } from '../src/adapters/deepseek-harness.js';
import { collectGitLogForRepo } from '../src/adapters/git.js';
import { opencodeAdapter } from '../src/adapters/opencode.js';
import { collectAllSessions } from '../src/adapters/registry.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'mdbrain-adapters-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('agent log adapters & git collector', () => {
  const targetDate = '2026-12-13';
  const ts1 = new Date(2026, 11, 13, 14, 10, 0).toISOString();
  const ts2 = new Date(2026, 11, 13, 14, 15, 0).toISOString();

  it('parses Claude Code, Codex, Antigravity, and OpenCode v2 logs', () => {
    const home = makeTempDir();

    // 1. Claude Code fixture
    const claudeDir = path.join(home, '.claude', 'projects', '-Users-dev-myapp');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'sess-1.jsonl'),
      [
        JSON.stringify({
          type: 'user',
          sessionId: 'sess-1',
          cwd: '/Users/dev/myapp',
          timestamp: ts1,
          message: { role: 'user', content: '帮我排查 JWT 过期问题' },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: 'sess-1',
          cwd: '/Users/dev/myapp',
          timestamp: ts2,
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: '根因是时钟偏移，已增加 30s leeway。' },
              { type: 'tool_use', name: 'Edit', input: { file_path: 'src/auth.ts' } },
              { type: 'tool_use', name: 'Bash', input: { command: 'pnpm test' } },
            ],
          },
        }),
      ].join('\n') + '\n',
    );

    // 2. Codex fixture
    const codexDir = path.join(home, '.codex', 'sessions', '2026', '12', '13');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexDir, 'rollout-1.jsonl'),
      [
        JSON.stringify({
          timestamp: ts1,
          type: 'session_meta',
          payload: { id: 'codex-1', cwd: '/Users/dev/myapp' },
        }),
        JSON.stringify({
          timestamp: ts1,
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: '补充 auth 单测' }],
          },
        }),
        JSON.stringify({
          timestamp: ts2,
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '已补充 3 个过期边界测试用例。' }],
          },
        }),
      ].join('\n') + '\n',
    );

    // 3. Antigravity fixture
    const agyLogDir = path.join(
      home,
      '.gemini',
      'antigravity-cli',
      'brain',
      'conv-123',
      '.system_generated',
      'logs',
    );
    fs.mkdirSync(agyLogDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyLogDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          step_index: 1,
          type: 'USER_INPUT',
          created_at: ts1,
          content: '设计 mdbrain Phase 2 流水线',
        }),
        JSON.stringify({
          step_index: 2,
          type: 'PLANNER_RESPONSE',
          created_at: ts2,
          content: '完成脱水、脱敏与定时任务方案设计。',
        }),
      ].join('\n') + '\n',
    );

    // 4. OpenCode v2 SQLite fixture
    const ocDir = path.join(home, '.local', 'share', 'opencode');
    fs.mkdirSync(ocDir, { recursive: true });
    const ocDbPath = path.join(ocDir, 'opencode.db');
    const db = new Database(ocDbPath);
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, title TEXT);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
    `);
    const ts1Ms = Date.parse(ts1);
    const ts2Ms = Date.parse(ts2);
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)').run('oc-1', '/Users/dev/opencode-proj', 'Fix build');
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run(
      'm1',
      'oc-1',
      'user',
      1,
      ts1Ms,
      JSON.stringify({ role: 'user', text: '修复 tsup 打包配置' }),
    );
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run(
      'm2',
      'oc-1',
      'assistant',
      2,
      ts2Ms,
      JSON.stringify({ role: 'assistant', text: '已修复 ESM 输出路径。' }),
    );
    db.close();

    expect(claudeCodeAdapter.detect(home)).toBe(true);
    expect(codexAdapter.detect(home)).toBe(true);
    expect(antigravityAdapter.detect(home)).toBe(true);
    expect(opencodeAdapter.detect(home)).toBe(true);

    const all = collectAllSessions({ date: targetDate, homeDir: home, includeGit: false });
    expect(all.warnings).toEqual([]);
    expect(all.sessions).toHaveLength(4);

    const claudeSess = all.sessions.find((s) => s.source === 'claude-code')!;
    expect(claudeSess.project).toBe('myapp');
    expect(claudeSess.turns[1].filesTouched).toEqual(['src/auth.ts']);
    expect(claudeSess.turns[1].commands).toEqual(['pnpm test']);

    const codexSess = all.sessions.find((s) => s.source === 'codex')!;
    expect(codexSess.project).toBe('myapp');
    expect(codexSess.turns).toHaveLength(2);

    const agySess = all.sessions.find((s) => s.source === 'antigravity')!;
    expect(agySess.id).toBe('antigravity:conv-123');
    expect(agySess.turns).toHaveLength(2);

    const ocSess = all.sessions.find((s) => s.source === 'opencode')!;
    expect(ocSess.project).toBe('opencode-proj');
    expect(ocSess.turns).toHaveLength(2);

    // 5. DeepSeek Harness (dsh) fixture
    const dshSessDir = path.join(home, '.dsh', 'sessions', '--Users-dev-dsh-proj--', 'sess-dsh-1');
    fs.mkdirSync(dshSessDir, { recursive: true });
    fs.writeFileSync(
      path.join(dshSessDir, 'session.v4.jsonl'),
      [
        JSON.stringify({ type: 'session/header', id: 'dsh-1', cwd: '/Users/dev/dsh-proj' }),
        JSON.stringify({ type: 'user', role: 'user', timestamp: ts1, content: '测试 dsh 日志采集' }),
        JSON.stringify({
          type: 'assistant',
          role: 'assistant',
          timestamp: ts2,
          content: [{ type: 'text', text: 'dsh 会话已解析成功。' }],
        }),
      ].join('\n') + '\n',
    );

    expect(deepseekHarnessAdapter.detect(home)).toBe(true);
    const dshSessions = deepseekHarnessAdapter.collect({ date: targetDate, homeDir: home });
    expect(dshSessions).toHaveLength(1);
    expect(dshSessions[0].project).toBe('dsh-proj');
    expect(dshSessions[0].turns).toHaveLength(2);
  });

  it('collects same-day git commits from a local repository', () => {
    const repo = makeTempDir('mdbrain-git-');
    execFileSync('git', ['init', '--quiet'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), '# Hello\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'feat: add initial readme'], { cwd: repo });

    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const ymd = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;

    const session = collectGitLogForRepo(repo, ymd);
    expect(session).not.toBeNull();
    expect(session!.source).toBe('git');
    expect(session!.turns[0].text).toContain('feat: add initial readme');
    expect(session!.turns[0].filesTouched).toContain('README.md');
  });
});
