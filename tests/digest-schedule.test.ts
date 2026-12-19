import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LogAdapter, UnifiedSession } from '../src/adapters/types.js';
import { openMemoryIndex } from '../src/core/index-db.js';
import {
  buildCrontabBlock,
  getScheduleStatus,
  installSchedule,
  mergeCrontabContent,
  uninstallSchedule,
} from '../src/core/schedule.js';
import { initVault, readMemoryFile } from '../src/core/vault.js';
import { codexAdapter } from '../src/adapters/codex.js';
import { loadDigestState, resolveDateRange, runDigest } from '../src/pipeline/digest-runner.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'mdbrain-p2-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('digest runner & scheduler', () => {
  it('retries failed or empty LLM responses and replaces only matching temporary entries', async () => {
    const vaultPath = makeTempDir();
    initVault(vaultPath, { initGit: false, updateGlobalRc: false });
    const date = '2026-12-19';
    const daily = path.join(vaultPath, 'daily', date + '.md');
    const sessions: UnifiedSession[] = ['a', 'b'].map((id) => ({
      id, source: 'codex', sourceLabel: 'Codex', project: 'demo',
      startedAt: date + 'T10:00:00Z', updatedAt: date + 'T10:00:00Z', watermark: '1',
      turns: [{ role: 'user', text: 'preview-' + id }],
    }));
    const adapter: LogAdapter = {
      id: 'codex', displayName: 'Codex', detect: () => true, collect: () => sessions,
    };
    const opts = {
      vaultPath, date, adapters: [adapter],
      llmOverride: { provider: 'ollama' as const, model: 'demo' },
    };
    const respond = (content: string) => async () => Response.json({ message: { content } });
    const fail = async () => new Response('unavailable', { status: 503 });
    const body = () => fs.readFileSync(daily, 'utf8');
    const first = await runDigest({ ...opts, fetchImpl: fail });
    expect(first.warnings.join()).toContain('retry');
    expect(loadDigestState(vaultPath).watermarks[date]).toBeUndefined();
    expect(body()).toContain('preview-a');
    fs.appendFileSync(daily, '\n手工备注\n');
    const preview = body();
    const empty = await runDigest({ ...opts, fetchImpl: respond('') });
    expect(empty.warnings.join()).toContain('Empty LLM response');
    expect(body()).toBe(preview);

    sessions[1].updatedAt = date + 'T11:00:00Z';
    sessions[1].watermark = '2';
    await runDigest({
      ...opts, idleMinutes: 10, nowMs: Date.parse(date + 'T11:02:00Z'), fetchImpl: respond('正式摘要 A'),
    });
    expect(body()).toContain('正式摘要 A');
    expect(body()).not.toContain('preview-a');
    expect(body()).toContain('preview-b');
    expect(loadDigestState(vaultPath).watermarks[date]).toEqual({ a: '1' });
    await runDigest({ ...opts, fetchImpl: respond('正式摘要 B') });
    expect(body()).toContain('手工备注');
    expect(body()).toContain('正式摘要 A');
    expect(body()).toContain('正式摘要 B');
    expect(body()).not.toContain('mdbrain:retry');
    expect(loadDigestState(vaultPath).watermarks[date]).toEqual({ a: '1', b: '2' });
    expect((await runDigest({ ...opts, fetchImpl: fail })).skipped).toBe(true);

    sessions[0].watermark = '3';
    await runDigest({ ...opts, fetchImpl: fail });
    expect(loadDigestState(vaultPath).watermarks[date]).toEqual({ a: '1', b: '2' });
    fs.writeFileSync(daily, body().replace('preview-a', '用户在预览中补充的记录'));
    await runDigest({ ...opts, noLlm: true });
    expect(body()).not.toContain('mdbrain:retry');
    expect(body()).toContain('用户在预览中补充的记录');
    expect(body()).not.toContain('待重试');
    expect(body()).toContain('正式摘要 B');
    expect((await runDigest({ ...opts, fetchImpl: fail })).skipped).toBe(true);

    await runDigest({ ...opts, force: true, fetchImpl: fail });
    expect((await runDigest({ ...opts, fetchImpl: respond('完整摘要') })).usedLlm).toBe(true);
    expect(body()).toContain('完整摘要');
    expect(body()).not.toContain('待重试');
  });

  it('omits consolidate from Linux digest-only installs and replaces an older managed block', () => {
    const opts = {
      platform: 'linux' as const, command: '/usr/bin/mdbrain', vaultPath: makeTempDir(),
      dryRun: true, schedule: { digestIntervalHours: 3 },
    };
    const preview = (digestOnly: boolean) =>
      installSchedule({ ...opts, digestOnly }).actions.join('\n').split('with:\n')[1];
    const both = preview(false);
    expect(both).toContain(' consolidate ');
    const digest = preview(true);
    expect(digest).toContain('0 */3 * * * /usr/bin/mdbrain digest');
    expect(digest).not.toContain('consolidate');
    const merged = mergeCrontabContent('0 9 * * * echo hello\n' + both, digest);
    expect(merged).toContain('echo hello');
    expect(merged).not.toContain('consolidate');
    expect(mergeCrontabContent(merged, digest)).toBe(merged);
  });

  it('supports dry-run, idempotent watermark skipping, incremental update, and FTS5 indexing', async () => {
    const vault = makeTempDir('mdbrain-digest-');
    initVault(vault, { initGit: false, updateGlobalRc: false });

    let currentWatermark = 'wm-v1';
    let currentAssistantText = '完成 Phase 2 脱水器实现。';

    const mockAdapter: LogAdapter = {
      id: 'claude-code',
      displayName: 'Claude Code',
      detect: () => true,
      collect: (): UnifiedSession[] => [
        {
          id: 'claude-code:test-1',
          source: 'claude-code',
          sourceLabel: 'Claude Code',
          project: 'mdbrain',
          startedAt: '2026-12-13T10:00:00.000Z',
          updatedAt: '2026-12-13T10:15:00.000Z',
          watermark: currentWatermark,
          turns: [
            { role: 'user', text: '实现 Phase 2 脱水器' },
            { role: 'assistant', text: currentAssistantText, filesTouched: ['src/pipeline/dehydrate.ts'] },
          ],
        },
      ],
    };

    // 1. Dry-run writes nothing
    const dry = await runDigest({
      vaultPath: vault,
      date: '2026-12-13',
      dryRun: true,
      adapters: [mockAdapter],
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.skipped).toBe(false);
    expect(dry.previewText).toContain('实现 Phase 2 脱水器');
    expect(fs.existsSync(path.join(vault, 'daily', '2026-12-13.md'))).toBe(false);

    // 2. Real run with mocked LLM writes daily/2026-12-13.md & updates FTS5 index
    const first = await runDigest({
      vaultPath: vault,
      date: '2026-12-13',
      adapters: [mockAdapter],
      llmOverride: { provider: 'ollama', model: 'qwen2.5:7b' },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            message: {
              content: '## 完成事项\n- 完成 Phase 2 脱水器实现 [Claude Code | mdbrain | 18:15]',
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    expect(first.skipped).toBe(false);
    expect(first.usedLlm).toBe(true);

    const dailyDoc = readMemoryFile(vault, 'daily/2026-12-13.md');
    expect(dailyDoc.body).toContain('完成 Phase 2 脱水器实现');

    const db = openMemoryIndex(vault);
    const hits = db.search({ query: '脱水器实现', type: 'daily' });
    db.close();
    expect(hits.length).toBe(1);
    expect(hits[0].path).toBe('daily/2026-12-13.md');

    // 3. Repeat run with same watermark is skipped (idempotent)
    const second = await runDigest({
      vaultPath: vault,
      date: '2026-12-13',
      adapters: [mockAdapter],
      noLlm: true,
    });
    expect(second.skipped).toBe(true);

    // 4. Updated watermark triggers incremental append
    currentWatermark = 'wm-v2';
    currentAssistantText = '补充了 launchd 定时任务模块。';
    const third = await runDigest({
      vaultPath: vault,
      date: '2026-12-13',
      adapters: [mockAdapter],
      noLlm: true,
    });
    expect(third.skipped).toBe(false);
    const updatedDaily = readMemoryFile(vault, 'daily/2026-12-13.md');
    expect(updatedDaily.body).toContain('完成 Phase 2 脱水器实现');
    expect(updatedDaily.body).toContain('增量更新');
  });

  it('installs, inspects, backs up, and uninstalls macOS launchd plists and merges Linux crontab', () => {
    const home = makeTempDir('mdbrain-sched-');
    const vault = path.join(home, 'mdbrain');
    initVault(vault, { initGit: false, updateGlobalRc: false });

    const before = getScheduleStatus({ platform: 'darwin', homeDir: home });
    expect(before.digestInstalled).toBe(false);
    expect(before.consolidateInstalled).toBe(false);

    const installed = installSchedule({
      vaultPath: vault,
      platform: 'darwin',
      homeDir: home,
      load: false,
      schedule: { digestHour: 21, digestMinute: 45 },
    });
    expect(installed.actions.some((a) => a.includes('com.mdbrain.digest.plist'))).toBe(true);

    const after = getScheduleStatus({ platform: 'darwin', homeDir: home });
    expect(after.digestInstalled).toBe(true);
    expect(after.consolidateInstalled).toBe(true);

    // Re-install backs up existing plist first
    const reinstalled = installSchedule({
      vaultPath: vault,
      platform: 'darwin',
      homeDir: home,
      load: false,
    });
    expect(reinstalled.actions.some((a) => a.startsWith('backed up'))).toBe(true);

    const removed = uninstallSchedule({ platform: 'darwin', homeDir: home, load: false });
    expect(removed.actions.some((a) => a.startsWith('removed'))).toBe(true);
    expect(getScheduleStatus({ platform: 'darwin', homeDir: home }).digestInstalled).toBe(false);

    // Linux crontab merge & remove
    const block = buildCrontabBlock({
      command: 'mdbrain',
      vaultPath: vault,
      schedule: {
        digestHour: 22,
        digestMinute: 30,
        digestLookbackDays: 2,
        digestIdleMinutes: 15,
        consolidateWeekday: 0,
        consolidateHour: 23,
        consolidateMinute: 0,
      },
    });
    const merged = mergeCrontabContent('0 9 * * * echo hello\n', block);
    expect(merged).toContain('echo hello');
    expect(merged).toContain('# BEGIN mdbrain');
    expect(merged).toContain('30 22 * * * mdbrain digest');

    const cleaned = mergeCrontabContent(merged, null);
    expect(cleaned).toBe('0 9 * * * echo hello\n');

    // Interval mode (every 3 hours) generates StartInterval=10800 & lookback/idle args
    const intervalHome = makeTempDir('mdbrain-interval-');
    installSchedule({
      vaultPath: vault,
      platform: 'darwin',
      homeDir: intervalHome,
      load: false,
      digestOnly: true,
      schedule: { digestIntervalHours: 3, digestLookbackDays: 2, digestIdleMinutes: 15 },
    });
    const plistContent = fs.readFileSync(
      path.join(intervalHome, 'Library', 'LaunchAgents', 'com.mdbrain.digest.plist'),
      'utf8',
    );
    expect(plistContent).toContain('<key>StartInterval</key>');
    expect(plistContent).toContain('<integer>10800</integer>');
    expect(plistContent).toContain('<string>--lookback-days</string>');
    expect(plistContent).toContain('<string>--idle-minutes</string>');
  });

  it('keeps Day 1 watermark stable when same session continues on Day 2, and respects idleMinutes', async () => {
    const home = makeTempDir('mdbrain-crossday-');
    const vault = path.join(home, 'mdbrain');
    initVault(vault, { initGit: false, updateGlobalRc: false });

    const codexDir = path.join(home, '.codex', 'sessions', '2026', '12', '18');
    fs.mkdirSync(codexDir, { recursive: true });
    const sessionFile = path.join(codexDir, 'rollout-crossday.jsonl');

    const day1Ts = new Date(2026, 11, 18, 22, 0, 0).toISOString();
    const day2Ts = new Date(2026, 11, 19, 10, 0, 0).toISOString();

    const day1Lines = [
      JSON.stringify({ timestamp: day1Ts, type: 'session_meta', payload: { id: 'cross-1', cwd: '/tmp/app' } }),
      JSON.stringify({
        timestamp: day1Ts,
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Day 1 work' }] },
      }),
    ];
    fs.writeFileSync(sessionFile, `${day1Lines.join('\n')}\n`);

    expect(resolveDateRange('2026-12-19', 2)).toEqual(['2026-12-18', '2026-12-19']);

    // Digest Day 1
    const d1First = await runDigest({
      vaultPath: vault,
      date: '2026-12-18',
      homeDir: home,
      adapters: [codexAdapter],
      noLlm: true,
    });
    expect(d1First.skipped).toBe(false);

    // Append Day 2 message to the SAME session file (mtime & size change!)
    const day2Line = JSON.stringify({
      timestamp: day2Ts,
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Day 2 follow-up' }] },
    });
    fs.appendFileSync(sessionFile, `${day2Line}\n`);

    // Re-scanning Day 1 must STILL be skipped (watermark unchanged!)
    const d1Second = await runDigest({
      vaultPath: vault,
      date: '2026-12-18',
      homeDir: home,
      adapters: [codexAdapter],
      noLlm: true,
    });
    expect(d1Second.skipped).toBe(true);

    // Scanning Day 2 with idleMinutes=15 when now is 5 min after day2Ts -> deferred
    const d2Active = await runDigest({
      vaultPath: vault,
      date: '2026-12-19',
      homeDir: home,
      adapters: [codexAdapter],
      noLlm: true,
      idleMinutes: 15,
      nowMs: Date.parse(day2Ts) + 5 * 60 * 1000,
    });
    expect(d2Active.skipped).toBe(true);
    expect(d2Active.skippedActiveSessions).toBe(1);

    // Scanning Day 2 when now is 20 min after day2Ts -> digested cleanly
    const d2Idle = await runDigest({
      vaultPath: vault,
      date: '2026-12-19',
      homeDir: home,
      adapters: [codexAdapter],
      noLlm: true,
      idleMinutes: 15,
      nowMs: Date.parse(day2Ts) + 20 * 60 * 1000,
    });
    expect(d2Idle.skipped).toBe(false);
    expect(readMemoryFile(vault, 'daily/2026-12-19.md').body).toContain('Day 2 follow-up');
  });
});
