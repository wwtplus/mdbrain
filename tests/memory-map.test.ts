import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEMORY_MAP_END,
  MEMORY_MAP_START,
  updateCoreMemoryMap,
} from '../src/core/memory-map.js';
import { initVault, writeMemoryFile } from '../src/core/vault.js';
import { createMdbrainMcpServer } from '../src/mcp/server.js';

const tempDirs: string[] = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-map-'));
  tempDirs.push(dir);
  initVault(dir, { initGit: false, updateGlobalRc: false });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('CORE.md bounded Hot Memory Map', () => {
  it('enforces hard line cap, prioritizes pinned notes, collapses daily digests, and preserves user rules', () => {
    const vault = makeVault();

    // Create 1 old pinned note
    fs.writeFileSync(
      path.join(vault, 'notes', 'servers.md'),
      '---\ntitle: 家庭 Ubuntu 服务器\npinned: true\ntags: [ubuntu, ssh, homelab]\nupdated: "2025-01-01"\n---\n# Servers\n',
      'utf8',
    );

    // Create 25 newer non-pinned notes to test hard cap
    for (let i = 1; i <= 25; i += 1) {
      const day = String(i).padStart(2, '0');
      writeMemoryFile(vault, `notes/topic-${day}.md`, `# Topic ${day}\ncontent`, {
        title: `Topic ${day}`,
        now: new Date(`2026-12-${day}T10:00:00Z`),
      });
    }

    // Create 8 daily digests (should collapse into 1 line with top 5 dates)
    for (let i = 10; i <= 17; i += 1) {
      writeMemoryFile(vault, `daily/2026-12-${i}.md`, 'daily content', {
        title: `2026-12-${i}`,
      });
    }

    const res1 = updateCoreMemoryMap(vault);
    expect(res1.updated).toBe(true);
    expect(res1.entryCount).toBe(12);
    expect(res1.dailyCount).toBe(5);
    expect(res1.mapLines.length).toBe(13); // 12 topics + 1 daily line
    expect(res1.mapLines[0]).toContain('notes/servers.md');
    expect(res1.mapLines[0]).toContain('[pinned]');
    expect(res1.mapLines[res1.mapLines.length - 1]).toContain(
      '2026-12-17, 2026-12-16, 2026-12-15, 2026-12-14, 2026-12-13',
    );

    const coreText = fs.readFileSync(path.join(vault, 'CORE.md'), 'utf8');
    expect(coreText).toContain('## 1. Profile & Preferences');
    expect(coreText).toContain(MEMORY_MAP_START);
    expect(coreText).toContain(MEMORY_MAP_END);
    expect(coreText.split('\n').length).toBeLessThan(120);

    // Repeat call without changes is idempotent
    const res2 = updateCoreMemoryMap(vault);
    expect(res2.updated).toBe(false);
  });

  it('auto-updates CORE.md Hot Memory Map when MCP write_memory creates a note', async () => {
    const vault = makeVault();
    const ctx = createMdbrainMcpServer(vault);
    const client = new Client({ name: 'map-test', version: '0.2.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await ctx.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      await client.callTool({
        name: 'write_memory',
        arguments: {
          path: 'notes/ski.md',
          title: '北大湖与万峰雪道坡度',
          tags: ['ski', 'beidahu'],
          content: '## 雪道坡度\n青云大道 12.8°',
        },
      });
    } finally {
      await client.close();
      await ctx.close();
    }

    const coreText = fs.readFileSync(path.join(vault, 'CORE.md'), 'utf8');
    expect(coreText).toContain('notes/ski.md');
    expect(coreText).toContain('北大湖与万峰雪道坡度');
  });
});
