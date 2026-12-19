import fs from 'node:fs';
import path from 'node:path';

export type SymlinkStatus =
  | 'unchanged'
  | 'linked'
  | 'backed_up_and_linked'
  | 'would_link'
  | 'would_backup_and_link';

export interface SymlinkResult {
  status: SymlinkStatus;
  sourcePath: string;
  targetPath: string;
  backupPath?: string;
}

export function formatBackupTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

export function buildBackupPath(filePath: string, date = new Date()): string {
  const base = `${filePath}.bak.${formatBackupTimestamp(date)}`;
  if (!fs.existsSync(base)) {
    return base;
  }
  let counter = 1;
  while (fs.existsSync(`${base}.${counter}`)) {
    counter += 1;
  }
  return `${base}.${counter}`;
}

function lstatSafe(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

function resolvesToSameTarget(linkPath: string, expectedSource: string): boolean {
  try {
    const rawLink = fs.readlinkSync(linkPath);
    const resolvedLink = path.resolve(path.dirname(linkPath), rawLink);
    const resolvedExpected = path.resolve(expectedSource);
    if (resolvedLink === resolvedExpected) {
      return true;
    }
    if (fs.existsSync(resolvedLink) && fs.existsSync(resolvedExpected)) {
      return fs.realpathSync(resolvedLink) === fs.realpathSync(resolvedExpected);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Safely creates a symlink from `targetPath` -> `sourcePath`.
 * If `targetPath` already exists and is not already pointing to `sourcePath`,
 * moves it to `<targetPath>.bak.<timestamp>` first. Never silently overwrites.
 */
export function ensureSymlink(
  sourcePath: string,
  targetPath: string,
  options?: { dryRun?: boolean; now?: Date },
): SymlinkResult {
  const resolvedSource = path.resolve(sourcePath);
  const resolvedTarget = path.resolve(targetPath);
  const dryRun = options?.dryRun ?? false;
  const now = options?.now ?? new Date();

  const existing = lstatSafe(resolvedTarget);

  if (existing) {
    if (existing.isSymbolicLink() && resolvesToSameTarget(resolvedTarget, resolvedSource)) {
      return {
        status: 'unchanged',
        sourcePath: resolvedSource,
        targetPath: resolvedTarget,
      };
    }

    const backupPath = buildBackupPath(resolvedTarget, now);
    if (dryRun) {
      return {
        status: 'would_backup_and_link',
        sourcePath: resolvedSource,
        targetPath: resolvedTarget,
        backupPath,
      };
    }

    fs.renameSync(resolvedTarget, backupPath);
    fs.symlinkSync(resolvedSource, resolvedTarget);
    return {
      status: 'backed_up_and_linked',
      sourcePath: resolvedSource,
      targetPath: resolvedTarget,
      backupPath,
    };
  }

  if (dryRun) {
    return {
      status: 'would_link',
      sourcePath: resolvedSource,
      targetPath: resolvedTarget,
    };
  }

  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  fs.symlinkSync(resolvedSource, resolvedTarget);
  return {
    status: 'linked',
    sourcePath: resolvedSource,
    targetPath: resolvedTarget,
  };
}

/**
 * Creates a backup copy of an existing file before modifying it in place.
 * Returns the backup path, or undefined if the file does not exist yet.
 */
export function backupFileBeforeModify(
  filePath: string,
  options?: { dryRun?: boolean; now?: Date },
): string | undefined {
  const resolved = path.resolve(filePath);
  const stat = lstatSafe(resolved);
  if (!stat) {
    return undefined;
  }

  const backupPath = buildBackupPath(resolved, options?.now ?? new Date());
  if (!options?.dryRun) {
    fs.copyFileSync(resolved, backupPath);
  }
  return backupPath;
}
