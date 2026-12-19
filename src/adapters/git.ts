import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  getLocalDateBounds,
  projectNameFromCwd,
  type CollectOptions,
  type LogAdapter,
  type UnifiedSession,
} from './types.js';

function isGitRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'));
}

export function collectGitLogForRepo(repoPath: string, dateYmd: string): UnifiedSession | null {
  const resolved = path.resolve(repoPath);
  if (!fs.existsSync(resolved) || !isGitRepo(resolved)) {
    return null;
  }

  const bounds = getLocalDateBounds(dateYmd);
  const sinceIso = new Date(bounds.startMs).toISOString();
  const untilIso = new Date(bounds.endMs).toISOString();

  let output = '';
  try {
    output = execFileSync(
      'git',
      [
        'log',
        `--since=${sinceIso}`,
        `--until=${untilIso}`,
        '--pretty=format:%H%x1f%aI%x1f%s',
        '--name-only',
      ],
      { cwd: resolved, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch {
    return null;
  }

  const blocks = output
    .split('\n\n')
    .map((b) => b.trim())
    .filter(Boolean);

  if (blocks.length === 0) {
    return null;
  }

  const commits: Array<{ hash: string; time: string; subject: string; files: string[] }> = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter(Boolean);
    const header = lines[0]?.split('\x1f');
    if (!header || header.length < 3) continue;
    commits.push({
      hash: header[0].slice(0, 8),
      time: header[1],
      subject: header[2],
      files: lines.slice(1).map((f) => f.trim()).filter(Boolean),
    });
  }

  if (commits.length === 0) {
    return null;
  }

  const summaryLines = commits.map((c) => `- [${c.hash}] ${c.subject}`);
  const allFiles = Array.from(new Set(commits.flatMap((c) => c.files))).slice(0, 30);
  const newestTime = commits[0].time;
  const oldestTime = commits[commits.length - 1].time;

  return {
    id: `git:${resolved}:${dateYmd}`,
    source: 'git',
    sourceLabel: 'Git',
    project: projectNameFromCwd(resolved),
    cwd: resolved,
    startedAt: oldestTime,
    updatedAt: newestTime,
    watermark: `${commits[0].hash}:${commits.length}`,
    turns: [
      {
        role: 'assistant',
        text: `Git commits (${commits.length}):\n${summaryLines.join('\n')}`,
        timestamp: newestTime,
        filesTouched: allFiles.length > 0 ? allFiles : undefined,
      },
    ],
  };
}

export const gitAdapter: LogAdapter = {
  id: 'git',
  displayName: 'Git Log',
  detect(): boolean {
    return true;
  },
  collect(options: CollectOptions): UnifiedSession[] {
    const repoPaths = options.extraPaths ?? [];
    const seen = new Set<string>();
    const sessions: UnifiedSession[] = [];

    for (const repo of repoPaths) {
      const resolved = path.resolve(repo);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      const session = collectGitLogForRepo(resolved, options.date);
      if (session) {
        sessions.push(session);
      }
    }

    return sessions;
  },
};
