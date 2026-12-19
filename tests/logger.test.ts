import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { LogAdapter, UnifiedSession } from '../src/adapters/types.js';
import {
  appendLogEvent,
  computeLogStats,
  pruneOldEventLogs,
  readLogEvents,
} from '../src/core/logger.js';
import { initVault } from '../src/core/vault.js';
import { createMdbrainMcpServer } from '../src/mcp/server.js';
import { runDigest } from '../src/pipeline/digest-runner.js';

const tempDirs: string[] = [];

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-logger-'));
  tempDirs.push(dir);
  initVault(dir, { initGit: false, updateGlobalRc: false });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('structured monthly logger & stats', () => {
  it('shards events by month, filters by type/errors, aggregates stats, and prunes old shards', () => {
    const vault = makeVault();

    appendLogEvent(vault, {
      timestamp: '2026-04-10T10:00:00.000Z',
      type: 'digest',
      status: 'ok',
      trigger: 'schedule',
      durationMs: 2500,
      details: {
        date: '2026-04-10',
        provider: 'openai',
        model: 'MiniMax-M4',
        rawChars: 10000,
        dehydratedChars: 2000,
        compressionRatio: 0.8,
        redactionCount: 2,
      },
      usage: {
        inputTokens: 1500,
        outputTokens: 300,
        reasoningTokens: 400,
        totalTokens: 2200,
      },
    });

    appendLogEvent(vault, {
      timestamp: '2026-12-19T01:00:00.000Z',
      type: 'mcp',
      status: 'ok',
      trigger: 'mcp',
      durationMs: 12,
      details: { tool: 'search_memory', query: '鉴权', hitCount: 0 },
    });

    appendLogEvent(vault, {
      timestamp: '2026-12-19T01:05:00.000Z',
      type: 'digest',
      status: 'warn',
      trigger: 'manual',
      durationMs: 500,
      details: { date: '2026-12-19', mode: 'offline-fallback' },
      warnings: ['LLM timeout'],
    });

    const decEvents = readLogEvents(vault, { month: '2026-12' });
    expect(decEvents).toHaveLength(2);
    expect(decEvents[0].type).toBe('digest');

    const errorEvents = readLogEvents(vault, { errorsOnly: true });
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0].warnings).toEqual(['LLM timeout']);

    const allEvents = readLogEvents(vault);
    const stats = computeLogStats(allEvents);
    expect(stats.totalEvents).toBe(3);
    expect(stats.warnCount).toBe(1);
    expect(stats.llm.calls).toBe(1);
    expect(stats.llm.totalTokens).toBe(2200);
    expect(stats.llm.reasoningTokens).toBe(400);
    expect(stats.llm.byModel['openai/MiniMax-M4'].totalTokens).toBe(2200);
    expect(stats.dehydration.totalRedactions).toBe(2);
    expect(stats.mcp.searchCalls).toBe(1);
    expect(stats.mcp.zeroHitSearches).toBe(1);

    const pruned = pruneOldEventLogs(vault, 6, new Date('2026-12-19T00:00:00.000Z'));
    expect(pruned).toHaveLength(1);
    expect(pruned[0]).toContain('events-2026-04.jsonl');
    expect(readLogEvents(vault)).toHaveLength(2);
  });

  it('records digest token usage and MCP tool audits without leaking raw note contents', async () => {
    const vault = makeVault();

    const mockAdapter: LogAdapter = {
      id: 'codex',
      displayName: 'Codex',
      detect: () => true,
      collect: (): UnifiedSession[] => [
        {
          id: 'codex:log-test',
          source: 'codex',
          sourceLabel: 'Codex',
          project: 'mdbrain',
          startedAt: '2026-12-19T00:10:00.000Z',
          updatedAt: '2026-12-19T00:20:00.000Z',
          watermark: 'wm1',
          turns: [{ role: 'user', text: '测试日志记录' }],
        },
      ],
    };

    const digestRes = await runDigest({
      vaultPath: vault,
      date: '2026-12-19',
      trigger: 'schedule',
      adapters: [mockAdapter],
      llmOverride: { provider: 'openai', model: 'MiniMax-M4', apiKey: 'test-key' },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: '## 完成事项\n- 完成日志测试' } }],
            usage: {
              prompt_tokens: 500,
              completion_tokens: 120,
              total_tokens: 620,
              completion_tokens_details: { reasoning_tokens: 80 },
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });

    expect(digestRes.usage?.totalTokens).toBe(620);
    expect(digestRes.usage?.reasoningTokens).toBe(80);

    // Exercise MCP server tools to verify audit log entries
    const ctx = createMdbrainMcpServer(vault);
    const client = new Client({ name: 'audit-test', version: '0.2.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await ctx.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      await client.callTool({
        name: 'write_memory',
        arguments: {
          path: 'notes/secret-body-check.md',
          content: 'TOP_SECRET_NOTE_BODY_SHOULD_NOT_APPEAR_IN_LOGS',
        },
      });
      await client.callTool({
        name: 'search_memory',
        arguments: { query: '日志测试' },
      });
    } finally {
      await client.close();
      await ctx.close();
    }

    const events = readLogEvents(vault);
    const digestEvent = events.find((e) => e.type === 'digest')!;
    expect(digestEvent.trigger).toBe('schedule');
    expect(digestEvent.usage?.totalTokens).toBe(620);

    const mcpEvents = events.filter((e) => e.type === 'mcp');
    expect(mcpEvents).toHaveLength(2);

    // Privacy invariant: raw note body must never appear in log JSONL
    const rawLogFiles = fs
      .readdirSync(path.join(vault, '.mdbrain', 'logs'))
      .map((f) => fs.readFileSync(path.join(vault, '.mdbrain', 'logs', f), 'utf8'))
      .join('\n');
    expect(rawLogFiles).not.toContain('TOP_SECRET_NOTE_BODY_SHOULD_NOT_APPEAR_IN_LOGS');
  });
});
