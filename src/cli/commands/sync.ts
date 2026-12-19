import type { Command } from 'commander';
import { resolveVaultPath } from '../../core/config.js';
import { syncAllAgents, type AgentId } from '../../core/sync.js';

const VALID_AGENTS = new Set<AgentId>([
  'claude-code',
  'codex',
  'antigravity',
  'opencode',
  'deepseek-harness',
]);

export function registerSyncCommand(program: Command): void {
  program
    .command('sync')
    .description('Detect local AI agents and sync CORE.md, approved skills/, and MCP config')
    .option('-p, --path <dir>', 'Vault directory path')
    .option('--dry-run', 'Preview all planned symlinks, backups, and MCP updates without writing')
    .option(
      '--agent <names...>',
      'Limit sync to specific agent(s): claude-code, codex, antigravity, opencode',
    )
    .action((opts: { path?: string; dryRun?: boolean; agent?: string[] }) => {
      const vaultPath = resolveVaultPath({ vaultPath: opts.path });
      let agents: AgentId[] | undefined;

      if (opts.agent && opts.agent.length > 0) {
        const invalid = opts.agent.filter((a) => !VALID_AGENTS.has(a as AgentId));
        if (invalid.length > 0) {
          console.error(
            `Unknown agent(s): ${invalid.join(', ')}. Valid values: claude-code, codex, antigravity, opencode`,
          );
          process.exitCode = 1;
          return;
        }
        agents = opts.agent as AgentId[];
      }

      const result = syncAllAgents({
        vaultPath,
        dryRun: Boolean(opts.dryRun),
        agents,
      });

      const header = result.dryRun
        ? `[DRY RUN] Sync plan for vault: ${result.vaultPath}`
        : `Synced vault: ${result.vaultPath}`;
      console.log(header);
      console.log(
        `Approved skills (${result.approvedSkills.length}): ${
          result.approvedSkills.length > 0 ? result.approvedSkills.join(', ') : '(none)'
        }`,
      );

      for (const agent of result.agents) {
        console.log(`\n[${agent.displayName}] ${agent.detected ? 'detected' : 'not detected (skipped)'}`);
        if (!agent.detected) {
          continue;
        }

        if (agent.rule) {
          const backupNote = agent.rule.backupPath ? ` (backup: ${agent.rule.backupPath})` : '';
          console.log(`  Rule:  ${agent.rule.status} -> ${agent.rule.targetPath}${backupNote}`);
        }

        if (agent.skills.length > 0) {
          for (const skill of agent.skills) {
            const backupNote = skill.result.backupPath ? ` (backup: ${skill.result.backupPath})` : '';
            console.log(
              `  Skill[${skill.name}]: ${skill.result.status} -> ${skill.result.targetPath}${backupNote}`,
            );
          }
        }

        if (agent.mcp) {
          const backupNote = agent.mcp.backupPath ? ` (backup: ${agent.mcp.backupPath})` : '';
          const errorNote = agent.mcp.error ? ` [ERROR: ${agent.mcp.error}]` : '';
          console.log(
            `  MCP:   ${agent.mcp.status} -> ${agent.mcp.configPath}${backupNote}${errorNote}`,
          );
        }
      }
    });
}
