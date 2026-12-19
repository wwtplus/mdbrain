import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pkg from '../../package.json' with { type: 'json' };

export const VERSION = pkg.version;
export const STABLE = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;
const registry = 'https://registry.npmjs.org/';

export function isNewer(current: string, latest: string): boolean {
  if (!STABLE.test(current) || !STABLE.test(latest)) return false;
  const from = current.split('.').map(Number);
  const to = latest.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (to[i] !== from[i]) return to[i] > from[i];
  }
  return false;
}

export async function latestVersion(automatic: boolean): Promise<string> {
  const response = await fetch(registry + pkg.name + '/latest', {
    redirect: 'error', signal: AbortSignal.timeout(automatic ? 3000 : 15000),
  });
  if (!response.ok) throw new Error('Registry unavailable');
  const info = await response.json() as { name?: string; version?: string };
  if (info.name !== pkg.name || typeof info.version !== 'string' || !STABLE.test(info.version)) {
    throw new Error('Invalid stable release');
  }
  return info.version;
}

function execute(file: string, args: string[], timeout: number): string {
  return execFileSync(file, args, {
    cwd: os.homedir(), timeout, killSignal: 'SIGKILL', encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function matchesPackage(dir: string, version: string): boolean {
  const info = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return info.name === pkg.name && info.version === version;
}

// The npm bin is normally a symlink. The package directory must not be one.
export function globalPackage(entry = process.argv[1]): string | undefined {
  try {
    const actual = fs.realpathSync(entry);
    if (!actual.endsWith(path.sep + path.join('node_modules', pkg.name, pkg.bin.mdbrain))) return;
    const root = fs.realpathSync(execute('npm', ['root', '-g'], 3000));
    const dir = path.join(root, pkg.name);
    if (actual !== path.join(dir, pkg.bin.mdbrain) || fs.lstatSync(dir).isSymbolicLink()) return;
    if (fs.existsSync(path.join(dir, '.git')) || !matchesPackage(dir, VERSION)) return;
    return dir;
  } catch {
    return undefined;
  }
}

export function verifyInstallation(dir: string, version: string): boolean {
  try {
    return !fs.lstatSync(dir).isSymbolicLink() && matchesPackage(dir, version) &&
      execute(process.execPath, [path.join(dir, pkg.bin.mdbrain), '--version'], 10000) === version;
  } catch {
    return false;
  }
}

export function installVersion(version: string) {
  if (!STABLE.test(version)) throw new Error('Expected a stable version.');
  execute('npm', [
    'install', '-g', pkg.name + '@' + version, '--registry=' + registry,
    '--engine-strict', '--no-fund', '--no-audit', '--no-update-notifier',
  ], 180_000);
}
