import { randomUUID } from 'node:crypto';
import { appendLogEvent } from '../../core/logger.js';
import { checkDigestAlerts } from '../../core/digest-alerts.js';
import type { Command } from 'commander';
import { loadVaultConfig, resolveVaultPath } from '../../core/config.js';
import { formatDateYmd } from '../../core/vault.js';
import { resolveDateRange, runDigest } from '../../pipeline/digest-runner.js';

export function registerDigestCommand(program: Command): void {
  program
    .command('digest')
    .description('Scan local agent logs & git commits, dehydrate/redact, and update daily/YYYY-MM-DD.md')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('-d, --date <YYYY-MM-DD>', 'Target end date to digest (default: today)')
    .option('--lookback-days <n>', 'Number of consecutive days ending at --date to scan (default: 1)', '1')
    .option('--idle-minutes <n>', 'Skip active sessions updated within the last N minutes (default: 0)', '0')
    .option('--dry-run', 'Preview dehydrated & redacted text locally without calling LLM or writing files')
    .option('--force', 'Ignore processed watermarks and regenerate the daily digest')
    .option('--no-llm', 'Generate a local deterministic summary without calling any LLM')
    .option('--trigger <source>', 'Event trigger source (manual | schedule)', 'manual')
    .option('--repo <paths...>', 'Additional Git repository paths to include')
    .action(
      async (opts: {
        path?: string;
        date?: string;
        lookbackDays?: string;
        idleMinutes?: string;
        dryRun?: boolean;
        force?: boolean;
        llm?: boolean;
        trigger?: string;
        repo?: string[];
      }) => {
        const vaultPath = resolveVaultPath({ vaultPath: opts.path });
        if (opts.trigger === 'schedule' && !opts.dryRun && opts.llm !== false &&
            loadVaultConfig(vaultPath).digest?.mode === 'agent') {
          console.log('Scheduled digest paused in current Agent mode.');
          return;
        }
        const endDate = opts.date ?? formatDateYmd(new Date());
        const lookbackDays = Math.max(1, Number(opts.lookbackDays ?? 1) || 1);
        const idleMinutes = Math.max(0, Number(opts.idleMinutes ?? 0) || 0);
        const dates = resolveDateRange(endDate, lookbackDays);

        const runId = randomUUID();
        const trigger = opts.trigger === 'schedule' ? 'schedule' : 'manual';
        let date = endDate;
        try {
          for (const targetDate of dates) {
            date = targetDate;
            const result = await runDigest({
              vaultPath,
              date: targetDate,
              dryRun: Boolean(opts.dryRun),
              force: Boolean(opts.force),
              noLlm: opts.llm === false,
              idleMinutes,
              trigger, runId,
              gitRepos: opts.repo,
            });

            for (const w of result.warnings) {
              console.warn(`[warn] ${w}`);
            }

            if (result.skipped) {
              const activeNote =
                result.skippedActiveSessions > 0
                  ? `, deferred active: ${result.skippedActiveSessions}`
                  : '';
              console.log(
                `No new idle sessions for ${result.date} (checked: ${result.sourcesChecked.join(', ') || 'none'}, total found: ${result.totalSessionsFound}${activeNote}).`,
              );
              continue;
            }

            const pct = Math.round(result.compressionRatio * 100);
            console.log(
              `${result.dryRun ? '[DRY RUN] ' : ''}Digest for ${result.date} — ${result.newOrUpdatedSessions} session(s) from [${result.sourcesChecked.join(', ')}]`,
            );
            console.log(
              `  Dehydration: ${result.rawChars} -> ${result.dehydratedChars} chars (${pct}% reduced), redactions: ${result.redactionCount}`,
            );

            if (result.dryRun) {
              console.log('\n--- Dehydrated & Redacted Preview ---\n');
              console.log(result.previewText);
              continue;
            }

            console.log(
              `  Mode: ${result.usedLlm ? `LLM (${result.llmProvider})` : result.failure ? 'local preview (retry pending)' : 'local offline fallback'}`,
            );
            if (result.usage) {
              const r = result.usage.reasoningTokens ? ` (reasoning: ${result.usage.reasoningTokens})` : '';
              console.log(
                `  Tokens: in=${result.usage.inputTokens}, out=${result.usage.outputTokens}${r}, total=${result.usage.totalTokens} | ${(result.durationMs / 1000).toFixed(1)}s`,
              );
            }
            console.log(`  Written: ${result.dailyPath}`);
          }
        } catch (err) {
          if (!opts.dryRun && opts.llm !== false && loadVaultConfig(vaultPath).digest?.mode !== 'agent') {
            appendLogEvent(vaultPath, { type: 'digest', trigger, status: 'error', details: { date, runId } });
          }
          throw err;
        } finally {
          const interactive = Boolean(process.stdout.isTTY && process.stderr.isTTY);
          if (!opts.dryRun && opts.llm !== false && (trigger === 'schedule' || interactive)) {
            checkDigestAlerts(vaultPath, interactive);
          }
        }
      },
    );
}
