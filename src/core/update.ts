import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { notifyDesktop } from './notifications.js';
import { backupFileBeforeModify } from './symlink.js';
import {
  globalPackage, installVersion, isNewer, latestVersion, STABLE, verifyInstallation, VERSION,
} from './update-install.js';

const DAY = 86_400_000;
const UNSUPPORTED = '仅支持直接通过 npm 全局安装的 mdbrain-cli。请使用原安装方式更新，或运行 mdbrain update --check 查看版本。';
const version = z.string().regex(STABLE);
const preferences = z.object({
  mode: z.enum(['auto', 'notify', 'off']),
  skipped: version.optional(),
}).passthrough();
const cache = z.object({
  attempted: z.number().optional(), succeeded: z.number().optional(), latest: version.optional(),
});
const event = z.object({
  at: z.number(),
  trigger: z.enum(['manual', 'cli', 'schedule']),
  from: version,
  target: version.optional(),
  result: z.enum(['current', 'available', 'skipped', 'check-failed', 'started', 'installed', 'rolled-back', 'failed']),
  stage: z.enum(['preflight', 'install', 'verify']).optional(),
  recovery: z.enum(['unchanged', 'restored', 'manual']).optional(),
  channel: z.enum(['desktop', 'pending', 'cli', 'cleared']).optional(),
});
const journal = z.object({
  history: z.array(event),
  previous: z.object({ from: version, to: version }).optional(),
});
type Preferences = z.infer<typeof preferences>;
type Journal = z.infer<typeof journal>;
export type UpdateEvent = z.infer<typeof event>;
export type UpdateMode = Preferences['mode'];
export type UpdateStatus = z.infer<typeof cache> & {
  current: string;
  mode: UpdateMode | 'invalid';
  skipped?: string;
  last?: UpdateEvent;
  lastChange?: UpdateEvent;
};
type Action = 'check' | 'install' | 'rollback' | 'cli' | 'schedule';

export function describeUpdate(item: UpdateEvent): string {
  const change = item.from + ' → ' + item.target;
  switch (item.result) {
    case 'available': return change + ' 可用。npm 全局安装可运行 mdbrain update 升级。';
    case 'current': return '无需升级。当前 ' + item.from + '，npm 最新稳定版 ' + item.target + '。';
    case 'skipped': return '已回退，跳过自动安装 ' + item.target + '。';
    case 'check-failed': return '版本检查失败，请检查网络或稍后运行 mdbrain update --check。';
    case 'started': return change + ' 尚未记录安装结果，请核对当前版本。';
    case 'installed': return '已更新至 ' + item.target + '，下次运行生效。请重启正在运行的 MCP 客户端。';
    case 'rolled-back': return '已回退至 ' + item.target + '，暂停自动安装 ' + item.from + '。';
    case 'failed': {
      const reason = { preflight: '安装前检查', install: '安装', verify: '启动验证' }[item.stage!];
      const recovery = item.recovery === 'manual'
        ? '待人工处理，请检查 npm 权限并重新安装 mdbrain-cli@' + item.from
        : '已验证原版本 ' + item.from + ' 可用，请检查网络和 npm 权限';
      return change + ' ' + reason + '失败。' + recovery + '。';
    }
  }
}

function read<T extends z.ZodTypeAny>(file: string, schema: T, fallback: z.infer<T>): z.infer<T> {
  if (!fs.existsSync(file)) return fallback;
  try {
    return schema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    throw new Error('无法读取更新设置或记录，请检查 ' + file);
  }
}

function write(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, file);
}

function clearPending(log: Journal) {
  for (const item of log.history) {
    if (item.channel === 'pending') item.channel = 'cleared';
  }
}

function notify(item: UpdateEvent, log: Journal) {
  if (!['available', 'installed', 'failed'].includes(item.result)) return;
  if (log.history.some((prior) => prior.channel && prior.target === item.target && prior.result === item.result)) return;
  clearPending(log);
  const message = item.result === 'failed'
    ? '更新至 ' + item.target + ' 未完成。请运行 mdbrain status 查看处理建议。'
    : describeUpdate(item);
  item.channel = notifyDesktop(message) ? 'desktop' : 'pending';
}

function replacePackage(dir: string, item: UpdateEvent, rollback: boolean) {
  const target = item.target!;
  let stage: UpdateEvent['stage'] = 'preflight';
  try {
    if (!verifyInstallation(dir, VERSION)) throw new Error();
    stage = 'install';
    installVersion(target);
    stage = 'verify';
    if (!verifyInstallation(dir, target)) throw new Error();
    item.result = rollback ? 'rolled-back' : 'installed';
  } catch {
    item.result = 'failed';
    item.stage = stage;
    item.recovery = 'manual';
    if (stage === 'preflight') return;
    if (verifyInstallation(dir, VERSION)) {
      item.recovery = 'unchanged';
      return;
    }
    try {
      installVersion(VERSION);
      if (verifyInstallation(dir, VERSION)) item.recovery = 'restored';
    } catch { /* Keep the manual recovery instruction. */ }
  }
}

export class Updates {
  private settings: string;
  private cacheFile: string;
  private state: string;
  private lock: string;

  constructor(home = os.homedir(), private entry = process.argv[1]) {
    this.settings = path.join(home, '.config/mdbrain/updates.json');
    this.cacheFile = path.join(home, '.cache/mdbrain/updates.json');
    this.lock = path.join(home, '.cache/mdbrain/update.lock');
    this.state = path.join(home, '.local/state/mdbrain/updates.json');
  }

  hasPreferences() { return fs.existsSync(this.settings); }

  preferences(): Preferences {
    return read(this.settings, preferences, { mode: 'notify' });
  }

  private cached(): z.infer<typeof cache> {
    try { return read(this.cacheFile, cache, {}); }
    catch { return {}; }
  }

  private journal(): Journal {
    return read(this.state, journal, { history: [] });
  }

  history() { return this.journal().history; }

  status(): UpdateStatus {
    try {
      const { mode, skipped } = this.preferences();
      const log = this.journal();
      return {
        current: VERSION, mode, skipped, ...this.cached(), last: log.history[0],
        lastChange: log.history.find((e) => ['started', 'failed', 'installed', 'rolled-back'].includes(e.result)),
      };
    } catch {
      return { current: VERSION, mode: 'invalid' as const };
    }
  }

  async configure(ask: (question: string) => Promise<string>, log = console.log) {
    if (fs.existsSync(this.settings)) {
      log('更新偏好已保留，可用 mdbrain update --mode 修改。');
      return;
    }
    if (!globalPackage(this.entry)) {
      log(UNSUPPORTED);
      return;
    }
    log('\n版本更新 · npm 全局安装 · 所有知识库共享');
    log('普通终端命令或定时摘要结束后，每 24 小时最多联网检查一次。优先使用系统通知。');
    log('  1. 自动安装同一主版本的稳定更新（默认），跨主版本仅提醒');
    log('  2. 仅提醒');
    log('  3. 关闭自动检查');
    const choices = ['auto', 'notify', 'off'] as const;
    const choice = (await ask('选择更新方式 [1/2/3，回车选 1] ')).trim() || '1';
    if (!/^[123]$/.test(choice)) throw new Error('选择无效，未改变更新偏好。');
    await this.setMode(choices[Number(choice) - 1]);
  }

  private savePreferences(value: Preferences) {
    backupFileBeforeModify(this.settings);
    write(this.settings, value);
  }

  async setMode(mode: UpdateMode) {
    await this.locked(async () => {
      if (mode === 'auto' && !globalPackage(this.entry)) throw new Error(UNSUPPORTED);
      const current = this.preferences();
      if (mode === 'off') {
        const log = this.journal();
        clearPending(log);
        write(this.state, log);
      }
      if (current.mode !== mode || !fs.existsSync(this.settings)) {
        this.savePreferences({ ...current, mode });
      }
    });
  }

  private async locked<T>(task: () => Promise<T>): Promise<T> {
    fs.mkdirSync(path.dirname(this.lock), { recursive: true, mode: 0o700 });
    const old = fs.statSync(this.lock, { throwIfNoEntry: false });
    // Longer than the combined timeouts for checking, installing and restoring.
    if (old && Date.now() - old.mtimeMs > 10 * 60_000) fs.unlinkSync(this.lock);
    try {
      fs.writeFileSync(this.lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('另一个更新任务正在执行。');
      throw error;
    }
    try { return await task(); }
    finally { fs.unlinkSync(this.lock); }
  }

  async run(action: Action): Promise<UpdateEvent | undefined> {
    const automatic = action === 'cli' || action === 'schedule';
    if (automatic && (!STABLE.test(VERSION) || this.preferences().mode === 'off' ||
      !fs.realpathSync(this.entry).includes(path.sep + 'node_modules' + path.sep))) return;

    return this.locked(async () => {
      const prefs = this.preferences();
      if (automatic && prefs.mode === 'off') return;
      const previous = this.cached();
      const log = this.journal();
      const pending = log.history.find((e) => e.channel === 'pending');
      const now = Date.now();
      const recent = previous.attempted !== undefined && now >= previous.attempted && now - previous.attempted < DAY;
      if (automatic && !pending && recent) return;
      const dir = action === 'check' ? undefined : globalPackage(this.entry);
      if (!dir && action !== 'check') {
        if (automatic) return;
        throw new Error(UNSUPPORTED);
      }
      if (pending) {
        const relevant = pending.result === 'installed' ? pending.target === VERSION :
          pending.from === VERSION && previous.latest === pending.target;
        if (!relevant) pending.channel = 'cleared';
        else if (action === 'cli') {
          console.error('[mdbrain] ' + describeUpdate(pending));
          pending.channel = 'cli';
        }
        write(this.state, log);
      }
      if (automatic && recent) return;

      const item: UpdateEvent = {
        at: now, from: VERSION, trigger: automatic ? action : 'manual', result: 'current',
      };
      const rollback = action === 'rollback';
      if (rollback) {
        if (log.previous?.from !== VERSION || !isNewer(log.previous.to, VERSION)) {
          throw new Error('没有可回退的已验证版本。');
        }
        item.target = log.previous.to;
      } else {
        previous.attempted = now;
        write(this.cacheFile, previous);
        try {
          item.target = await latestVersion(automatic);
          if (previous.latest !== item.target) clearPending(log);
          previous.latest = item.target;
          previous.succeeded = Date.now();
          write(this.cacheFile, previous);
          if (isNewer(VERSION, item.target)) {
            item.result = automatic && prefs.skipped === item.target ? 'skipped' : 'available';
          }
        } catch {
          item.result = 'check-failed';
        }
      }

      const install = rollback || (item.result === 'available' &&
        (action === 'install' || (automatic && prefs.mode === 'auto' &&
          item.target!.split('.')[0] === VERSION.split('.')[0])));
      if (install && dir) {
        // Persist the source version before npm can replace the CLI. A leftover
        // 'started' record also identifies a process interrupted during install.
        write(this.state, { ...log, history: [{ ...item, result: 'started' }, ...log.history.slice(0, 199)] });
        replacePackage(dir, item, rollback);
        if (item.result === 'installed' || item.result === 'rolled-back') {
          clearPending(log);
          log.previous = rollback ? undefined : { from: item.target!, to: VERSION };
          if (rollback || prefs.skipped) {
            this.savePreferences({ ...prefs, skipped: rollback ? VERSION : undefined });
          }
        }
      }
      if (automatic) notify(item, log);
      log.history.unshift(item);
      log.history.length = Math.min(log.history.length, 200);
      write(this.state, log);
      return item;
    });
  }
}
