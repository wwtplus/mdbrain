import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import { startStdioMcpServer } from '../../mcp/server.js';

export function registerMcpCommand(program: Command): void {
  program
    .command('mcp')
    .description('Start the local stdio MCP server for AI agents')
    .option('-p, --path <dir>', 'Vault directory path')
    .action(async (opts: { path?: string }) => {
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      await startStdioMcpServer(vaultPath);
    });
}
