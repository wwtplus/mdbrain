#!/usr/bin/env node
import { Command } from 'commander';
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

registerInitCommand(program);
registerReindexCommand(program);
registerMcpCommand(program);
registerSyncCommand(program);
registerDigestCommand(program);
registerScheduleCommand(program);
registerLogsCommand(program);
registerStatusCommand(program);
registerUpdateCommand(program);

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
