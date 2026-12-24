import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectActivity } from './activity.js';
import { getInternalDir, loadVaultConfig } from './config.js';
import { digestHealth } from './digest-health.js';
import { readLogEvents } from './logger.js';
import { notifyDesktop } from './notifications.js';
import { getScheduleStatus } from './schedule.js';
import { formatDateYmd } from './vault.js';

const messages = {
  failures: '日报连续整理失败，仍有记录待处理。运行 mdbrain status --test 检查模型。',
  backlog: '有记录已等待整理超过 24 小时。运行 mdbrain status 查看补跑日期。',
  missed: '定时整理已错过多个周期，仍有记录待处理。运行 mdbrain schedule status 检查任务。',
  recovered: '日报已恢复整理，定时任务的积压已清空。',
};
type Issue = keyof typeof messages;
interface Alerts {
  sent: Partial<Record<Issue, string>>;
  active?: number;
  pending?: Issue;
}

export function deliverDigestAlert(root: string, health: ReturnType<typeof digestHealth>,
  options: { now: number; interactive: boolean; notify?: typeof notifyDesktop; print?: (s: string) => void }) {
  const file = path.join(getInternalDir(root), 'digest-alerts.json');
  const lock = file + '.lock';
  const { now, interactive } = options;
  const today = formatDateYmd(new Date(now));
  try {
    if (fs.existsSync(lock) && now - fs.statSync(lock).mtimeMs > 60000) fs.unlinkSync(lock);
    fs.writeFileSync(lock, '', { flag: 'wx' });
  } catch { return; }
  try {
    const state: Alerts = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { sent: {} };
    const previous = JSON.stringify(state);
    const recovered = state.active && health.lastSuccess && Date.parse(health.lastSuccess.timestamp) > state.active &&
      !health.outstanding && !health.consecutiveFailures && !health.missed;
    const issue = health.issue ?? (recovered ? 'recovered' : undefined);
    if (issue === 'recovered') delete state.active;
    if (health.issue) state.active ??= now;
    if (state.pending && state.pending !== issue && (health.issue || state.pending !== 'recovered')) delete state.pending;
    if (issue && state.sent[issue] !== today) {
      state.sent[issue] = today;
      state.pending = (options.notify ?? notifyDesktop)(messages[issue]) ? undefined : issue;
    }
    if (state.pending && interactive && Object.hasOwn(messages, state.pending)) {
      (options.print ?? console.error)('[mdbrain] ' + messages[state.pending]);
      delete state.pending;
    }
    if (previous === JSON.stringify(state)) return;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { /* A failed notification must not interrupt the command. */ }
  finally { try { fs.unlinkSync(lock); } catch { /* best effort */ } }
}

export function checkDigestAlerts(root: string, interactive: boolean,
  report?: { digest: ReturnType<typeof digestHealth>; activity: ReturnType<typeof collectActivity> }) {
  try {
    if (process.env.CI || !fs.existsSync(path.join(root, 'CORE.md'))) return;
    const config = loadVaultConfig(root);
    const mode = config.digest?.mode;
    if (config.digest?.notifications === false || mode === 'agent' || mode === 'offline' || (!mode && !config.llm)) return;
    const now = Date.now();
    let health = report?.digest;
    if (report && (report.activity.days !== 7 || report.activity.incomplete.length)) return;
    if (!health) {
      const schedule = getScheduleStatus({ vaultPath: root });
      if (!schedule.plan?.matchesVault) return;
      const activity = collectActivity(config, { days: 7, now, homeDir: os.homedir(), plan: schedule.plan });
      if (activity.incomplete.length) return;
      health = digestHealth(config, readLogEvents(root), schedule, activity, now);
    }
    if (!health.automated || (!health.issue && !fs.existsSync(path.join(getInternalDir(root), 'digest-alerts.json')))) return;
    deliverDigestAlert(root, health, { now, interactive });
  } catch { /* best effort */ }
}
