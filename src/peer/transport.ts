import fs from 'node:fs';
import os from 'node:os';
import tls from 'node:tls';
import dgram from 'node:dgram';
import { isIPv4 } from 'node:net';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { local, readLink, setLink, type Link } from './store.js';
import { snapshot, delta, apply } from './files.js';

export const port = 43672;
const maxFrame = 32 * 1024 * 1024;
const discovery = 'mdbrain/1';
const interfaces = () => Object.entries(os.networkInterfaces()).filter(([name]) => !name.startsWith('utun')).flatMap(([,list]) =>
  (list ?? []).filter(i => i.family === 'IPv4' && !i.internal));
const octets = (addr: string) => addr.split('.').map(Number);

export function lan(host: string) {
  if (host === '127.0.0.1') return true;
  if (!isIPv4(host) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host)) return false;
  const ip = octets(host);
  return interfaces().some(i => {
    const self = octets(i.address);
    return octets(i.netmask).every((mask, n) => (ip[n] & mask) === (self[n] & mask));
  });
}

export async function discover(kind: string) {
  const udp = dgram.createSocket('udp4');
  try {
    udp.bind(0);
    await once(udp, 'listening');
    udp.setBroadcast(true);
    const reply = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('未发现对端，请检查局域网权限或使用 --host 指定局域网 IP')), 2500);
      udp.on('message', (msg, from) => {
        if (msg.toString() === discovery + '/' + kind && lan(from.address) &&
            !interfaces().some(i => i.address === from.address)) {
          clearTimeout(timer);
          resolve(from.address);
        }
      });
      udp.on('error', () => { clearTimeout(timer); reject(new Error('局域网发现失败')); });
    });
    for (const i of interfaces()) {
      if (!lan(i.address)) continue;
      const ip = octets(i.address);
      const broadcast = octets(i.netmask).map((mask, n) => ip[n] | (255 ^ mask)).join('.');
      udp.send(discovery + '/find/' + kind, port, broadcast, () => {});
    }
    return await reply;
  } finally { udp.close(); }
}

export function identity(vault: string) {
  const dir = local(vault, '');
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const keyFile = local(vault, 'key.pem');
  const certFile = local(vault, 'cert.pem');
  if (!fs.existsSync(keyFile) && !fs.existsSync(certFile) && !readLink(vault)) {
    execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-sha256', '-days', '3650', '-subj', '/CN=mdbrain', '-keyout', keyFile, '-out', certFile],
    {stdio: 'ignore', timeout: 15000});
    fs.chmodSync(keyFile, 0o600);
  }
  const cert = fs.readFileSync(certFile);
  const key = fs.readFileSync(keyFile);
  const id = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
  return { cert, key, id };
}

export type Confirm = (check: string, signal: AbortSignal) => Promise<boolean>;
interface Pairing { code: string; confirm: Confirm; host?: string; signal?: AbortSignal }
interface Session {
  vault: string;
  client: boolean;
  id: string;
  pairing?: Pairing;
}

async function exchange(socket: tls.TLSSocket, options: Session) {
  const { vault, client, id, pairing } = options;
  const remote = socket.getPeerCertificate()?.fingerprint256?.replaceAll(':', '').toLowerCase();
  const saved = readLink(vault);
  if (!remote || remote === id || (pairing ? saved : saved?.id !== id || saved.remote !== remote)) {
    throw new Error('对端身份不匹配，请检查配对');
  }
  socket.setTimeout(pairing ? 120000 : 30000, () => socket.destroy());
  const cancel = new AbortController();
  const abort = () => socket.destroy();
  pairing?.signal?.addEventListener('abort', abort, {once:true});
  socket.on('close', () => {
    cancel.abort();
    pairing?.signal?.removeEventListener('abort', abort);
  });
  let trusted = Boolean(saved);
  const chunks = socket.iterator({destroyOnReturn: false});
  let buf = Buffer.alloc(0);
  function send(data: unknown) {
    const body = Buffer.from(JSON.stringify(data));
    if (body.length > maxFrame) throw new Error('单次传输超过 32 MiB');
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    socket.write(size);
    socket.write(body);
  }
  async function receive() {
    async function fill(size: number) {
      const parts = [buf];
      let length = buf.length;
      while (length < size) {
        const {value, done} = await chunks.next();
        if (done) throw new Error('对端断开，配对码或连接状态可能不正确');
        parts.push(value);
        length += value.length;
      }
      buf = Buffer.concat(parts);
    }
    await fill(4);
    const n = buf.readUInt32BE();
    if (n > maxFrame || (!trusted && n > 1024)) throw new Error('消息过大');
    await fill(n + 4);
    const data = JSON.parse(buf.subarray(4, 4 + n).toString('utf8'));
    buf = buf.subarray(4 + n);
    return data;
  }
  const link: Link = saved ?? { id, remote, initiator: client, host: pairing?.host };
  if (pairing) {
    if (client) {
      send(pairing.code);
      if (await receive() !== 'verify') throw new Error('配对失败');
    } else {
      if (await receive() !== pairing.code) throw new Error('配对码错误');
      send('verify');
    }
    // The user compares the same channel binding on both terminals before trusting any files.
    const check = socket.exportKeyingMaterial(6, 'EXPORTER-mdbrain-pair-v1', Buffer.alloc(0)).toString('hex');
    if (!await pairing.confirm(check, cancel.signal) || socket.destroyed) throw new Error('配对已取消');
    send('confirmed');
    if (await receive() !== 'confirmed') throw new Error('对端未确认');
    if (pairing.signal?.aborted) throw new Error('配对超时');
    pairing.signal?.removeEventListener('abort', abort);
    setLink(vault, link);
    trusted = true;
  }
  socket.setTimeout(30000);
  const scan = snapshot(vault, link);
  send(scan.manifest);
  const manifest = await receive();
  send(delta(scan, manifest));
  const result = apply(scan, manifest, await receive());
  send('done');
  if (await receive() !== 'done') throw new Error('对端未完成同步');
  return result;
}

export async function connect(vault: string, host: string, pairing?: Pairing, tcpPort = port) {
  if (!lan(host)) throw new Error('仅允许直连同一局域网的 IPv4 地址');
  const {id, cert, key} = identity(vault);
  // Self-signed certificates: verify the pinned peer in exchange before any vault data.
  const socket = tls.connect({ host, port: tcpPort, cert, key, rejectUnauthorized: false, minVersion: 'TLSv1.3' });
  socket.on('error', () => {});
  socket.setTimeout(8000, () => socket.destroy(new Error('连接超时')));
  try {
    await once(socket, 'secureConnect');
    const result = await exchange(socket, {vault, client: true, id, pairing});
    socket.end();
    return result;
  } catch (err) { socket.destroy(); throw err; }
}

export async function listen(vault: string, pairing?: Pairing, tcpPort = port) {
  const {id, cert, key} = identity(vault);
  const udp = dgram.createSocket('udp4');
  let busy = false;
  let attempts = 0;
  const kind = pairing ? 'pair' : 'sync/' + id.slice(0, 12);
  const server = tls.createServer({ cert, key, requestCert: true, rejectUnauthorized: false,
    minVersion: 'TLSv1.3', handshakeTimeout: 8000 }, async socket => {
    socket.on('error', () => {});
    if (busy || pairing?.signal?.aborted || !lan(socket.remoteAddress ?? '') || (pairing && attempts >= 5)) return socket.destroy();
    busy = true;
    attempts++;
    try {
      const result = await exchange(socket, {vault, client: false, id, pairing});
      socket.end();
      server.emit('synced', result);
    } catch (err) {
      socket.destroy();
      if (pairing && (attempts >= 5 || readLink(vault) || (err instanceof Error && err.message === '配对已取消'))) {
        server.emit('failed', err);
      }
    } finally { busy = false; }
  });
  server.maxConnections = 8;
  server.listen(tcpPort, tcpPort ? '0.0.0.0' : '127.0.0.1');
  await once(server, 'listening');
  if (tcpPort) {
    udp.on('message', (msg, from) => {
      if (lan(from.address) && msg.toString() === discovery + '/find/' + kind)
        udp.send(discovery + '/' + kind, from.port, from.address, () => {});
    });
    udp.bind(port, '0.0.0.0');
    try { await once(udp, 'listening'); }
    catch (err) { server.close(); throw err; }
    udp.on('error', () => {});
    server.on('close', () => udp.close());
  }
  return server;
}
