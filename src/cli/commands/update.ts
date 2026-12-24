import { Command, Option } from 'commander';
import { Updates, describeUpdate, type UpdateMode } from '../../core/update.js';

export function registerUpdateCommand(program: Command) {
  program
    .command('update')
    .description('Install the latest stable mdbrain-cli from npm, or manage updates')
    .addOption(new Option('--mode <mode>', 'Set the per-user update preference')
      .choices(['auto', 'notify', 'off']).conflicts(['check', 'history', 'rollback']))
    .addOption(new Option('--check', 'Check for a newer stable version without installing')
      .conflicts(['history', 'rollback']))
    .addOption(new Option('--history', 'Show the local update history').conflicts('rollback'))
    .option('--rollback', 'Restore the previous verified version')
    .action(async (opts: { mode?: UpdateMode; check?: boolean; history?: boolean; rollback?: boolean }) => {
      const updates = new Updates();
      if (opts.mode) {
        await updates.setMode(opts.mode);
        console.log('更新偏好已设置为 ' + opts.mode);
        return;
      }
      if (opts.history) {
        const events = updates.history();
        if (!events.length) console.log('暂无版本检查和更新记录。');
        for (const item of events) {
          console.log(new Date(item.at).toLocaleString(), item.trigger, describeUpdate(item), item.channel ?? '');
        }
        return;
      }
      const item = await updates.run(opts.check ? 'check' : opts.rollback ? 'rollback' : 'install');
      if (!item) return;
      if (item.result === 'failed' || item.result === 'check-failed') throw new Error(describeUpdate(item));
      console.log(describeUpdate(item));
    });

  program.hook('postAction', async (_, command) => {
    const opts = command.opts();
    if (process.exitCode || process.env.CI || ['init', 'doctor', 'setup', 'mcp', 'update', 'workbuddy'].includes(command.name()) ||
        (command.name() === 'status' && command.parent === program) ||
        opts.json || opts.dryRun || opts.llm === false) return;
    const scheduled = command.name() === 'digest' && opts.trigger === 'schedule';
    if (!scheduled && !(process.stdout.isTTY && process.stderr.isTTY)) return;
    try {
      await new Updates().run(scheduled ? 'schedule' : 'cli');
    } catch {
      // Maintenance must never change a completed command's output or exit status.
    }
  });
}
