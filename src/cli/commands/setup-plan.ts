import fs from 'node:fs';
import path from 'node:path';
import { getGlobalRcPath, loadVaultConfig, saveVaultConfig } from '../../core/config.js';
import { inspectEnvironment } from '../../core/doctor.js';
import { openMemoryIndex } from '../../core/index-db.js';
import { appendLogEvent } from '../../core/logger.js';
import { getScheduleStatus, installSchedule, type DigestPlan } from '../../core/schedule.js';
import { syncAllAgents, type AgentId } from '../../core/sync.js';
import { Updates } from '../../core/update.js';
import { initVault } from '../../core/vault.js';
import { resolveApiKey } from '../../pipeline/llm.js';
import { failureLabels, testModel } from '../../pipeline/model-health.js';
import { collectMdbrainStatus } from './status.js';

export interface SetupOptions {
  path?: string;
  agents?: string;
  digest?: string;
  model?: string;
  intervalHours?: string;
  idleMinutes?: string;
  schedule?: boolean;
  notifications?: string;
  updates?: string;
  yes?: boolean;
  json?: boolean;
  dryRun?: boolean;
}

export class SetupError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
function requireValid(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new SetupError(code, message);
}

function numberOption(value: string | undefined, min: number, max: number, flag: string) {
  if (value === undefined) return;
  requireValid(/^\d+$/.test(value) && +value >= min && +value <= max,
    'invalid_option', flag + ' 需要 ' + min + ' 到 ' + max + ' 之间的整数。');
  return Number(value);
}

function sameSchedule(a: DigestPlan | undefined, b: DigestPlan) {
  return !!a?.matchesVault && a.intervalHours === b.intervalHours && a.idleMinutes === b.idleMinutes &&
    a.lookbackDays === b.lookbackDays && (b.intervalHours !== undefined || (a.hour === b.hour && a.minute === b.minute));
}

// Keep the private model config in the closure. Only the public plan is printed.
export function prepareSetup(root: string, opts: SetupOptions) {
  const env = inspectEnvironment(root);
  const rec = env.recommendation;
  const config = loadVaultConfig(root);
  const original = JSON.stringify(config);
  const existing = env.vault.initialized || env.vault.configured;
  requireValid(env.ok, 'environment', '请运行 mdbrain doctor 检查 Node、FTS5 和目录权限。');
  requireValid(!env.vault.configTracked || !config.llm?.apiKey, 'tracked_key',
    'Git 正在跟踪包含密钥的配置，请先移除跟踪并改用环境变量。');
  const ids = opts.agents === undefined ? rec.agents : opts.agents === 'none' ? [] :
    [...new Set(opts.agents.split(',').map(s => s.trim()))];
  requireValid(ids.every(id => rec.agents.includes(id as AgentId)), 'invalid_agent',
    '指定的客户端未检测到、已禁用或名称有误，请用 mdbrain doctor 检查。');
  const agents = ids as AgentId[];
  const digest = opts.digest ?? (!existing && !agents.length && rec.digest === 'agent' ? 'offline' : rec.digest);
  const direct = digest === 'ollama' || digest === 'openai' || digest === 'anthropic' || digest === 'gemini';
  requireValid(!opts.model || direct, 'invalid_option', '--model 仅适用于 Ollama 或 API。');
  const hadDigest = Boolean(config.digest);
  config.digest ??= {};
  if (direct || digest === 'existing') {
    if (direct) {
      const previous = config.llm?.provider === digest ? config.llm : undefined;
      const model = opts.model?.trim() ?? previous?.model;
      requireValid(model && !/[\r\n]/.test(model), 'model_required', '请用 --model 指定模型名称。');
      config.llm = { ...previous, provider: digest, model };
    }
    requireValid(config.llm, 'missing_model', '没有已保存的模型，请先通过 mdbrain init 配置。');
    requireValid(config.llm.provider === 'ollama' || resolveApiKey(config.llm), 'missing_key',
      '当前环境缺少模型凭据，请在本机设置相应的 API Key 环境变量。');
    delete config.digest.mode;
  } else {
    requireValid(digest === 'codex' || digest === 'agy' || digest === 'agent' || digest === 'offline',
      'invalid_digest', '未知的整理方式，请查看 mdbrain setup --help。');
    if (digest === 'codex' || digest === 'agy') {
      requireValid(env.models[digest].status === 'runnable', 'cli_missing', '请先安装所选整理 CLI 并检查 PATH。');
      requireValid(digest !== 'codex' || env.models.codex.login === 'chatgpt', 'login_required',
        '请在本机使用 ChatGPT 账号登录 Codex，再运行 codex login status。');
    }
    requireValid(digest !== 'agent' || agents.length, 'agent_required', '当前 Agent 模式需要接入至少一个客户端。');
    if (opts.digest || !existing) config.digest.mode = digest;
  }
  const notifications = opts.notifications ?? (rec.notifications ? 'on' : 'off');
  requireValid(notifications === 'on' || notifications === 'off', 'invalid_option', '--notifications 可选 on 或 off。');
  if (opts.notifications || !existing) config.digest.notifications = notifications === 'on';
  if (!hadDigest && !Object.keys(config.digest).length) delete config.digest;
  const updates = opts.updates ?? rec.updates;
  requireValid(updates === 'auto' || updates === 'notify' || updates === 'off',
    'invalid_updates', '请检查更新偏好，可选 auto、notify 或 off。');
  requireValid(updates !== 'auto' || !opts.updates || env.installedGlobally,
    'unsupported_updates', '自动升级要求通过 npm 全局安装 mdbrain-cli，可选择 --updates notify。');

  const modelTest = digest !== 'offline' && digest !== 'agent';
  const interval = numberOption(opts.intervalHours, 1, 24, '--interval-hours');
  const idle = numberOption(opts.idleMinutes, 0, 1440, '--idle-minutes');
  const explicit = interval !== undefined || idle !== undefined;
  requireValid(!explicit || (opts.schedule !== false && digest !== 'agent'),
    'invalid_schedule', '当前 Agent 或 --no-schedule 不能同时设置系统定时参数。');
  const current = env.schedule.plan?.matchesVault ? env.schedule.plan : undefined;
  const scheduleRequested = opts.schedule !== false && (explicit ||
    (!existing && modelTest && env.schedulerAvailable && !env.schedule.digestInstalled));
  let target = current;
  if (scheduleRequested) {
    requireValid(env.schedulerAvailable, 'missing_scheduler', '系统定时服务不可用，请检查 launchd 或 crontab。');
    requireValid(!env.schedule.digestInstalled || current, 'schedule_conflict',
      '现有任务属于其他知识库或格式无法识别，已保留。请先运行 mdbrain schedule status。');
    const intervalHours = interval ?? (current ? current.intervalHours : 3);
    target = { matchesVault: true, intervalHours, hour: intervalHours ? undefined : current?.hour,
      minute: intervalHours ? 0 : current?.minute ?? 0, idleMinutes: idle ?? current?.idleMinutes ?? 15,
      lookbackDays: current?.lookbackDays ?? 2 };
  }
  const install = Boolean(scheduleRequested && target && !sameSchedule(current, target));
  requireValid(!install || env.platform !== 'linux' || !/[\r\n%]/.test(root + process.execPath + process.argv[1]),
    'invalid_schedule', 'cron 路径中不能包含换行或百分号，请更换路径或使用 --no-schedule。');
  const preview = syncAllAgents({ vaultPath: root, agents, dryRun: true, previewInitialization: true });
  const invalid = preview.agents.find(a => !a.rule || !a.mcp || a.mcp.status === 'error');
  if (invalid) throw new SetupError('invalid_mcp', '请检查 ' + invalid.agent + ' 的 MCP 配置，当前无法安全合并。');
  const changes = preview.agents.flatMap(a => [
    { path: a.rule!.targetPath, action: a.rule!.status },
    { path: a.mcp!.configPath, action: a.mcp!.status },
    ...a.skills.map(s => ({ path: s.result.targetPath, action: s.result.status })),
  ]).filter(item => item.action !== 'unchanged');
  const warnings: string[] = [];
  if (!env.git) warnings.push('未检测到 Git，跳过仓库初始化。');
  if (!agents.length) warnings.push('未选择客户端，仅配置本地知识库。');
  if (env.vault.previousDefault && env.vault.previousDefault !== root) warnings.push('将切换默认知识库，原知识库会保留。');
  if (env.schedule.digestInstalled && !current) warnings.push('已有其他或无法识别的定时任务，本库不会接管。');
  if (current && digest === 'agent') warnings.push('已有系统任务保留，当前 Agent 模式下暂停执行。');
  if (!target && modelTest) warnings.push('本次未启用系统定时整理，需手动运行 mdbrain digest。');
  if (modelTest) {
    warnings.push('将发送一条固定测试消息，可能消耗额度。正式整理可能向所选模型发送脱敏会话、路径、命令和 Git 记录。');
    if (target && config.llm && !config.digest?.mode && !config.llm.apiKey && config.llm.provider !== 'ollama') {
      warnings.push('定时任务需要独立访问模型环境变量，本次不会复制密钥。');
    }
  }
  if (digest === 'agent') warnings.push('所有接入本库的 MCP 客户端都可请求脱敏摘录并提交日报，请只接入可信助手。');
  if (digest !== 'offline') warnings.push('客户端选择只限制本次同步，整理仍会扫描本机支持的会话来源。');
  const plan = {
    vaultPath: root, existing, defaultConfig: getGlobalRcPath(), git: Boolean(env.git),
    agents, changes, digest, modelTest, provider: modelTest && !config.digest?.mode ? config.llm?.provider : undefined,
    model: modelTest && !config.digest?.mode ? config.llm?.model : undefined,
    schedule: { action: install ? 'install' : current ? 'keep' : 'none', plan: target, paused: digest === 'agent' },
    updates: updates as 'auto' | 'notify' | 'off', notifications, warnings,
  };

  async function apply() {
    const test = modelTest ? await testModel(root, config, { record: false }) : undefined;
    if (test?.status === 'error') {
      const kind = test.details?.failure as keyof typeof failureLabels;
      throw new SetupError('model_' + kind, '整理模型测试失败，' + failureLabels[kind] + '。未应用配置。');
    }
    requireValid(JSON.stringify(loadVaultConfig(root)) === original, 'changed', '知识库配置已变更，请重新预览。');
    const init = initVault(root, { initGit: plan.git, initialConfig: config });
    if (env.vault.configured && JSON.stringify(config) !== original) saveVaultConfig(root, config);
    if (test) appendLogEvent(root, test);
    const db = openMemoryIndex(root);
    try { db.syncIndex(); } finally { db.close(); }
    const synced = syncAllAgents({ vaultPath: root, agents });
    const backups = synced.agents.flatMap(a => [a.rule?.backupPath, a.mcp?.backupPath,
      ...a.skills.map(s => s.result.backupPath)]).filter(Boolean);
    if (init.gitignoreBackup) backups.push(init.gitignoreBackup);
    requireValid(synced.agents.every(a => a.detected && a.mcp?.status !== 'error'), 'sync_failed',
      '部分客户端未同步，请检查 mdbrain status --verbose。');
    if (opts.updates || (!existing && env.installedGlobally && !new Updates().hasPreferences())) {
      await new Updates().setMode(plan.updates);
    }
    if (install && target) {
      const before = getScheduleStatus({ vaultPath: root });
      requireValid(before.digestInstalled === env.schedule.digestInstalled &&
        JSON.stringify(before.plan) === JSON.stringify(env.schedule.plan),
        'changed', '定时配置已变更，请重新预览。');
      const result = installSchedule({ vaultPath: root, digestOnly: true, command: path.resolve(process.argv[1]),
        nodePath: process.execPath, schedule: {
          digestIntervalHours: target.intervalHours, digestHour: target.hour ?? 22, digestMinute: target.minute,
          digestIdleMinutes: target.idleMinutes, digestLookbackDays: target.lookbackDays,
        } });
      requireValid(!result.actions.some(s => s.startsWith('warning:')), 'schedule_load_failed',
        '定时文件已写入，但系统加载失败。请检查 mdbrain schedule status。');
    }
    const report = collectMdbrainStatus(root, { days: 1 });
    const clients = report.agents.filter(a => agents.includes(a.id)).map(a => ({
      id: a.id, configured: a.ready, connected: a.connected, rule: a.ruleSynced, mcp: a.mcpSynced,
      skills: a.skillsSynced, totalSkills: a.skillsTotal,
    }));
    const pending: string[] = [];
    if (clients.some(c => !c.connected)) pending.push('重启已打开的客户端，调用 list_recent 验证 MCP 连接。');
    if (clients.some(c => c.id === 'workbuddy' && !c.connected)) pending.push('首次使用请在 WorkBuddy 中信任 mdbrain，再新建会话。');
    if (digest === 'agent') pending.push('请在客户端请求整理日报，系统不会代为启动。');
    if (target && digest !== 'agent' && (!report.digest.lastScheduled || install)) pending.push('定时任务已配置，等待实际运行。');
    if (!report.digest.lastSuccess) pending.push('尚无成功日报，等待有可整理的会话。');
    const git = fs.existsSync(path.join(root, '.git'));
    if (plan.git && !git) pending.push('Git 仓库未能初始化，请检查 Git 和目录权限。');
    const verified = report.initialized && report.index === 'ready' && agents.length === clients.length &&
      clients.every(a => a.configured) && (!target || sameSchedule(report.schedule.plan, target)) &&
      report.updates.mode === updates && report.notifications === (notifications === 'on');
    return { ok: Boolean(verified), phase: 'applied', plan, backups, pending, checks: {
      index: report.index, git, clients,
      model: test ? 'verified' : digest === 'agent' ? 'client-managed' : 'offline',
      schedule: report.schedule.plan?.matchesVault ? report.schedule.plan : null,
      lastScheduled: report.digest.lastScheduled ?? null, lastDigest: report.digest.lastSuccess ?? null,
      updates: report.updates.mode, notifications: report.notifications,
    } };
  }
  return { plan, apply };
}

export type SetupPlan = ReturnType<typeof prepareSetup>['plan'];
export type SetupResult = Awaited<ReturnType<ReturnType<typeof prepareSetup>['apply']>>;
