import { computeLogStats, type LogEvent } from './logger.js';
import { clientId, liveClients } from './mcp-clients.js';
import { formatDateYmd } from './vault.js';

export function statusStats(root: string, events: LogEvent[], since: string, now: number) {
  const today = formatDateYmd(new Date(now));
  const calls = events.filter(e => e.usage || e.type === 'model-test' ||
    (e.type === 'digest' && ['llm', 'retry-pending'].includes(String(e.details?.mode))));
  function usage(from: string) {
    const period = calls.filter(e => formatDateYmd(new Date(e.timestamp)) >= from);
    const { byModel, ...counts } = computeLogStats(period).llm;
    return { ...counts, missing: period.length - counts.calls };
  }
  const tools = events.filter(e => e.type === 'mcp' && formatDateYmd(new Date(e.timestamp)) >= since);
  const byClient: Record<string, number> = {};
  for (const e of tools) {
    const client = clientId(e.details?.client);
    byClient[client] = (byClient[client] ?? 0) + 1;
  }
  const searches = tools.filter(e => e.details?.tool === 'search_memory' && e.status === 'ok' &&
    typeof e.details.hitCount === 'number');
  return {
    tokens: { today: usage(today), month: usage(today.slice(0, 7)), total: usage(''),
      byModel: computeLogStats(calls).llm.byModel },
    mcp: { ...computeLogStats(tools).mcp, byClient, lastCall: tools[0]?.timestamp,
      live: liveClients(root, now), measuredSearches: searches.length,
      hitRate: searches.length ? searches.filter(e => Number(e.details?.hitCount) > 0).length / searches.length : null },
  };
}
