import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import { openMemoryIndex } from '../../core/index-db.js';
import { appendLogEvent } from '../../core/logger.js';
import { updateCoreMemoryMap } from '../../core/memory-map.js';

export function registerReindexCommand(program: Command): void {
  program
    .command('reindex')
    .description('Incrementally sync or fully rebuild the local SQLite FTS5 index')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('--full', 'Drop and rebuild the entire FTS5 index from Markdown files')
    .action((opts: { path?: string; full?: boolean }) => {
      const startedAt = Date.now();
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      const mapRes = updateCoreMemoryMap(vaultPath);
      const db = openMemoryIndex(vaultPath);
      try {
        const stats = opts.full ? db.rebuild() : db.syncIndex();
        const mode = opts.full ? 'full' : 'incremental';
        appendLogEvent(vaultPath, {
          type: 'reindex',
          status: 'ok',
          trigger: 'manual',
          durationMs: Date.now() - startedAt,
          details: { mode, ...stats, memoryMapUpdated: mapRes.updated },
        });
        console.log(`${opts.full ? 'Full rebuild' : 'Incremental sync'} complete for ${vaultPath}`);
        console.log(
          `  Total: ${stats.total} | Added: ${stats.added} | Updated: ${stats.updated} | Removed: ${stats.removed} | Unchanged: ${stats.unchanged}`,
        );
        if (mapRes.updated) {
          console.log(
            `  Hot Memory Map updated in CORE.md (${mapRes.entryCount} topic(s), ${mapRes.dailyCount} recent daily digest(s))`,
          );
        }
      } finally {
        db.close();
      }
    });
}
