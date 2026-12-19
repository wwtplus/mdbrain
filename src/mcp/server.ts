import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { MemoryIndexDb, openMemoryIndex } from '../core/index-db.js';
import { appendLogEvent } from '../core/logger.js';
import { updateCoreMemoryMap } from '../core/memory-map.js';
import { readMemoryFile, writeMemoryFile } from '../core/vault.js';

const MEMORY_TYPE_ENUM = z.enum(['core', 'daily', 'monthly', 'project', 'note', 'skill']);

export interface MdbrainMcpContext {
  server: McpServer;
  indexDb: MemoryIndexDb;
  close: () => Promise<void>;
}

export function createMdbrainMcpServer(vaultPath: string): MdbrainMcpContext {
  const indexDb = openMemoryIndex(vaultPath);
  const server = new McpServer({
    name: 'mdbrain',
    version: '0.1.0',
  });

  server.tool(
    'search_memory',
    'Full-text search shared local Markdown memory (supports Chinese & English). Use on demand when historical context, decisions, or pitfalls are needed.',
    {
      query: z.string().min(1).describe('Search keywords or phrase'),
      type: MEMORY_TYPE_ENUM.optional().describe('Filter by memory type'),
      project: z.string().optional().describe('Filter by project name'),
      limit: z.number().int().min(1).max(20).optional().describe('Max hits (default 5)'),
    },
    async ({ query, type, project, limit }) => {
      const startedAt = Date.now();
      try {
        const hits = indexDb.search({
          query,
          type,
          project,
          limit: limit ?? 5,
        });
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'ok',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: {
            tool: 'search_memory',
            query: query.slice(0, 120),
            ...(type ? { filterType: type } : {}),
            ...(project ? { project } : {}),
            hitCount: hits.length,
          },
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ query, count: hits.length, hits }, null, 2),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'error',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: { tool: 'search_memory', query: query.slice(0, 120) },
          error: msg,
        });
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `search_memory failed: ${msg}`,
            },
          ],
        };
      }
    },
  );

  server.tool(
    'read_memory',
    'Read a Markdown note from the mdbrain vault by its relative path (e.g. "CORE.md", "daily/2026-12-13.md", "projects/app.md").',
    {
      path: z.string().min(1).describe('Vault-relative path to the Markdown file'),
    },
    async ({ path: relPath }) => {
      const startedAt = Date.now();
      try {
        const doc = readMemoryFile(vaultPath, relPath);
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'ok',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: {
            tool: 'read_memory',
            path: doc.path,
            bytesRead: Buffer.byteLength(doc.raw, 'utf8'),
          },
        });
        return {
          content: [
            {
              type: 'text',
              text: doc.raw,
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'error',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: { tool: 'read_memory', path: relPath.slice(0, 160) },
          error: msg,
        });
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `read_memory failed: ${msg}`,
            },
          ],
        };
      }
    },
  );

  server.tool(
    'write_memory',
    'Create, overwrite, or append a Markdown note in the mdbrain vault and immediately refresh the local FTS5 index.',
    {
      path: z.string().min(1).describe('Vault-relative path (e.g. "projects/my-app.md", "notes/tip.md")'),
      content: z.string().min(1).describe('Markdown content to write or append'),
      mode: z.enum(['overwrite', 'append']).optional().describe('Write mode (default overwrite)'),
      title: z.string().optional().describe('Optional note title for frontmatter'),
      project: z.string().optional().describe('Optional project name for frontmatter'),
      tags: z.array(z.string()).optional().describe('Optional tags for frontmatter'),
    },
    async ({ path: relPath, content, mode, title, project, tags }) => {
      const startedAt = Date.now();
      try {
        const doc = writeMemoryFile(vaultPath, relPath, content, {
          mode: mode ?? 'overwrite',
          title,
          project,
          tags,
        });
        if (doc.path !== 'CORE.md') {
          updateCoreMemoryMap(vaultPath);
        }
        indexDb.syncIndex();
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'ok',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: {
            tool: 'write_memory',
            path: doc.path,
            mode: mode ?? 'overwrite',
            bytesWritten: Buffer.byteLength(content, 'utf8'),
          },
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  status: 'ok',
                  mode: mode ?? 'overwrite',
                  path: doc.path,
                  title: doc.title,
                  type: doc.type,
                  updated: doc.updated,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'error',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: { tool: 'write_memory', path: relPath.slice(0, 160), mode: mode ?? 'overwrite' },
          error: msg,
        });
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `write_memory failed: ${msg}`,
            },
          ],
        };
      }
    },
  );

  server.tool(
    'list_recent',
    'List recent daily digests or recently updated memory notes within the last N days.',
    {
      days: z.number().int().min(1).max(90).optional().describe('Lookback days (default 7)'),
      type: MEMORY_TYPE_ENUM.optional().describe('Filter by memory type (e.g. "daily", "project")'),
      limit: z.number().int().min(1).max(50).optional().describe('Max items (default 15)'),
    },
    async ({ days, type, limit }) => {
      const startedAt = Date.now();
      try {
        const items = indexDb.listRecent({
          days: days ?? 7,
          type,
          limit: limit ?? 15,
        });
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'ok',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: {
            tool: 'list_recent',
            days: days ?? 7,
            ...(type ? { filterType: type } : {}),
            itemCount: items.length,
          },
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ days: days ?? 7, count: items.length, items }, null, 2),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        appendLogEvent(vaultPath, {
          type: 'mcp',
          status: 'error',
          trigger: 'mcp',
          durationMs: Date.now() - startedAt,
          details: { tool: 'list_recent', days: days ?? 7 },
          error: msg,
        });
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `list_recent failed: ${msg}`,
            },
          ],
        };
      }
    },
  );

  return {
    server,
    indexDb,
    close: async () => {
      await server.close();
      indexDb.close();
    },
  };
}

export async function startStdioMcpServer(vaultPath: string): Promise<void> {
  const ctx = createMdbrainMcpServer(vaultPath);
  const transport = new StdioServerTransport();

  const cleanup = () => {
    try {
      ctx.indexDb.close();
    } catch {
      // ignore close errors during shutdown
    }
  };

  process.once('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  await ctx.server.connect(transport);
}
