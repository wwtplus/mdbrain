import os from 'node:os';
import { antigravityAdapter } from './antigravity.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapter } from './codex.js';
import { deepseekHarnessAdapter } from './deepseek-harness.js';
import { gitAdapter } from './git.js';
import { workbuddyAdapter } from './workbuddy.js';
import { opencodeAdapter } from './opencode.js';
import type { CollectOptions, LogAdapter, LogSourceId, UnifiedSession } from './types.js';

export interface CollectAllResult {
  sessions: UnifiedSession[];
  sourcesChecked: LogSourceId[];
  warnings: string[];
}

export function getDefaultAdapters(): LogAdapter[] {
  return [
    claudeCodeAdapter,
    codexAdapter,
    antigravityAdapter,
    opencodeAdapter,
    deepseekHarnessAdapter,
    workbuddyAdapter,
  ];
}

export function collectAllSessions(
  options: CollectOptions & {
    adapters?: LogAdapter[];
    includeGit?: boolean;
    gitRepos?: string[];
  },
): CollectAllResult {
  const homeDir = options.homeDir ?? os.homedir();
  const adapters = options.adapters ?? getDefaultAdapters();
  const sessions: UnifiedSession[] = [];
  const sourcesChecked: LogSourceId[] = [];
  const warnings: string[] = [];

  for (const adapter of adapters) {
    try {
      if (!adapter.detect(homeDir)) {
        continue;
      }
      sourcesChecked.push(adapter.id);
      const collected = adapter.collect({
        date: options.date,
        homeDir,
      });
      sessions.push(...collected);
    } catch (err) {
      warnings.push(
        `Adapter "${adapter.displayName}" failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Auto-discover git repos from session cwds + explicitly configured repos
  if (options.includeGit !== false) {
    const repoSet = new Set<string>(options.gitRepos ?? []);
    for (const s of sessions) {
      if (s.cwd) {
        repoSet.add(s.cwd);
      }
    }
    if (repoSet.size > 0) {
      sourcesChecked.push('git');
      try {
        const gitSessions = gitAdapter.collect({
          date: options.date,
          homeDir,
          extraPaths: Array.from(repoSet),
        });
        sessions.push(...gitSessions);
      } catch (err) {
        warnings.push(
          `Adapter "Git Log" failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  sessions.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return { sessions, sourcesChecked, warnings };
}
