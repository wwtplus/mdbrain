import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupFileBeforeModify } from './symlink.js';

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
  platform?: SchedulePlatform;
  homeDir?: string;
  dryRun?: boolean;
  load?: boolean;
  digestOnly?: boolean;
  schedule?: Partial<ScheduleConfig>;
}

export interface ScheduleStatusResult {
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

export function buildCrontabBlock(params: {
  command: string;
  vaultPath: string;
  schedule: ScheduleConfig;
  digestOnly?: boolean;
}): string {
  const { command, vaultPath, schedule } = params;
  const escapedVault = JSON.stringify(vaultPath);
  const digestTiming = schedule.digestIntervalHours
    ? `0 */${Math.max(1, Math.min(24, Math.floor(schedule.digestIntervalHours)))} * * *`
    : `${schedule.digestMinute} ${schedule.digestHour} * * *`;
  const lines = [
    CRON_BEGIN,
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
        command,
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
      programArgs: [command, 'consolidate', '--path', vaultPath],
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
  const block = buildCrontabBlock({ command, vaultPath, schedule, digestOnly });
  let existing = '';
  try {
    existing = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    existing = '';
  }
  const next = mergeCrontabContent(existing, block);

  if (dryRun) {
    actions.push(`would update crontab with:\n${block}`);
    return { platform, dryRun, actions };
  }

  execFileSync('crontab', ['-'], { input: next, encoding: 'utf8' });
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

export function getScheduleStatus(options?: {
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
    const consolidateInstalled = fs.existsSync(consolidatePath);
    return {
      platform,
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
    digestInstalled,
    consolidateInstalled,
    details: [
      `digest (cron): ${digestInstalled ? 'installed' : 'not installed'}`,
      `consolidate (cron): ${consolidateInstalled ? 'installed' : 'not installed'}`,
    ],
  };
}
