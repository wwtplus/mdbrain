import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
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
