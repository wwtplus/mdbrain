import type { Command } from 'commander';
import { loadVaultConfig, resolveVaultPath } from '../../core/config.js';
import {
  getScheduleStatus,
  installSchedule,
  uninstallSchedule,
} from '../../core/schedule.js';

export function registerScheduleCommand(program: Command): void {
  const scheduleCmd = program
    .command('schedule')
    .description('Manage local scheduled jobs (macOS launchd / Linux cron)');

  scheduleCmd
    .command('install')
    .description('Install scheduled daily digests')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('--digest-hour <n>', 'Daily digest hour (0-23, default 22)', '22')
    .option('--digest-minute <n>', 'Daily digest minute (0-59, default 30)', '30')
    .option('--interval-hours <n>', 'Run digest every N hours (e.g. 3) instead of once daily')
    .option('--lookback-days <n>', 'Scan last N days on each scheduled run (default 2)', '2')
    .option('--idle-minutes <n>', 'Skip active sessions updated within N minutes (default 15)', '15')
    // Keep the flag for existing scripts. Weekly consolidation is not a CLI command yet.
    .option('--digest-only', 'Only install the digest job (default)', true)
    .option('--dry-run', 'Preview schedule installation without writing files')
    .action(
      (opts: {
        path?: string;
        digestHour?: string;
        digestMinute?: string;
        intervalHours?: string;
        lookbackDays?: string;
        idleMinutes?: string;
        digestOnly?: boolean;
        dryRun?: boolean;
      }) => {
        const vaultPath = resolveVaultPath({ vaultPath: opts.path });
        if (loadVaultConfig(vaultPath).digest?.mode === 'agent') {
          throw new Error('Current Agent mode needs an interactive MCP client. Choose another mode before scheduling.');
        }
        const intervalHours = opts.intervalHours ? Number(opts.intervalHours) : undefined;
        const result = installSchedule({
          vaultPath,
          dryRun: Boolean(opts.dryRun),
          digestOnly: Boolean(opts.digestOnly),
          schedule: {
            digestHour: Number(opts.digestHour ?? 22),
            digestMinute: Number(opts.digestMinute ?? 30),
            ...(intervalHours && intervalHours > 0 ? { digestIntervalHours: intervalHours } : {}),
            digestLookbackDays: Math.max(1, Number(opts.lookbackDays ?? 2) || 2),
            digestIdleMinutes: Math.max(0, Number(opts.idleMinutes ?? 15) || 0),
          },
        });
        console.log(
          `${result.dryRun ? '[DRY RUN] ' : ''}Schedule install (${result.platform}):`,
        );
        for (const action of result.actions) {
          console.log(`  - ${action}`);
        }
      },
    );

  scheduleCmd
    .command('status')
    .description('Show status of installed mdbrain scheduled jobs')
    .action(() => {
      const status = getScheduleStatus();
      console.log(`Schedule status (${status.platform}):`);
      for (const line of status.details) {
        console.log(`  - ${line}`);
      }
    });

  scheduleCmd
    .command('uninstall')
    .description('Remove mdbrain scheduled jobs')
    .option('--dry-run', 'Preview removal without deleting files')
    .action((opts: { dryRun?: boolean }) => {
      const result = uninstallSchedule({ dryRun: Boolean(opts.dryRun) });
      console.log(
        `${result.dryRun ? '[DRY RUN] ' : ''}Schedule uninstall (${result.platform}):`,
      );
      for (const action of result.actions) {
        console.log(`  - ${action}`);
      }
    });
}
