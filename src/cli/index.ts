#!/usr/bin/env node
import { checkDigestAlerts } from '../core/digest-alerts.js';
import { resolveVaultPath } from '../core/config.js';
import { registerPeer } from './commands/peer.js';
import { Command } from 'commander';
import { registerSetupCommands } from './commands/setup.js';
import { registerDigestCommand } from './commands/digest.js';
import { registerInitCommand } from './commands/init.js';
import { registerLogsCommand } from './commands/logs.js';
import { registerMcpCommand } from './commands/mcp.js';
import { registerReindexCommand } from './commands/reindex.js';
import { registerScheduleCommand } from './commands/schedule.js';
import { registerStatusCommand } from './commands/status.js';
import { registerSyncCommand } from './commands/sync.js';
import { registerUpdateCommand } from './commands/update.js';
import { VERSION } from '../core/update-install.js';

const program = new Command();

program
  .name('mdbrain')
  .description('One local Markdown brain for all your AI agents — shared memory, daily digests, and evolving skills.')
  .version(VERSION);

registerPeer(program);
registerSetupCommands(program);
registerInitCommand(program);
registerReindexCommand(program);
registerMcpCommand(program);
registerSyncCommand(program);
registerDigestCommand(program);
registerScheduleCommand(program);
registerLogsCommand(program);
registerStatusCommand(program);
registerUpdateCommand(program);
program.hook('postAction', (_, command) => {
  const opts = command.opts();
  if (process.exitCode || process.env.CI || !process.stdout.isTTY || !process.stderr.isTTY ||
      opts.json || opts.dryRun || !['sync', 'logs', 'reindex'].includes(command.name())) return;
  try {
    checkDigestAlerts(resolveVaultPath({ vaultPath: opts.path }), true);
  } catch { /* The command has already finished. */ }
});

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
