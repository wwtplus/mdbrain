# mdbrain installation guide for AI assistants

帮助用户在本机安装并验证 mdbrain。用用户的语言沟通，先给出一份具体计划，确认后再接入客户端和启用整理。每一步都以实际命令结果为准。

Use the user's language. Inspect first, present one concrete plan, and get approval before configuring clients or enabling digests. Report only what you verified.

## 1. Check the machine and the installed CLI

Use a local terminal. Check the OS, Node.js, npm, Git and any existing installation.

```sh
node --version
npm --version
git --version
mdbrain --version
mdbrain --help
```

- Node.js 20+ and npm are needed for the npm installation. Git is optional. System scheduling supports macOS launchd and Linux cron. Do not promise native Windows scheduling.
- When the user has requested installation and mdbrain is missing, use `npm install -g mdbrain-cli`. Respect local permissions. Do not use sudo or silently replace a linked checkout or another package manager's installation.
- If an existing version lacks `doctor` or `setup`, use the user's original installation method to upgrade with their authorization. Recheck help. If still missing, explain the version gap. The legacy interactive flow is `mdbrain init`, `mdbrain sync --dry-run`, `mdbrain sync`, then `mdbrain status`. A non-interactive `init --yes` alone does not configure a model or schedule.

## 2. Inspect and propose

```sh
mdbrain doctor --json
mdbrain setup --dry-run --json
```

Use the same `--path <dir>` on every vault command if requested. The setup command makes this the default vault. Preserve existing notes, settings, client opt-outs and jobs. If the CLI reports an error, fix the specific prerequisite before applying. Do not print environment dumps, read login tokens, or ask for an API key in chat.

Present the following in one short plan.

- Vault path and any change of default. List detected clients and proposed file changes. Existing client rules may be moved to timestamped backups and replaced with links. Select only authorized clients.
- Suggest a signed-in Codex CLI or Antigravity CLI when available. A runnable binary is not proof of login or inference. Offer Current Agent for a trusted MCP client, local Ollama with an installed model, a saved API configuration, or offline digests. For new API setups, the user supplies a key privately in their local environment.
- Explain that `--agents` controls sync only. Digest collection may include other supported local sessions. Model tests use a fixed prompt. Real digests can send redacted conversation excerpts, project names, file paths, commands and Git activity to the chosen provider and consume quota. Current Agent allows all MCP clients connected to this vault to request digest material and submit reports. Offline mode runs locally without inference.
- Discuss the schedule, update preference (shared across vaults) and digest alerts. A new model setup can run every 3 hours after 15 idle minutes. Scheduled processes may lack shell environment variables. Current Agent uses client-managed scheduling. Use `--no-schedule` to leave existing jobs alone. It does not remove them.
- Preview again with the exact chosen options. Confirm the plan once with the user before applying. Do not silently select a different provider on failure.

## 3. Apply the approved choices

Example for two detected clients and a ChatGPT login. Substitute the agreed options. Start with a preview.

```sh
mdbrain setup --agents codex,workbuddy --digest codex --interval-hours 3 --idle-minutes 15 --updates auto --notifications on --dry-run --json
```

After approval only, replace `--dry-run` with `--yes`. Leave the other flags unchanged. Use `--updates auto` only for a verified global npm install. Other examples to preview:

```sh
mdbrain setup --agents workbuddy --digest agent --dry-run --json
mdbrain setup --digest ollama --model qwen3:8b --no-schedule --dry-run --json
mdbrain setup --digest existing --dry-run --json
mdbrain setup --digest offline --no-schedule --updates off --dry-run --json
```

Exit 2 with `needsConfirmation` means no plan was applied. Exit 1 means a check or step failed. Inspect the error and current state before retrying. A failed model test stops before setup writes. Later failures can leave earlier steps completed. Do not delete or reset the vault.

## 4. Verify and report

```sh
mdbrain status --json
```

- Read `checks`, `pending` and `plan.warnings` from setup. Verify the vault, FTS5, selected client rules, skills, MCP settings, model result, schedule, updates and alerts. Explicit model setup already ran a fixed test. Avoid duplicate quota charges. If another test is needed and authorized, use `mdbrain status --test --json`.
- Configuration does not prove a live MCP connection. If available, call the mdbrain MCP tool `list_recent` with a small limit. Do not reproduce private notes. If needed, ask the user to restart the client, trust mdbrain in WorkBuddy and open a new session. For WorkBuddy scheduling, `mdbrain schedule workbuddy` prints instructions only.
- A configured job has not necessarily run. Check `digest.lastScheduled` and `digest.lastSuccess`. Never trigger a real digest merely to test installation without consent. Mark an unobserved first run as pending.
- Finish with a short list of verified checks, failed checks and pending user actions. Include the vault path, selected clients and next schedule if known. Do not expose private logs, tokens or session contents.
