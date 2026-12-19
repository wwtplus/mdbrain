import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadVaultConfig, saveVaultConfig } from '../src/core/config.js';
import { loadDigestState, prepareAgentDigest, runDigest } from '../src/pipeline/digest-runner.js';
import { initVault } from '../src/core/vault.js';
import { createMdbrainMcpServer } from '../src/mcp/server.js';

const tempDirs: string[] = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-mcp-'));
  tempDirs.push(dir);
  initVault(dir, { initGit: false, updateGlobalRc: false });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('MCP server tools', () => {
  it('advances only the sessions delivered in each bounded batch', () => {
    const vault = makeVault();
    saveVaultConfig(vault, { ...loadVaultConfig(vault), digest: { mode: 'agent' } });
    const dir = path.join(vault, '.codex', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    for (const id of ['one', 'two', 'three']) {
      const lines = Array.from({ length: 24 }, (_, minute) => JSON.stringify({
        timestamp: new Date(2025, 0, 7, 12, minute).toISOString(), type: 'response_item',
        payload: { type: 'message', role: 'user', content: id + '记录'.repeat(246) },
      }));
      fs.writeFileSync(path.join(dir, id + '.jsonl'), lines.join('\n'));
    }
    const prepare = () => prepareAgentDigest(vault, '2025-01-07', vault);
    const first = prepare()!;
    expect(first.hasMore).toBe(true);
    expect(first.records.length).toBeLessThanOrEqual(24000);
    first.commit('## 完成事项\n- 第一批');
    expect(Object.keys(loadDigestState(vault).watermarks['2025-01-07'])).toHaveLength(1);
    prepare()!.commit('## 完成事项\n- 第二批');
    const last = prepare()!;
    expect(last.hasMore).toBe(false);
    last.commit('## 完成事项\n- 第三批');
    expect(prepare()).toBeNull();
  });

  it('prepares a redacted snapshot, checks progress, and commits only once in agent mode', async () => {
    const homeDir = makeVault();
    const vault = path.join(homeDir, 'brain');
    initVault(vault, { initGit: false, updateGlobalRc: false });
    const cfg = loadVaultConfig(vault);
    cfg.digest = { mode: 'agent' };
    saveVaultConfig(vault, cfg);
    const date = '2025-01-07';
    const opts = { vaultPath: vault, homeDir, date };
    const dir = path.join(homeDir, '.codex', 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    const add = (id: string) => fs.writeFileSync(path.join(dir, id + '.jsonl'), JSON.stringify({
      timestamp: new Date(2025, 0, 7, 12).toISOString(), type: 'response_item',
      payload: { type: 'message', role: 'user', content: 'request-' + id + ' password=private123' },
    }) + '\n');
    add('one');
    await expect(runDigest(opts)).rejects.toThrow(/Agent mode/);
    const ctx = createMdbrainMcpServer(vault, { homeDir });
    const client = new Client({ name: 'agent', version: '1' });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await ctx.server.connect(remote);
    await client.connect(local);
    const prepare = async () => {
      const reply = await client.callTool({ name: 'prepare_digest', arguments: { date } });
      expect(reply.isError).toBeFalsy();
      return JSON.parse((reply.content as { text: string }[])[0].text);
    };
    const commit = (batchId: string) => client.callTool({
      name: 'commit_digest', arguments: { batchId, markdown: '## 完成事项\n- 归档测试记录' },
    });
    try {
      expect((await client.listTools()).tools).toHaveLength(6);
      const stale = await prepare();
      expect(stale.records).toContain('request-one');
      expect(stale.records).not.toContain('private123');
      expect(loadDigestState(vault).watermarks[date]).toBeUndefined();
      const daily = path.join(vault, 'daily', date + '.md');
      expect(fs.existsSync(daily)).toBe(false);
      const active = await prepare();
      expect((await commit(stale.batchId)).isError).toBe(true);
      add('two');
      expect((await commit(active.batchId)).isError).toBeFalsy();
      expect((await commit(active.batchId)).isError).toBe(true);
      expect(fs.readFileSync(daily, 'utf8')).toContain('归档测试记录');
      expect(ctx.indexDb.search({ query: '归档测试记录' })).toHaveLength(1);
      const later = await prepare();
      expect(later.records).toContain('request-two');
      expect(later.records).not.toContain('request-one');
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
      expect((await commit(later.batchId)).isError).toBe(true);
      clock.mockRestore();
      const conflict = await prepare();
      await runDigest({ ...opts, noLlm: true });
      expect((await commit(conflict.batchId)).isError).toBe(true);
      expect((await prepare()).skipped).toBe(true);
      add('three');
      const disabled = await prepare();
      cfg.digest.mode = 'offline';
      saveVaultConfig(vault, cfg);
      expect((await commit(disabled.batchId)).isError).toBe(true);
      expect((await client.callTool({ name: 'prepare_digest', arguments: { date } })).isError).toBe(true);
    } finally {
      vi.restoreAllMocks();
      await client.close();
      await ctx.close();
    }
  });

  it('exposes the 4 core tools and executes write -> search -> read -> list_recent', async () => {
    const vault = makeVault();
    const ctx = createMdbrainMcpServer(vault);
    const client = new Client({ name: 'test-client', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await ctx.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        'list_recent',
        'read_memory',
        'search_memory',
        'write_memory',
      ]);

      // 1. write_memory
      const writeRes = await client.callTool({
        name: 'write_memory',
        arguments: {
          path: 'projects/mdbrain.md',
          title: 'mdbrain 架构决策',
          tags: ['mcp', 'sqlite'],
          content: '## 检索引擎\n采用 SQLite FTS5 实现零 Embedding 成本的本地检索。',
        },
      });
      expect(writeRes.isError).toBeFalsy();

      // 2. search_memory (Chinese + English)
      const searchRes = await client.callTool({
        name: 'search_memory',
        arguments: {
          query: '零 Embedding 本地检索',
          type: 'project',
        },
      });
      const searchPayload = JSON.parse(
        (searchRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(searchPayload.count).toBe(1);
      expect(searchPayload.hits[0].path).toBe('projects/mdbrain.md');

      // 3. read_memory
      const readRes = await client.callTool({
        name: 'read_memory',
        arguments: { path: 'projects/mdbrain.md' },
      });
      const readText = (readRes.content as Array<{ type: string; text: string }>)[0].text;
      expect(readText).toContain('SQLite FTS5');

      // 4. list_recent
      const recentRes = await client.callTool({
        name: 'list_recent',
        arguments: { days: 7, type: 'project' },
      });
      const recentPayload = JSON.parse(
        (recentRes.content as Array<{ type: string; text: string }>)[0].text,
      );
      expect(recentPayload.count).toBe(1);
      expect(recentPayload.items[0].path).toBe('projects/mdbrain.md');

      // 5. Security: path traversal returns isError
      const badRead = await client.callTool({
        name: 'read_memory',
        arguments: { path: '../../etc/passwd' },
      });
      expect(badRead.isError).toBe(true);
    } finally {
      await client.close();
      await ctx.close();
    }
  });
});
