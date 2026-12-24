import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupFileBeforeModify, buildBackupPath } from './symlink.js';

export type SchedulePlatform = 'darwin' | 'linux';

export interface ScheduleConfig {
  digestHour: number;
  digestMinute: number;
  digestIntervalHours?: number; // When set (e.g. 3), runs every N hours instead of once daily
  digestLookbackDays: number;
  digestIdleMinutes: number;
  consolidateWeekday: number; // 0 = Sunday
  consolidateHour: number;
  consolidateMinute: number;
}

export interface ScheduleInstallOptions {
  vaultPath: string;
  command?: string;
  nodePath?: string;
  platform?: SchedulePlatform;
  homeDir?: string;
  dryRun?: boolean;
  load?: boolean;
  digestOnly?: boolean;
  schedule?: Partial<ScheduleConfig>;
}

export interface DigestPlan {
  matchesVault: boolean;
  lookbackDays: number;
  idleMinutes: number;
  intervalHours?: number;
  hour?: number;
  minute: number;
  installedAt?: number;
}

export interface ScheduleStatusResult {
  plan?: DigestPlan;
  platform: SchedulePlatform;
  digestInstalled: boolean;
  consolidateInstalled: boolean;
  details: string[];
}

export interface ScheduleActionResult {
  platform: SchedulePlatform;
  dryRun: boolean;
  actions: string[];
}

export const DIGEST_LABEL = 'com.mdbrain.digest';
export const CONSOLIDATE_LABEL = 'com.mdbrain.consolidate';
const CRON_BEGIN = '# BEGIN mdbrain';
const CRON_END = '# END mdbrain';

const DEFAULT_SCHEDULE: ScheduleConfig = {
  digestHour: 22,
  digestMinute: 30,
  digestLookbackDays: 2,
  digestIdleMinutes: 15,
  consolidateWeekday: 0,
  consolidateHour: 23,
  consolidateMinute: 0,
};

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildLaunchdPlist(params: {
  label: string;
  programArgs: string[];
  hour?: number;
  minute?: number;
  weekday?: number;
  intervalSeconds?: number;
  logPath: string;
  envPath?: string;
}): string {
  const argsXml = params.programArgs
    .map((a) => `    <string>${xmlEscape(a)}</string>`)
    .join('\n');

  const weekdayXml =
    params.weekday !== undefined
      ? `    <key>Weekday</key>\n    <integer>${params.weekday}</integer>\n`
      : '';

  const envXml = params.envPath
    ? `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>PATH</key>\n    <string>${xmlEscape(params.envPath)}</string>\n  </dict>\n`
    : '';

  const triggerXml =
    params.intervalSeconds !== undefined
      ? `  <key>StartInterval</key>\n  <integer>${params.intervalSeconds}</integer>`
      : `  <key>StartCalendarInterval</key>\n  <dict>\n${weekdayXml}    <key>Hour</key>\n    <integer>${params.hour ?? 22}</integer>\n    <key>Minute</key>\n    <integer>${params.minute ?? 30}</integer>\n  </dict>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(params.label)}</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
${envXml}${triggerXml}
  <key>StandardOutPath</key>
  <string>${xmlEscape(params.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(params.logPath)}</string>
</dict>
</plist>
`;
}

function cronArgument(value: string) {
  if (/[\r\n%]/.test(value)) throw new Error('Unsupported cron path.');
  if (/^[a-zA-Z0-9_./-]+$/.test(value)) return value;
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function buildCrontabBlock(params: {
  nodePath?: string;
  command: string;
  vaultPath: string;
  schedule: ScheduleConfig;
  digestOnly?: boolean;
}): string {
  const { vaultPath, schedule } = params;
  const command = params.nodePath ? cronArgument(params.nodePath) + ' ' + cronArgument(params.command)
    : cronArgument(params.command);
  const escapedVault = cronArgument(vaultPath);
  const digestTiming = schedule.digestIntervalHours
    ? `0 */${Math.max(1, Math.min(24, Math.floor(schedule.digestIntervalHours)))} * * *`
    : `${schedule.digestMinute} ${schedule.digestHour} * * *`;
  const lines = [
    CRON_BEGIN,
    '# mdbrain installed ' + Date.now(),
    `${digestTiming} ${command} digest --path ${escapedVault} --trigger schedule --lookback-days ${schedule.digestLookbackDays} --idle-minutes ${schedule.digestIdleMinutes}`,
  ];
  if (!params.digestOnly) {
    lines.push(`${schedule.consolidateMinute} ${schedule.consolidateHour} * * ${schedule.consolidateWeekday} ${command} consolidate --path ${escapedVault}`);
  }
  return [...lines, CRON_END].join('\n');
}

export function mergeCrontabContent(existing: string, block: string | null): string {
  const blockRe = new RegExp(`${CRON_BEGIN}[\\s\\S]*?${CRON_END}\\r?\\n?`, 'g');
  const stripped = existing.replace(blockRe, '').trimEnd();
  if (!block) {
    return stripped ? `${stripped}\n` : '';
  }
  return stripped ? `${stripped}\n\n${block}\n` : `${block}\n`;
}

function resolvePlatform(explicit?: SchedulePlatform): SchedulePlatform {
  if (explicit) return explicit;
  return process.platform === 'darwin' ? 'darwin' : 'linux';
}

function getLaunchAgentsDir(homeDir = os.homedir()): string {
  return path.join(homeDir, 'Library', 'LaunchAgents');
}

function resolveCommandBinary(command: string): string {
  if (path.isAbsolute(command)) {
    return command;
  }
  try {
    const resolved = execFileSync('which', [command], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (resolved) return resolved;
  } catch {
    // fallback to raw command name
  }
  return command;
}

export function installSchedule(options: ScheduleInstallOptions): ScheduleActionResult {
  const platform = resolvePlatform(options.platform);
  const homeDir = options.homeDir ?? os.homedir();
  const vaultPath = path.resolve(options.vaultPath);
  const command = resolveCommandBinary(options.command ?? 'mdbrain');
  const launchArgs = options.nodePath ? [options.nodePath, command] : [command];
  const dryRun = options.dryRun ?? false;
  const digestOnly = options.digestOnly ?? false;
  const schedule: ScheduleConfig = { ...DEFAULT_SCHEDULE, ...options.schedule };
  const actions: string[] = [];

  if (platform === 'darwin') {
    const launchDir = getLaunchAgentsDir(homeDir);
    const logDir = path.join(vaultPath, '.mdbrain', 'logs');
    const digestPlistPath = path.join(launchDir, `${DIGEST_LABEL}.plist`);
    const consolidatePlistPath = path.join(launchDir, `${CONSOLIDATE_LABEL}.plist`);
    const envPath = process.env.PATH || '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin';

    const digestPlist = buildLaunchdPlist({
      label: DIGEST_LABEL,
      programArgs: [
        ...launchArgs,
        'digest',
        '--path',
        vaultPath,
        '--trigger',
        'schedule',
        '--lookback-days',
        String(schedule.digestLookbackDays),
        '--idle-minutes',
        String(schedule.digestIdleMinutes),
      ],
      hour: schedule.digestHour,
      minute: schedule.digestMinute,
      intervalSeconds: schedule.digestIntervalHours
        ? Math.max(1, Math.floor(schedule.digestIntervalHours)) * 3600
        : undefined,
      logPath: path.join(logDir, 'digest.log'),
      envPath,
    });

    const consolidatePlist = buildLaunchdPlist({
      label: CONSOLIDATE_LABEL,
      programArgs: [...launchArgs, 'consolidate', '--path', vaultPath],
      weekday: schedule.consolidateWeekday,
      hour: schedule.consolidateHour,
      minute: schedule.consolidateMinute,
      logPath: path.join(logDir, 'consolidate.log'),
      envPath,
    });

    const targets: Array<readonly [string, string]> = digestOnly
      ? [[digestPlistPath, digestPlist]]
      : [
          [digestPlistPath, digestPlist],
          [consolidatePlistPath, consolidatePlist],
        ];

    for (const [plistPath, content] of targets) {
      const backup = backupFileBeforeModify(plistPath, { dryRun });
      if (backup) {
        actions.push(`${dryRun ? 'would backup' : 'backed up'} ${plistPath} -> ${backup}`);
      }
      if (!dryRun) {
        fs.mkdirSync(launchDir, { recursive: true });
        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(plistPath, content, 'utf8');
        if (options.load !== false) {
          try {
            execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
          } catch {
            // ignore if not loaded
          }
          try {
            execFileSync('launchctl', ['load', plistPath], { stdio: 'ignore' });
          } catch {
            actions.push(`warning: launchctl load failed for ${plistPath}`);
          }
        }
      }
      actions.push(`${dryRun ? 'would write' : 'installed'} ${plistPath}`);
    }

    return { platform, dryRun, actions };
  }

  // Linux crontab
  const block = buildCrontabBlock({ command, vaultPath, schedule, digestOnly, nodePath: options.nodePath });
  let existing = '';
  try {
    existing = execFileSync('crontab', ['-l'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const failure = err as { status?: number; stderr?: string };
    if (!dryRun && !(failure.status === 1 && /no crontab for/i.test(failure.stderr ?? ''))) {
      throw new Error('Cannot read the existing crontab. No tasks changed.');
    }
  }
  const next = mergeCrontabContent(existing, block);

  if (dryRun) {
    actions.push(`would update crontab with:\n${block}`);
    return { platform, dryRun, actions };
  }

  if (existing) {
    const dir = path.join(homeDir, '.local', 'state', 'mdbrain');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const backup = buildBackupPath(path.join(dir, 'crontab'));
    fs.writeFileSync(backup, existing, { mode: 0o600, flag: 'wx' });
    actions.push('backed up crontab -> ' + backup);
  }
  execFileSync('crontab', ['-'], { input: next, encoding: 'utf8', stdio: 'pipe' });
  actions.push('installed mdbrain entries into user crontab');
  return { platform, dryRun, actions };
}

export function uninstallSchedule(options?: {
  platform?: SchedulePlatform;
  homeDir?: string;
  dryRun?: boolean;
  load?: boolean;
}): ScheduleActionResult {
  const platform = resolvePlatform(options?.platform);
  const homeDir = options?.homeDir ?? os.homedir();
  const dryRun = options?.dryRun ?? false;
  const actions: string[] = [];

  if (platform === 'darwin') {
    const launchDir = getLaunchAgentsDir(homeDir);
    for (const label of [DIGEST_LABEL, CONSOLIDATE_LABEL]) {
      const plistPath = path.join(launchDir, `${label}.plist`);
      if (!fs.existsSync(plistPath)) {
        actions.push(`not installed: ${plistPath}`);
        continue;
      }
      if (!dryRun) {
        if (options?.load !== false) {
          try {
            execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
          } catch {
            // ignore
          }
        }
        fs.unlinkSync(plistPath);
      }
      actions.push(`${dryRun ? 'would remove' : 'removed'} ${plistPath}`);
    }
    return { platform, dryRun, actions };
  }

  let existing = '';
  try {
    existing = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    actions.push('no crontab found');
    return { platform, dryRun, actions };
  }

  if (!existing.includes(CRON_BEGIN)) {
    actions.push('mdbrain entries not found in crontab');
    return { platform, dryRun, actions };
  }

  const next = mergeCrontabContent(existing, null);
  if (!dryRun) {
    execFileSync('crontab', ['-'], { input: next, encoding: 'utf8' });
  }
  actions.push(`${dryRun ? 'would remove' : 'removed'} mdbrain entries from crontab`);
  return { platform, dryRun, actions };
}

// Recognize only schedules written by mdbrain. Never guess another vault's cadence.
export function parseDigestPlan(raw: string, platform: SchedulePlatform, root: string,
  installedAt?: number): DigestPlan | undefined {
  let hour: number | undefined;
  let intervalHours: number | undefined;
  let minute = 0;
  let lookbackDays: number;
  let idleMinutes: number;
  let matchesVault: boolean;
  if (platform === 'darwin') {
    const args = Array.from((raw.match(/<array>([\s\S]*?)<\/array>/)?.[1] ?? '')
      .matchAll(/<string>(.*?)<\/string>/g), m => m[1]);
    const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
    const integer = (key: string) => Number(raw.match(new RegExp(
      '<key>' + key + '</key>\\s*<integer>([0-9]+)</integer>'))?.[1]);
    if (!value('--path')) return;
    matchesVault = value('--path') === xmlEscape(root);
    lookbackDays = Number(value('--lookback-days'));
    idleMinutes = Number(value('--idle-minutes'));
    if (integer('StartInterval')) intervalHours = integer('StartInterval') / 3600;
    else { hour = integer('Hour'); minute = integer('Minute'); }
  } else {
    const block = raw.split(CRON_BEGIN)[1]?.split(CRON_END)[0];
    const match = block?.match(/^(\d+) (\*\/)?(\d+) \* \* \* .+ digest --path (.+) --trigger schedule --lookback-days (\d+) --idle-minutes (\d+)$/m);
    if (!match) return;
    installedAt = Number(block?.match(/^# mdbrain installed (\d+)$/m)?.[1]) || undefined;
    matchesVault = match[4] === JSON.stringify(root) || (!/[\r\n%]/.test(root) && match[4] === cronArgument(root));
    minute = Number(match[1]);
    if (match[2]) intervalHours = Number(match[3]);
    else hour = Number(match[3]);
    lookbackDays = Number(match[5]);
    idleMinutes = Number(match[6]);
  }
  if (!(lookbackDays >= 1 && idleMinutes >= 0 && minute >= 0 && minute < 60 &&
    (intervalHours ? intervalHours > 0 : hour !== undefined && hour >= 0 && hour < 24))) return;
  return { matchesVault, lookbackDays: Math.min(30, lookbackDays), idleMinutes, intervalHours, hour, minute, installedAt };
}

export function getScheduleStatus(options?: {
  vaultPath?: string;
  platform?: SchedulePlatform;
  homeDir?: string;
}): ScheduleStatusResult {
  const platform = resolvePlatform(options?.platform);
  const homeDir = options?.homeDir ?? os.homedir();

  if (platform === 'darwin') {
    const launchDir = getLaunchAgentsDir(homeDir);
    const digestPath = path.join(launchDir, `${DIGEST_LABEL}.plist`);
    const consolidatePath = path.join(launchDir, `${CONSOLIDATE_LABEL}.plist`);
    const digestInstalled = fs.existsSync(digestPath);
    let plan: DigestPlan | undefined;
    if (options?.vaultPath && digestInstalled) {
      try {
        plan = parseDigestPlan(fs.readFileSync(digestPath, 'utf8'), platform, options.vaultPath,
          fs.statSync(digestPath).mtimeMs);
      } catch { /* Unknown schedule. */ }
    }
    const consolidateInstalled = fs.existsSync(consolidatePath);
    return {
      platform, plan,
      digestInstalled,
      consolidateInstalled,
      details: [
        `digest (${DIGEST_LABEL}): ${digestInstalled ? digestPath : 'not installed'}`,
        `consolidate (${CONSOLIDATE_LABEL}): ${consolidateInstalled ? consolidatePath : 'not installed'}`,
      ],
    };
  }

  let existing = '';
  try {
    existing = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    existing = '';
  }

  const digestInstalled = existing.includes(CRON_BEGIN) && existing.includes(' digest ');
  const consolidateInstalled = existing.includes(CRON_BEGIN) && existing.includes(' consolidate ');
  return {
    platform,
    plan: options?.vaultPath ? parseDigestPlan(existing, platform, options.vaultPath) : undefined,
    digestInstalled,
    consolidateInstalled,
    details: [
      `digest (cron): ${digestInstalled ? 'installed' : 'not installed'}`,
      `consolidate (cron): ${consolidateInstalled ? 'installed' : 'not installed'}`,
    ],
  };
}
