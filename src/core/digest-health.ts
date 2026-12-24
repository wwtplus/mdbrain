import type { collectActivity } from './activity.js';
import type { MdbrainConfig } from './config.js';
import { computeLogStats, type LogEvent } from './logger.js';
import type { ScheduleStatusResult } from './schedule.js';
import { formatDateYmd } from './vault.js';

type Activity = ReturnType<typeof collectActivity>;

export function outcome(event: LogEvent): 'success' | 'failed' | 'skipped' {
  if (event.status === 'error' || event.details?.mode === 'retry-pending') return 'failed';
  if (event.status === 'skipped' || event.details?.sessionsProcessed === 0) return 'skipped';
  return event.details?.mode === 'llm' || event.details?.mode === 'offline-fallback' ||
    (event.status === 'ok' && Number(event.details?.sessionsProcessed) > 0) ? 'success' : 'skipped';
}

function timing(schedule: ScheduleStatusResult, lastScheduled: string | undefined, now: number) {
  const plan = schedule.plan;
  if (!plan?.matchesVault) return { missed: false };
  const baseline = Math.max(plan.installedAt ?? 0, lastScheduled ? Date.parse(lastScheduled) : 0);
  const interval = (plan.intervalHours ?? 24) * 3600000;
  const missed = baseline > 0 && now - baseline > 2 * interval + 900000;
  if (plan.intervalHours && schedule.platform === 'darwin') {
    if (!baseline || missed) return { missed };
    const cycles = Math.max(1, Math.floor((now - baseline) / interval) + 1);
    return { missed, next: new Date(baseline + cycles * interval).toISOString() };
  }
  const next = new Date(now);
  next.setHours(plan.hour ?? 0, plan.minute, 0, 0);
  if (plan.intervalHours) {
    while (next.getTime() <= now) {
      const hour = next.getHours() + plan.intervalHours;
      next.setHours(hour >= 24 ? 24 : hour);
    }
  } else if (next.getTime() <= now) next.setDate(next.getDate() + 1);
  return { missed, next: next.toISOString() };
}

export function digestHealth(config: MdbrainConfig, events: LogEvent[], schedule: ScheduleStatusResult,
  activity: Activity, now: number) {
  const digests = events.filter(e => e.type === 'digest');
  const lastScheduled = digests.find(e => e.trigger === 'schedule')?.timestamp;
  const mode = config.digest?.mode;
  const automated = Boolean(schedule.plan?.matchesVault && mode !== 'agent');
  const { missed, next } = automated ? timing(schedule, lastScheduled, now) : { missed: false };
  const successes = digests.filter(e => outcome(e) === 'success');
  const last = successes[0];
  // A multi-day pass counts once. An empty date neither hides nor adds a failure.
  const runs = new Map<unknown, boolean>();
  const counts = { success: 0, failed: 0, skipped: 0, processed: 0 };
  for (const e of digests) {
    const result = outcome(e);
    if (formatDateYmd(new Date(e.timestamp)) >= activity.since) {
      counts[result]++;
      if (result === 'success') counts.processed += Number(e.details?.sessionsProcessed ?? 0);
    }
    if (result === 'skipped' || (automated && Date.parse(e.timestamp) < (schedule.plan?.installedAt ?? 0))) continue;
    const id = e.details?.runId ?? e;
    runs.set(id, Boolean(runs.get(id)) || result === 'failed');
  }
  let consecutiveFailures = 0;
  for (const failed of runs.values()) {
    if (!failed) break;
    consecutiveFailures++;
  }
  const { pending } = activity;
  // Do not alert about history that predates the first scheduled lookback.
  const outstanding = pending.count - pending.beforeSchedule;
  const since = pending.oldestCovered ? Math.max(Date.parse(pending.oldestCovered) +
    (schedule.plan?.idleMinutes ?? 0) * 60000, schedule.plan?.installedAt ?? 0) : now;
  const monitor = automated && mode !== 'offline' && Boolean(mode || config.llm);
  let issue: 'failures' | 'backlog' | 'missed' | undefined;
  if (monitor && outstanding) {
    if (consecutiveFailures >= 3) issue = 'failures';
    else if (missed) issue = 'missed';
    else if (now - since >= 86400000) issue = 'backlog';
  }
  function state() {
    if (issue) return issue;
    if (consecutiveFailures && (pending.count || digests[0]?.status === 'error')) return 'retry';
    if (pending.count) return 'pending';
    if (pending.active) return 'active';
    if (activity.incomplete.length) return 'unknown';
    if (!digests.length) return 'never';
    if (outcome(digests[0]) === 'skipped') return 'idle';
    return last ? 'ok' : 'unknown';
  }
  const stats = computeLogStats(successes.filter(e => formatDateYmd(new Date(e.timestamp)) >= activity.since));
  return {
    state: state(), issue, outstanding, automated, missed, next, lastScheduled, consecutiveFailures, counts,
    lastScan: digests[0]?.timestamp, lastOutcome: digests.length ? outcome(digests[0]) : undefined,
    lastSuccess: last && { timestamp: last.timestamp, date: last.details?.date,
      sessions: last.details?.sessionsProcessed, mode: last.details?.mode, provider: last.details?.provider },
    totalProcessed: successes.reduce((n, e) => n + Number(e.details?.sessionsProcessed ?? 0), 0),
    compression: stats.dehydration.runs ? stats.dehydration.avgCompressionRatio : undefined,
  };
}
