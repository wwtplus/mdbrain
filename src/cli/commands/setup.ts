import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import { inspectEnvironment, type EnvironmentReport } from '../../core/doctor.js';
import { prepareSetup, SetupError, type SetupOptions, type SetupPlan, type SetupResult } from './setup-plan.js';

function renderDoctor(env: EnvironmentReport) {
  const { models, recommendation: rec } = env;
  return [
    'mdbrain ' + env.version + '  ·  ' + env.platform + ' ' + env.arch + (env.installedGlobally ? '  ·  npm 全局安装' : ''),
    'Node ' + env.node + '  ·  npm ' + (env.npm ?? '未检测到') + '  ·  Git ' + (env.git ?? '未检测到') +
      '  ·  FTS5 ' + (env.sqlite ? '可用' : '不可用'),
    '知识库  ' + env.vault.path + (env.vault.initialized ? '（已有）' : '（待初始化）') +
      (env.vault.writable ? '' : '  无写入权限'),
    '客户端  ' + (rec.agents.join(', ') || '暂无可接入的客户端'),
    'Codex CLI  ' + models.codex.status + '  ·  登录 ' + models.codex.login,
    'Antigravity CLI  ' + models.agy.status + '  ·  登录 ' + models.agy.login,
    'Ollama  ' + (models.ollama ?? '未确认') + '  ·  检测到 API 凭据  ' +
      (models.api.filter(p => p.keyAvailable).map(p => p.provider).join(', ') || '无'),
    '定时任务  ' + (env.schedule.digestInstalled ? (env.schedule.plan?.matchesVault ? '已配置' : '其他或未知配置') :
      env.schedulerAvailable ? '可安装' : '未检测到系统调度工具'),
    '建议整理方式  ' + rec.digest + (rec.intervalHours ? '  ·  每 ' + rec.intervalHours + ' 小时' : ''),
    env.ok ? '预览安装计划  mdbrain setup --dry-run' : '请先修复环境问题。',
  ].join('\n');
}

function renderPlan(plan: SetupPlan) {
  const { plan: job, paused } = plan.schedule;
  const cadence = job?.intervalHours ? '每 ' + job.intervalHours + ' 小时' :
    '每天 ' + String(job?.hour).padStart(2, '0') + ':' + String(job?.minute).padStart(2, '0');
  return [
    'mdbrain 安装计划',
    '  知识库  ' + plan.vaultPath + (plan.existing ? '（保留已有内容）' : '（新建）'),
    '  默认路径  ' + plan.defaultConfig + '  ·  Git ' + (plan.git ? '启用' : '跳过') + '  ·  更新 FTS5 索引',
    '  同步客户端  ' + (plan.agents.join(', ') || '无'),
    ...plan.changes.map(change => '    ' + (change.action.includes('backup') || change.action === 'would_update'
      ? '备份并更新' : '新建') + '  ' + change.path),
    '  整理方式  ' + [plan.provider ?? plan.digest, plan.model].filter(Boolean).join('/'),
    '  定时任务  ' + (paused ? '由客户端安排' : !job ? '未启用' :
      (plan.schedule.action === 'keep' ? '保留' : '安装') + '  ·  ' + cadence + '  ·  空闲 ' + job.idleMinutes + ' 分钟'),
    '  更新偏好（全部知识库）  ' + plan.updates + '  ·  整理提醒 ' + plan.notifications,
    '  修改已有配置前自动备份。',
    ...plan.warnings.map(w => '  · ' + w),
  ].join('\n');
}

function renderResult(result: SetupResult) {
  const { checks, pending } = result;
  return [
    result.ok ? 'mdbrain 本地配置完成' : '部分配置未通过验收，请运行 mdbrain status --verbose',
    '  知识库  ' + result.plan.vaultPath + '  ·  FTS5 ' + checks.index + '  ·  Git ' + (checks.git ? '已启用' : '未启用'),
    ...checks.clients.map(c => '  ' + c.id + '  ' + (c.configured ? '规则、技能和 MCP 已配置' : '配置不完整') +
      (c.connected ? '  ·  已连接' : '  ·  连接待确认')),
    '  整理模型  ' + (checks.model === 'verified' ? '测试通过' : checks.model === 'offline' ? '离线摘要' : '由当前 Agent 整理'),
    '  定时任务  ' + (result.plan.schedule.paused ? '由客户端安排' : checks.schedule ? '已配置' : '未启用'),
    '  更新  ' + checks.updates + '  ·  异常提醒 ' + (checks.notifications ? '开启' : '关闭'),
    '  最近成功整理  ' + (checks.lastDigest?.timestamp ?? '暂无'),
    ...pending.map(s => '  → ' + s),
  ].join('\n');
}

function fail(error: unknown, json: boolean | undefined, phase: string) {
  const issue = error instanceof SetupError ? error : new SetupError('check_failed',
    phase === 'applying' ? '安装中断，可能已完成部分步骤，请用 mdbrain status --verbose 核对。' :
      '无法完成检查，请确认目录权限及现有知识库和客户端配置格式。');
  if (json) console.log(JSON.stringify({ ok: false, phase, error: { code: issue.code, message: issue.message } }));
  else console.error(issue.message);
  process.exitCode = 1;
}

export function registerSetupCommands(program: Command) {
  program.command('doctor')
    .description('Check dependencies, local clients, vault, digest options and scheduler without inference')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('--json', 'Print structured checks and recommendations')
    .action((opts: SetupOptions) => {
      try {
        const result = inspectEnvironment(resolveVaultPath({ vaultPath: opts.path }));
        console.log(opts.json ? JSON.stringify(result, null, 2) : renderDoctor(result));
        if (!result.ok) process.exitCode = 1;
      } catch (err) { fail(err, opts.json, 'doctor'); }
    });

  program.command('setup')
    .description('Preview, configure and verify a vault, clients and digest automation')
    .option('-p, --path <dir>', 'Vault to use and set as the default')
    .option('--agents <ids>', 'Comma-separated client IDs or none (default: detected clients)')
    .option('--digest <mode>', 'codex, agy, agent, offline, existing, ollama, openai, anthropic or gemini')
    .option('--model <name>', 'Model for Ollama or an API provider. Use environment variables for keys')
    .option('--interval-hours <n>', 'Schedule every 1–24 hours (default: 3 for a new model setup)')
    .option('--idle-minutes <n>', 'Wait 0–1440 minutes for idle sessions (default: 15)')
    .option('--no-schedule', 'Skip schedule changes, leaving any existing job in place')
    .option('--updates <mode>', 'Per-user update preference: auto, notify or off')
    .option('--notifications <mode>', 'Digest alerts for this vault: on or off')
    .option('--dry-run', 'Preview only, without writing files or testing models')
    .option('-y, --yes', 'Approve this plan, including the fixed model test and digest data sharing')
    .option('--json', 'Structured output. Requires --yes to apply changes')
    .action(async (opts: SetupOptions) => {
      let phase = 'planning';
      try {
        const setup = prepareSetup(resolveVaultPath({ vaultPath: opts.path }), opts);
        if (!opts.json) console.log(renderPlan(setup.plan));
        if (opts.dryRun || (!opts.yes && (opts.json || !stdin.isTTY || !stdout.isTTY))) {
          const needsConfirmation = !opts.dryRun;
          if (opts.json) console.log(JSON.stringify({ ok: !needsConfirmation, phase: 'preview',
            needsConfirmation, plan: setup.plan }, null, 2));
          else console.log(needsConfirmation ? '尚未执行。确认计划后加 --yes 再运行。' : '仅预览，未应用更改。');
          if (needsConfirmation) process.exitCode = 2;
          return;
        }
        if (!opts.yes) {
          const rl = createInterface({ input: stdin, output: stdout });
          try {
            if (!/^y(es)?$/i.test((await rl.question('同意并执行以上计划？[y/N] ')).trim())) {
              console.log('已取消，未应用更改。');
              return;
            }
          } finally { rl.close(); }
        }
        phase = 'applying';
        const result = await setup.apply();
        console.log(opts.json ? JSON.stringify(result, null, 2) : renderResult(result));
        if (!result.ok) process.exitCode = 1;
      } catch (err) { fail(err, opts.json, phase); }
    });
}
