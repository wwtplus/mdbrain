# mdbrain — Project Agent Instructions

## 1. Project Positioning & Guardrails
- **Local-First Markdown Brain**: Pure local Markdown + SQLite FTS5 + stdio MCP. Do not introduce cloud dependencies, heavy vector databases, or third-party note-app lock-in.
- **Target Agents**: Maintain first-class support for Claude Code, Codex, Antigravity, OpenCode, and DeepSeek Harness (`dsh`).
- **Safety First**: Always create `*.bak.<timestamp>` backups before symlinking or modifying any existing user configuration file. Never silently overwrite user files.
- **Token Discipline**: Keep `CORE.md` concise (< 200 lines) with on-demand MCP retrieval and a bounded Hot Memory Map (<= 15 lines).

## 2. Documentation Sync Rule (Mandatory)
- **加功能或改动架构时，务必同步更新文档**：Whenever adding a CLI command, changing module layout, introducing config options, or updating workflows, update the relevant documentation in the **same change**:
  - `README.md` — CLI quick reference & user-facing overview
  - `docs/PRD.md` — Functional requirements & milestone checklist
  - `docs/ARCHITECTURE.md` — Source tree, module design, and data/log schemas

## 3. Verification Before Completion
- Always run `pnpm typecheck && pnpm build && pnpm test` after code changes and confirm all tests pass before claiming completion.
