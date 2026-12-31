import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import { peerReport } from '../../peer/files.js';
import { progress, readLink, setLink, type Link } from '../../peer/store.js';
import { launchAgent } from '../../peer/service.js';
import { connect, discover, listen, type Confirm } from '../../peer/transport.js';

const confirm: Confirm = async (check, signal) => {
  const rl = createInterface({input: process.stdin, output: process.stdout});
  try {
    console.log('请核对两台 Mac 上的校验串完全相同：' + check);
    console.log('双方将共享全部正式记忆，包括规则和技能，同步修改与删除，并安装登录后台任务。');
    return (await rl.question('仅在两台设备都可信且校验一致时输入 yes：', {signal})).trim() === 'yes';
  } finally { rl.close(); }
};

async function pair(vault: string) {
  const code = String(randomInt(100000, 1000000));
  const cancel = new AbortController();
  const server = await listen(vault, {code, confirm, signal: cancel.signal});
  console.log('请在另一台 Mac 上运行 mdbrain peer join ' + code + '（5 分钟内有效）');
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('配对已超时')), 300000);
      server.once('synced', () => { clearTimeout(timeout); resolve(); });
      server.once('failed', err => { clearTimeout(timeout); reject(err); });
    });
  } finally {
    cancel.abort();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

async function sync(vault: string, link: Link, host?: string) {
  if (host) return connect(vault, host);
  let address: string;
  try { address = await discover('sync/' + link.remote.slice(0, 12)); }
  catch (err) {
    if (!link.host) throw err;
    address = link.host;
  }
  return connect(vault, address);
}

async function serve(vault: string, link: Link) {
  const server = await listen(vault);
  let busy = false;
  const tick = async () => {
    if (readLink(vault)?.remote !== link.remote) {
      clearInterval(interval);
      server.close();
      return;
    }
    if (!link.initiator || busy) return;
    busy = true;
    try { await sync(vault, link); }
    catch (err) { console.error(err instanceof Error ? err.message : '同步失败'); }
    finally { busy = false; }
  };
  const interval = setInterval(tick, 60000);
  await tick();
}

export function registerPeer(program: Command) {
  const peer = program.command('peer').description('Pair two Macs and sync Markdown memories over the LAN');
  const actions = {
    pair: 'Show a five-minute pairing code',
    'join <code>': 'Join the other Mac with its pairing code',
    list: 'Show the paired Mac and last sync',
    sync: 'Sync both ways now',
    conflicts: 'Show unresolved files and preserved copies',
    remove: 'Revoke trust and stop automatic sync locally',
    start: 'Install or restart the macOS login agent',
    serve: 'Run the LAN service in the foreground',
  };
  for (const [spec, desc] of Object.entries(actions)) {
    const sub = peer.command(spec).description(desc).option('-p, --path <dir>', 'Vault directory');
    const action = sub.name();
    if (['join', 'sync'].includes(action)) sub.option('--host <ip>', 'LAN IPv4 address instead of discovery');
    sub.action(async (...args) => {
      const opts = sub.opts();
      const vault = resolveVaultPath({vaultPath: opts.path});
      const link = readLink(vault);
      if (action === 'list') {
        const status = peerReport(vault);
        console.log(status ? '本机 ' + status.device + ' · 对端 ' + status.remote +
          ' · 上次同步 ' + (status.lastSync ?? '暂无') + ' · 本机变更 ' + (status.pending ?? '未知') + ' · 冲突 ' + status.conflicts : '尚未配对');
        return;
      }
      if (action === 'conflicts') {
        const conflicts = link ? progress(vault, link).conflicts : [];
        for (const c of conflicts) console.log(c.file + ' → ' + (c.deleted ? '对端已删除' : c.copy));
        console.log(conflicts.length ? '请核对并将两边对应文件改为一致，再执行 mdbrain peer sync。' : '无冲突');
        return;
      }
      if (process.platform !== 'darwin') throw new Error('局域网同步第一期仅支持 macOS');
      if (action === 'pair' || action === 'join') {
        if (link) throw new Error('已有配对，请先解除');
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请在交互终端配对');
        if (!fs.existsSync(path.join(vault, 'CORE.md'))) throw new Error('请先运行 mdbrain init');
        if (action === 'pair') await pair(vault);
        else {
          if (!/^\d{6}$/.test(args[0])) throw new Error('请输入六位配对码');
          await connect(vault, opts.host ?? await discover('pair'), {code: args[0], confirm, host: opts.host});
        }
        try { launchAgent(vault, true); }
        catch { throw new Error('已配对，未能安装后台任务。请运行 mdbrain peer start 重试。'); }
        const status = peerReport(vault);
        console.log('已配对并启用自动同步。' + (status?.conflicts ?
          '有 ' + status.conflicts + ' 处冲突，请运行 mdbrain peer conflicts。' : ''));
        return;
      }
      if (!link) throw new Error('请先运行 mdbrain peer pair 或 join');
      if (action === 'remove') {
        setLink(vault, null);
        launchAgent(vault, false);
        console.log('本机已解除配对，保留已同步的记忆。请在另一台 Mac 上也执行 mdbrain peer remove。');
      } else if (action === 'serve') await serve(vault, link);
      else if (action === 'start') launchAgent(vault, true);
      else {
        const result = await sync(vault, link, opts.host);
        console.log('同步完成，本机变更 ' + result.changed + ' · 冲突 ' + result.conflicts);
      }
    });
  }
}
