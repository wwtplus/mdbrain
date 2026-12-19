import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openMemoryIndex } from '../src/core/index-db.js';
import { initVault, writeMemoryFile } from '../src/core/vault.js';

const tempDirs: string[] = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-index-'));
  tempDirs.push(dir);
  initVault(dir, { initGit: false, updateGlobalRc: false });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite FTS5 index engine', () => {
  it('supports Chinese, English, and mixed full-text search with filters', () => {
    const vault = makeVault();
    writeMemoryFile(
      vault,
      'projects/payment.md',
      '## 鉴权架构\n支付服务采用 JWT + Redis 黑名单机制防止重放攻击。',
      { title: '支付系统鉴权架构', tags: ['auth', 'jwt', 'redis'] },
    );
    writeMemoryFile(
      vault,
      'notes/sqlite-tips.md',
      '## SQLite FTS5\n使用 WAL 模式提升本地全文检索并发性能。',
      { title: 'SQLite 性能优化笔记', tags: ['sqlite', 'fts5'] },
    );
    writeMemoryFile(
      vault,
      'daily/2026-12-13.md',
      '## 完成事项\n完成了 mdbrain Phase 1 的索引引擎设计与测试。',
      { title: '2026-12-13 Daily Digest' },
    );

    const db = openMemoryIndex(vault);
    try {
      const zhHits = db.search({ query: '鉴权架构' });
      expect(zhHits.length).toBeGreaterThanOrEqual(1);
      expect(zhHits[0].path).toBe('projects/payment.md');
      expect(zhHits[0].snippet).toContain('鉴权架构');

      const mixedHits = db.search({ query: 'JWT 重放攻击' });
      expect(mixedHits.length).toBe(1);
      expect(mixedHits[0].path).toBe('projects/payment.md');

      const enHits = db.search({ query: 'FTS5', type: 'note' });
      expect(enHits.length).toBe(1);
      expect(enHits[0].path).toBe('notes/sqlite-tips.md');

      const filteredEmpty = db.search({ query: 'FTS5', project: 'payment' });
      expect(filteredEmpty.length).toBe(0);
    } finally {
      db.close();
    }
  });

  it('performs incremental sync based on mtime and deletes removed files', () => {
    const vault = makeVault();
    writeMemoryFile(vault, 'notes/a.md', 'Alpha content', { title: 'A' });

    const db = openMemoryIndex(vault);
    try {
      const s1 = db.syncIndex();
      expect(s1.added).toBe(2); // CORE.md + notes/a.md
      expect(s1.unchanged).toBe(0);

      // Repeat sync without changes
      const s2 = db.syncIndex();
      expect(s2.added).toBe(0);
      expect(s2.updated).toBe(0);
      expect(s2.unchanged).toBe(2);

      // Modify file and bump mtime
      const fileA = path.join(vault, 'notes/a.md');
      fs.writeFileSync(fileA, '# A\nUpdated beta content\n', 'utf8');
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(fileA, future, future);

      const s3 = db.syncIndex();
      expect(s3.updated).toBe(1);
      expect(db.search({ query: 'beta' })[0]?.path).toBe('notes/a.md');

      // Delete file
      fs.unlinkSync(fileA);
      const s4 = db.syncIndex();
      expect(s4.removed).toBe(1);
      expect(db.search({ query: 'beta' })).toHaveLength(0);

      // Full rebuild
      const s5 = db.rebuild();
      expect(s5.added).toBe(1); // CORE.md
      expect(s5.total).toBe(1);
    } finally {
      db.close();
    }
  });

  it('lists recent memories filtered by type', () => {
    const vault = makeVault();
    const today = new Date();
    writeMemoryFile(vault, 'daily/2026-12-13.md', 'Today summary', {
      title: '2026-12-13',
      now: today,
    });
    writeMemoryFile(vault, 'notes/idea.md', 'Some idea', {
      title: 'Idea',
      now: today,
    });

    const db = openMemoryIndex(vault);
    try {
      const dailyOnly = db.listRecent({ days: 7, type: 'daily' });
      expect(dailyOnly.length).toBe(1);
      expect(dailyOnly[0].path).toBe('daily/2026-12-13.md');
    } finally {
      db.close();
    }
  });
});
