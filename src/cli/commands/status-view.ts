import { describeUpdate } from '../../core/update.js';
import { failureLabels } from '../../pipeline/model-health.js';
import type { MdbrainStatusReport } from './status.js';
import { WORKBUDDY_TRUST } from './sync.js';

const digestLabels: Record<string, string> = {
  failures: '连续整理失败', backlog: '有记录积压超过 24 小时', missed: '定时任务可能停了',
  retry: '整理失败，待重试', pending: '有记录待整理', active: '等待会话空闲',
  never: '还没有整理记录', idle: '已检查，没有新增', ok: '整理正常', unknown: '整理状态待确认',
};
const modelLabels: Record<string, string> = {
  ...failureLabels, verified: '最近调用成功', unverified: '待验证', offline: '离线摘要',
  agent: '由当前 Agent 整理', unconfigured: '未配置模型，使用离线摘要',
};
function time(value?: string | number) {
  if (!value) return '暂无';
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function tokens(t: MdbrainStatusReport['tokens']['total'], verbose: boolean) {
  if (t.missing && !t.calls) return '未上报';
  const n = (v: number) => v.toLocaleString('en-US');
  return n(t.totalTokens) + (t.missing ? '（部分）' : '') +
    (verbose ? '  输入 ' + n(t.inputTokens) + '  输出 ' + n(t.outputTokens) + '  未上报 ' + t.missing + ' 次' : '');
}

export function renderStatus(r: MdbrainStatusReport, verbose = false) {
  const { activity, digest, counts, llm, mcp, schedule, updates } = r;
  const { pending, days } = activity;
  const { health, provider } = llm;
  const color = (code: number, value: string) => process.stdout.isTTY && !('NO_COLOR' in process.env)
    ? '\x1b[' + code + 'm' + value + '\x1b[0m' : value;
  const lines = ['mdbrain ' + updates.current + '  ·  ' + r.vaultPath];
  if (!r.initialized) return lines.concat('尚未初始化，请运行 mdbrain init').join('\n');
  const badge = digestLabels[digest.state];
  const severity = digest.issue || digest.state === 'retry' ? 31 :
    ['idle', 'ok'].includes(digest.state) ? 32 : 33;
  const last = digest.lastSuccess;
  const result = { failed: '失败', success: '已完成', skipped: '跳过' };
  lines.push(color(severity, '● ' + badge) + '  ·  待整理 ' + pending.count +
    (pending.git ? '（含 Git ' + pending.git + '）' : '') + '  ·  活跃 ' + pending.active +
    (digest.consecutiveFailures ? '  ·  连续失败 ' + digest.consecutiveFailures + ' 轮' : ''));
  lines.push('  最近扫描  ' + time(digest.lastScan) + (digest.lastOutcome ? '  ' + result[digest.lastOutcome] : ''),
    '  最近成功  ' + (last ? time(last.timestamp) + '  ' + last.date + '  ·  ' + last.sessions + ' 条' +
      (last.mode === 'offline-fallback' ? '  ·  离线' : '') : '尚未完成过整理'));
  const name = provider === 'agent' || provider === 'offline' || !provider ? '' : [provider, llm.model].filter(Boolean).join('/') + '  ·  ';
  const failed = Object.hasOwn(failureLabels, health.state);
  lines.push('  整理模型  ' + name + color(failed ? 31 : health.state === 'verified' ? 32 : 33, modelLabels[health.state]) +
    (health.lastCheck ? '  ·  ' + (provider === 'agent' ? '上次提交 ' : health.source === 'model-test' ? '测试 ' : '整理 ') + time(health.lastCheck) : ''));
  if (llm.tested !== undefined) {
    if (health.source === 'model-test') lines.push('  模型测试  ' + (llm.tested ? '通过' : '失败') + '  ·  ' +
      health.durationMs + ' ms  ·  Token ' + (health.usage?.totalTokens ?? '未上报'));
    else lines.push('  本地检查  未调用模型' + (provider === 'agent' ?
      (r.agents.some(a => a.mcpSynced || a.connected) ? '  ·  已发现 MCP 配置或连接' : '  ·  未发现 MCP 配置或连接') : ''));
  }
  const plan = schedule.plan;
  const cadence = provider === 'agent' ? '由客户端安排' : !schedule.digestInstalled ? '手动整理' :
    !plan ? '已安装，周期未知' : !plan.matchesVault ? '定时任务指向其他知识库' :
    (plan.intervalHours ? '每 ' + plan.intervalHours + ' 小时' : '每天 ' + String(plan.hour).padStart(2, '0') +
      ':' + String(plan.minute).padStart(2, '0')) + '  ·  回看 ' + plan.lookbackDays + ' 天  ·  空闲 ' + plan.idleMinutes + ' 分钟';
  lines.push('  定时整理  ' + cadence + (digest.next ? '  ·  预计 ' + time(digest.next) : ''));
  if (activity.incomplete.length) lines.push('  部分来源读取失败  ' + activity.incomplete.join(', '));
  const c = digest.counts;
  lines.push('', '近 ' + days + ' 天  ·  ' + activity.sessions + ' 个会话  ·  整理 ' + c.success +
    ' 次成功 / ' + c.failed + ' 次失败 / ' + c.skipped + ' 次跳过' +
    (digest.compression !== undefined ? '  ·  精简 ' + Math.round(digest.compression * 100) + '%' : ''));
  const narrow = (process.stdout.columns ?? 80) < 72;
  const visible = r.agents.filter(a => a.detected || a.sessions || a.connected || a.mcpCalls || verbose);
  if (visible.length && !narrow) lines.push('  客户端            同步      连接      会话  MCP 调用  最后活动');
  for (const a of visible) {
    const sync = !a.detected ? '未检测到' : a.ready ? '已配置' : '待同步';
    const connection = a.connected ? '已连接' : '未确认';
    const name = a.displayName.padEnd(16);
    if (narrow) {
      lines.push('  ' + name + '  ' + sync + '  ' + connection,
        '    ' + a.sessions + ' 会话  ' + a.mcpCalls + ' 调用  ' + time(a.lastActivity));
    } else {
      lines.push('  ' + name + '  ' + sync + (a.detected ? '    ' : '  ') + connection +
        '  ' + String(a.sessions).padStart(4) + '  ' + String(a.mcpCalls).padStart(8) + '  ' + time(a.lastActivity));
    }
    if (verbose && a.detected) {
      lines.push('    规则 ' + (a.ruleSynced ? '已同步' : '待同步') + '  ·  MCP ' + (a.mcpSynced ? '已配置' : '待配置') +
        '  ·  技能 ' + a.skillsSynced + '/' + a.skillsTotal);
      if (a.clientTrust && !a.connected) lines.push('    ' + WORKBUDDY_TRUST);
    }
  }
  lines.push('  MCP  ' + mcp.totalCalls + ' 次调用  ·  来源未知 ' + (mcp.byClient.unknown ?? 0) +
    '  ·  搜索命中 ' + (mcp.hitRate === null ? '—' : Math.round(mcp.hitRate * 100) + '%') + '  ·  最近 ' + time(mcp.lastCall));
  lines.push('', '知识库  ' + counts.total + ' 篇  ·  ' + (r.markdownBytes / 1024).toFixed(1) + ' KB  ·  CORE ' +
    r.coreLines + ' 行  ·  FTS5 ' + ({ ready: '正常', missing: '缺失', error: '异常' })[r.index],
    '  日报 ' + counts.daily + '  月报 ' + counts.monthly + '  项目 ' + counts.projects + '  笔记 ' + counts.notes +
    '  技能 ' + counts.skills + '  待审核 ' + counts.skillsInbox);
  if (r.peer) {
    lines.push('局域网  ' + r.peer.remote + '  ·  ' + (r.peer.recent ? '最近已连接' : '等待连接') +
      '  ·  上次同步 ' + time(r.peer.lastSync) + '  ·  本机变更 ' + (r.peer.pending ?? '未知') + '  ·  冲突 ' + r.peer.conflicts);
    if (r.peer.conflicts) lines.push('  查看冲突  mdbrain peer conflicts');
  }
  const usage = ['今日 ' + tokens(r.tokens.today, verbose), '本月 ' + tokens(r.tokens.month, verbose), '累计 ' + tokens(r.tokens.total, verbose)];
  lines.push('Token   ' + usage.join(verbose || narrow ? '\n        ' : '  ·  '));
  lines.push('更新    ' + updates.mode + '  ·  npm ' + (updates.latest ?? '未查询') + '  ·  上次检查 ' + time(updates.attempted));
  if (updates.last) lines.push('  ' + describeUpdate(updates.last));
  if (verbose) {
    lines.push('', '详情', '  定时任务  ' + schedule.platform + '  ·  最近运行 ' + time(digest.lastScheduled) +
      '  ·  归档 ' + (schedule.consolidateInstalled ? '已安装' : '关闭') + '  ·  异常提醒 ' + (r.notifications ? '开启' : '关闭'),
      '  整理条数  近 ' + days + ' 天 ' + c.processed + '  ·  累计 ' + digest.totalProcessed,
      '  MCP 连接  ' + (mcp.live.join(', ') || '尚未确认') + '  ·  有结果统计的搜索 ' + mcp.measuredSearches + ' 次');
    if (llm.cli) lines.push('  CLI  ' + (llm.cli.binary ?? llm.cli.status) + '  ·  登录 ' + llm.cli.login);
    else if (llm.model && provider !== 'ollama') lines.push('  API Key  ' + (llm.apiKeyReady ? '已配置' : '缺失'));
    for (const [tool, n] of Object.entries(mcp.byTool)) lines.push('  ' + tool + '  ' + n + ' 次');
    for (const [model, t] of Object.entries(r.tokens.byModel)) lines.push('  ' + model + '  ' + t.calls + ' 次  ·  输入 ' + t.inputTokens + '  输出 ' + t.outputTokens + '  合计 ' + t.totalTokens);
    if (updates.lastChange) lines.push('  最近安装  ' + describeUpdate(updates.lastChange));
    if (updates.skipped) lines.push('  已跳过版本  ' + updates.skipped);
  }
  const hints: string[] = [];
  if (updates.mode === 'invalid') hints.push('更新配置或记录异常，已暂停自动更新');
  if (updates.last?.result === 'available') hints.push('安装更新  mdbrain update');
  if (r.coreLines > 200) hints.push('建议将 CORE.md 精简到 200 行以内');
  if (r.index !== 'ready') hints.push('重建索引  mdbrain reindex');
  if (digest.missed && pending.count) hints.push('检查定时任务  mdbrain schedule status');
  if (!schedule.digestInstalled && provider && provider !== 'agent' && provider !== 'offline') {
    hints.push('如需自动整理  mdbrain schedule install --digest-only');
  }
  if (provider === 'agent' && pending.count) hints.push('请当前 Agent 通过 mdbrain 整理并保存日报');
  if (!provider) hints.push('选择整理方式  mdbrain init');
  if (failed || health.state === 'unverified') hints.push(health.state === 'auth' ?
    (llm.cli ? '检查登录  codex login status' : '检查 API Key 和访问权限') : '验证模型  mdbrain status --test');
  if (digest.consecutiveFailures) hints.push('查看错误  mdbrain logs --type digest --errors');
  if (pending.beforeSchedule) hints.push(pending.beforeSchedule + ' 条早于定时任务首次覆盖的日期，不参与异常提醒');
  if (pending.count && provider !== 'agent' && (!digest.automated || pending.outsideSchedule || digest.issue || digest.consecutiveFailures)) {
    hints.push((pending.outsideSchedule ? pending.outsideSchedule + ' 条超出定时范围，' : '') +
      '补跑最早一天  mdbrain digest --date ' + pending.firstDate);
  }
  const sync = r.agents.filter(a => a.detected && !a.ready);
  if (sync.length) hints.push('同步配置  mdbrain sync --agent ' + sync.map(a => a.id).join(' '));
  if (hints.length) lines.push('', ...hints.map(hint => '→ ' + hint));
  return lines.join('\n');
}
