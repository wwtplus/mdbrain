import { getDefaultAdapters } from '../adapters/registry.js';
import { gitAdapter } from '../adapters/git.js';
import type { LogAdapter, UnifiedSession } from '../adapters/types.js';
import { loadDigestState, resolveDateRange } from '../pipeline/digest-runner.js';
import { DIGEST_MARKER } from '../pipeline/cli-provider.js';
import type { MdbrainConfig } from './config.js';
import type { DigestPlan } from './schedule.js';
import { formatDateYmd } from './vault.js';
import type { AgentId } from './sync.js';

export interface ActivityOptions {
  homeDir: string;
  now: number;
  days: number;
  plan?: DigestPlan;
  adapters?: LogAdapter[];
}

// Claude and Codex use the latest timestamp and number of turns as their daily
// watermark. Read their large JSONL files once for the whole reporting period.
function groupTurns(session: UnifiedSession, dates: string[]) {
  const days = new Map<string, { count: number; updatedAt: string; internal: boolean }>();
  for (const turn of session.turns) {
    const keys = turn.timestamp ? [formatDateYmd(new Date(turn.timestamp))] : dates;
    for (const key of keys) {
      const day = days.get(key) ?? { count: 0, updatedAt: '', internal: false };
      day.count++;
      if (turn.timestamp && turn.timestamp > day.updatedAt) day.updatedAt = turn.timestamp;
      if (turn.role === 'user' && turn.text.trimStart().startsWith(DIGEST_MARKER)) day.internal = true;
      days.set(key, day);
    }
  }
  return days;
}

export function collectActivity(config: MdbrainConfig, options: ActivityOptions) {
  const { homeDir, now, plan, days } = options;
  const dates = resolveDateRange(formatDateYmd(new Date(now)), days);
  const firstScheduled = plan ? resolveDateRange(dates.at(-1)!, plan.lookbackDays)[0] : undefined;
  const firstCovered = plan?.installedAt
    ? resolveDateRange(formatDateYmd(new Date(plan.installedAt)), plan.lookbackDays)[0] : dates[0];
  const marks = loadDigestState(config.vaultPath).watermarks;
  const sources = new Map<AgentId, { ids: Set<string>; last?: string }>();
  const repos = new Map(dates.map(date => [date, new Set(config.digest?.gitRepos)]));
  const incomplete = new Set<string>();
  const pending = { count: 0, beforeSchedule: 0, active: 0, git: 0, outsideSchedule: 0, oldest: undefined as string | undefined,
    firstDate: undefined as string | undefined, oldestCovered: undefined as string | undefined };
  function record(s: UnifiedSession, date: string, updatedAt = s.updatedAt, watermark = s.watermark) {
    if (s.source !== 'git') {
      const entry = sources.get(s.source) ?? { ids: new Set<string>(), last: undefined };
      entry.ids.add(s.id);
      if (!entry.last || Date.parse(entry.last) < Date.parse(updatedAt)) entry.last = updatedAt;
      sources.set(s.source, entry);
      if (s.cwd) repos.get(date)?.add(s.cwd);
    }
    if (marks[date]?.[s.id] === watermark) return;
    if (plan && s.source !== 'git' && Date.parse(updatedAt) > now - plan.idleMinutes * 60000) {
      pending.active++;
      return;
    }
    pending.count++;
    if (s.source === 'git') pending.git++;
    if (firstScheduled && date < firstScheduled) pending.outsideSchedule++;
    if (date < firstCovered) pending.beforeSchedule++;
    else if (!pending.oldestCovered || Date.parse(updatedAt) < Date.parse(pending.oldestCovered)) {
      pending.oldestCovered = updatedAt;
    }
    if (!pending.firstDate || date < pending.firstDate) pending.firstDate = date;
    if (!pending.oldest || Date.parse(updatedAt) < Date.parse(pending.oldest)) pending.oldest = updatedAt;
  }
  for (const adapter of options.adapters ?? getDefaultAdapters()) {
    if (adapter.id === 'workbuddy' && config.agents.workbuddy === false) continue;
    try {
      if (!adapter.detect(homeDir)) continue;
      if (adapter.collectRange) {
        for (const s of adapter.collectRange({ date: dates[0], homeDir }, dates.at(-1)!)) {
          for (const [date, day] of groupTurns(s, dates)) {
            if (day.internal) continue;
            const last = day.updatedAt || s.updatedAt;
            record(s, date, last, last + ':' + day.count);
          }
        }
      } else {
        for (const date of dates) {
          for (const s of adapter.collect({ date, homeDir })) {
            if (!s.turns.some(t => t.role === 'user' && t.text.trimStart().startsWith(DIGEST_MARKER))) record(s, date);
          }
        }
      }
    } catch { incomplete.add(adapter.id); }
  }
  for (const [date, paths] of repos) {
    for (const s of gitAdapter.collect({ date, homeDir, extraPaths: [...paths] })) record(s, date);
  }
  const byAgent = Object.fromEntries([...sources].map(([key, v]) => [key, { sessions: v.ids.size, lastActivity: v.last }]));
  return { days, since: dates[0], sessions: Object.values(byAgent).reduce((n, v) => n + v.sessions, 0),
    byAgent, pending, incomplete: [...incomplete] };
}
