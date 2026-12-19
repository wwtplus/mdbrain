import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backupFileBeforeModify, ensureSymlink } from '../src/core/symlink.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-symlink-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('symlink & backup safety', () => {
  it('creates symlink and stays idempotent on repeat calls', () => {
    const dir = makeTempDir();
    const src = path.join(dir, 'CORE.md');
    const dst = path.join(dir, 'agent', 'CLAUDE.md');
    fs.writeFileSync(src, '# CORE\n', 'utf8');

    const first = ensureSymlink(src, dst);
    expect(first.status).toBe('linked');
    expect(fs.lstatSync(dst).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(dst, 'utf8')).toBe('# CORE\n');

    const second = ensureSymlink(src, dst);
    expect(second.status).toBe('unchanged');
  });

  it('backs up existing regular file before creating symlink', () => {
    const dir = makeTempDir();
    const src = path.join(dir, 'CORE.md');
    const dst = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(src, '# CORE\n', 'utf8');
    fs.writeFileSync(dst, '# User Original Rules\n', 'utf8');

    const res = ensureSymlink(src, dst, { now: new Date('2026-12-13T15:30:00Z') });
    expect(res.status).toBe('backed_up_and_linked');
    expect(res.backupPath).toBeTruthy();
    expect(fs.existsSync(res.backupPath!)).toBe(true);
    expect(fs.readFileSync(res.backupPath!, 'utf8')).toBe('# User Original Rules\n');
    expect(fs.lstatSync(dst).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(dst, 'utf8')).toBe('# CORE\n');
  });

  it('does not touch filesystem in dry-run mode', () => {
    const dir = makeTempDir();
    const src = path.join(dir, 'CORE.md');
    const dst = path.join(dir, 'AGENTS.md');
    fs.writeFileSync(src, '# CORE\n', 'utf8');
    fs.writeFileSync(dst, '# Original\n', 'utf8');

    const res = ensureSymlink(src, dst, { dryRun: true });
    expect(res.status).toBe('would_backup_and_link');
    expect(res.backupPath).toBeTruthy();
    expect(fs.existsSync(res.backupPath!)).toBe(false);
    expect(fs.lstatSync(dst).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(dst, 'utf8')).toBe('# Original\n');
  });

  it('copies existing file before in-place modification', () => {
    const dir = makeTempDir();
    const cfg = path.join(dir, 'config.json');
    fs.writeFileSync(cfg, '{"a":1}\n', 'utf8');

    const backup = backupFileBeforeModify(cfg);
    expect(backup).toBeTruthy();
    expect(fs.existsSync(backup!)).toBe(true);
    expect(fs.readFileSync(backup!, 'utf8')).toBe('{"a":1}\n');
  });
});
