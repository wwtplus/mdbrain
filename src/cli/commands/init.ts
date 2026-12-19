import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import { openMemoryIndex } from '../../core/index-db.js';
import { initVault } from '../../core/vault.js';

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('Initialize the local mdbrain Markdown vault, CORE.md, Git repo, and FTS5 index')
    .option('-p, --path <dir>', 'Vault directory path (default: ~/mdbrain)')
    .option('--no-git', 'Skip running git init inside the vault')
    .option('--no-rc', 'Skip updating ~/.mdbrainrc with the vault path')
    .action((opts: { path?: string; git?: boolean; rc?: boolean }) => {
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      const result = initVault(vaultPath, {
        initGit: opts.git !== false,
        updateGlobalRc: opts.rc !== false,
      });

      const db = openMemoryIndex(result.vaultPath);
      const stats = db.syncIndex();
      db.close();

      console.log(`Initialized mdbrain vault at: ${result.vaultPath}`);
      if (result.createdDirs.length > 0) {
        console.log(`  Created directories: ${result.createdDirs.join(', ')}`);
      }
      console.log(`  CORE.md: ${result.coreCreated ? 'created' : 'already exists (kept)'}`);
      console.log(`  .gitignore: ${result.gitignoreCreated ? 'created' : 'already exists (kept)'}`);
      console.log(`  Config: ${result.configPath}`);
      if (result.globalRcPath) {
        console.log(`  Global pointer: ${result.globalRcPath}`);
      }
      if (result.gitInitialized) {
        console.log('  Git repository: initialized');
      }
      console.log(`  FTS5 index: ${stats.total} document(s) indexed`);
      console.log('\nNext step: run `mdbrain sync --dry-run` to preview agent integration.');
    });
}
