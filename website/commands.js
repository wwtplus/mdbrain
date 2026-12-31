// Each row holds the literal CLI syntax followed by its Chinese and English descriptions.
const groups = [
  ['基础使用', 'Basics', ['doctor', 'setup', 'init', 'sync', 'status']],
  ['记忆管理', 'Memory', ['digest', 'reindex']],
  ['局域网同步', 'LAN sync', ['peer', 'peer pair', 'peer join', 'peer list', 'peer sync', 'peer conflicts', 'peer start', 'peer serve', 'peer remove']],
  ['自动化', 'Automation', ['schedule', 'schedule install', 'schedule workbuddy', 'schedule status', 'schedule uninstall']],
  ['运行监控', 'Monitoring', ['logs']],
  ['版本管理', 'Updates', ['update']],
  ['高级集成', 'Integration', ['mcp']],
  ['通用帮助', 'General', ['help']],
];

const vaultPath = ['-p, --path <dir>', '指定知识库目录。省略时依次查找 MDBRAIN_VAULT、~/.mdbrainrc 和 ~/mdbrain/。', 'Choose a vault. Defaults, in order, to MDBRAIN_VAULT, the path in ~/.mdbrainrc or ~/mdbrain/.'];
const helpOption = ['-h, --help', '显示当前命令的帮助。', 'Show help for this command.'];
const jsonOutput = ['--json', '输出 JSON，方便脚本读取。', 'Print JSON for use in scripts.'];

const peerHost = ['--host <ip>', '指定同一局域网的 IPv4 地址，跳过自动发现。', 'Use the other Mac’s LAN IPv4 address instead of discovery.'];
const commands = {
  peer: {
    title: ['两台 Mac 共享记忆', 'Share memories between two Macs'],
    summary: ['两台 Mac 在同一局域网且都在线时，每分钟尝试双向同步核心规则、日报、月报、项目、笔记和已审核技能的 Markdown。原始会话、模型配置和索引留在本机。', 'While both Macs are on the same LAN, mdbrain checks every minute for changes to rules, daily and monthly digests, projects, notes and approved skill Markdown. Raw chats, model settings and indexes stay local.'],
    children: groups.find(group => group[2][0] === 'peer')[2].slice(1),
    options: [], examples: [['--help', '查看设备命令', 'List device commands']],
    note: ['修改和删除都会同步。只与可信的 Mac 配对。', 'Edits and deletions propagate. Only pair with a trusted Mac.'],
  },
  'peer pair': {
    title: ['发起配对', 'Start pairing'],
    summary: ['在第一台 Mac 上生成五分钟有效的配对码。两台终端显示的校验串一致时，分别输入 yes。', 'Generate a five-minute code on the first Mac. Type yes on both Macs only if the verification strings match.'],
    options: [vaultPath], examples: [['', '等待另一台 Mac', 'Wait for the other Mac']],
  },
  'peer join': {
    title: ['加入配对', 'Join the other Mac'],
    summary: ['输入第一台 Mac 的临时码。确认后双向同步，并安装登录后台任务。', 'Enter the temporary code from the first Mac. Confirmation starts a two-way sync and installs a login agent.'],
    options: [['<code>', '第一台 Mac 显示的六位数字。', 'Six digits shown on the first Mac.'], vaultPath, peerHost],
    examples: [['826391', '换成实际配对码', 'Replace with the actual code']],
  },
  'peer list': {
    title: ['查看设备', 'Show devices'],
    summary: ['查看双方设备 ID、上次同步、本地变更和冲突数。', 'Show device IDs, last sync, local changes and conflicts.'],
    options: [vaultPath], examples: [['', '检查配对', 'Check pairing']],
  },
  'peer sync': {
    title: ['立即同步', 'Sync now'],
    summary: ['在同一局域网内立即双向同步。mdbrain sync 仍负责本机助手接入。', 'Sync both ways on the LAN. Use mdbrain sync for local assistant integration.'],
    options: [vaultPath, peerHost], examples: [['', '交换最新记忆', 'Exchange changes']],
  },
  'peer conflicts': {
    title: ['查看冲突', 'List conflicts'],
    summary: ['查看分歧文件与对端副本。将两边内容整理为一致后再同步。', 'Inspect each file and the saved remote copy. Reconcile both versions and sync again.'],
    options: [vaultPath], examples: [['', '列出待处理文件', 'Show unresolved files']],
  },
  'peer start': {
    title: ['恢复后台同步', 'Restore background sync'],
    summary: ['为已配对的库重新安装或启动登录任务。', 'Reinstall or restart the login agent for a paired vault.'],
    options: [vaultPath], examples: [['', '重启登录任务', 'Restart the login agent']],
  },
  'peer serve': {
    title: ['前台运行', 'Run in the foreground'],
    summary: ['排查连接时使用。已运行后台任务时会占用同一端口。', 'For troubleshooting. The login agent uses the same port.'],
    options: [vaultPath], examples: [['', '在终端运行服务', 'Run the service in a terminal']],
  },
  'peer remove': {
    title: ['解除配对', 'Remove pairing'],
    summary: ['停止本机后台任务，保留已同步的记忆。两台 Mac 各执行一次。', 'Stop the local login agent and keep existing memories. Run once on each Mac.'],
    options: [vaultPath], examples: [['', '撤销本机信任', 'Revoke local trust']],
  },
  doctor: {
    title: ['检查安装环境', 'Check the environment'],
    summary: ['检查 Node.js、npm、Git、SQLite FTS5、知识库、客户端和定时工具。显示可用的整理方式及推荐配置。不会生成内容、写入知识库或安装任务。', 'Inspect Node.js, npm, Git, SQLite FTS5, the vault, clients and scheduler. Get a recommended setup without inference, vault writes or job installation.'],
    options: [vaultPath, jsonOutput],
    examples: [
      ['', '在安装前检查本机环境', 'Inspect local prerequisites'],
      ['--json', '让 AI 助手读取建议', 'Get recommendations for an assistant'],
    ],
    note: ['检测到客户端目录或凭据并不保证模型能响应。确认安装计划后，setup 会用固定短消息测试所选 CLI 或模型服务。', 'A local directory or credential cannot confirm inference. Once you approve setup, it tests the selected CLI or model service with a fixed prompt.'],
  },
  setup: {
    title: ['配置并验证安装', 'Set up and verify'],
    summary: ['在终端查看推荐配置，确认后创建或复用知识库，接入客户端并验证结果。保留已有偏好。非交互运行时请先预览，将同一组参数中的 --dry-run 换成 --yes 才会应用。', 'Review a plan, then initialize or reuse a vault, connect clients and verify the result. Existing preferences are kept. For scripts, review the preview and replace --dry-run with --yes to apply the same options.'],
    options: [
      ['-p, --path <dir>', '使用这个知识库并将它设为默认目录。', 'Use this vault and make it the default.'],
      ['--agents <ids>', '用英文逗号分隔客户端 ID。默认接入检测到的客户端，none 跳过同步。此项不限制日报采集范围。', 'Comma-separated client IDs. Defaults to detected clients. Use none to skip sync. This does not restrict digest sources.'],
      ['--digest <mode>', '可选 codex、agy、agent、offline、existing、ollama、openai、anthropic 或 gemini。existing 复用保存的模型。', 'Choose codex, agy, agent, offline, existing, ollama, openai, anthropic or gemini. Use existing for a saved model.'],
      ['--model <name>', 'Ollama 或 API 的模型名。密钥请在本机设置环境变量。', 'Name of the Ollama or API model. Set keys locally using environment variables.'],
      ['--interval-hours <n>', '每 1 至 24 小时检查一次。新库选择 CLI 或模型接口且系统支持时默认 3 小时。', 'Run every 1–24 hours. New CLI or API setups default to 3 hours when supported.'],
      ['--idle-minutes <n>', '会话空闲 0 至 1440 分钟后整理，默认 15 分钟。', 'Wait 0–1440 idle minutes before processing sessions. Defaults to 15.'],
      ['--no-schedule', '跳过系统定时配置，保留已有任务。', 'Skip scheduling changes and keep existing jobs.'],
      ['--updates <mode>', '所有知识库共享 auto、notify 或 off。自动安装限 npm 全局安装。', 'Use auto, notify or off across vaults. Auto-install requires a global npm installation.'],
      ['--notifications <mode>', '本库的整理异常提醒，on 或 off。', 'Turn digest alerts on or off for this vault.'],
      ['--dry-run', '仅预览，不写文件，不调用模型。', 'Preview without writing files or calling a model.'],
      ['-y, --yes', '确认方案及数据范围，启用所选整理方式。测试可能消耗额度。', 'Approve the plan and data sharing. The fixed model test may consume quota.'],
      jsonOutput,
    ],
    examples: [
      ['', '在终端确认安装计划', 'Review the interactive plan'],
      ['--dry-run --json', '预览推荐方案', 'Preview recommendations'],
      ['--agents codex,workbuddy --digest codex --interval-hours 3 --idle-minutes 15 --dry-run', '预览每 3 小时检查一次的配置', 'Preview a three-hour schedule'],
      ['--digest agent --agents workbuddy', '使用 WorkBuddy 对话整理', 'Create digests in WorkBuddy'],
      ['--digest offline --no-schedule --yes --json', '确认仅本地整理，跳过定时配置', 'Apply offline mode without changing schedules'],
    ],
    note: ['脚本未确认时退出码为 2，失败为 1。配置完成后请查看 pending 中的重启、信任与首次日报提示。', 'An unconfirmed script exits with 2. Failures exit with 1. Check pending for restarts, trust steps and the first digest.'],
  },
  init: {
    title: ['初始化知识库', 'Set up a vault'],
    summary: ['创建本地 Markdown 知识库和搜索索引，在向导里选择日报生成方式。通过 npm 全局安装后，首次设置更新偏好时按回车即可开启自动更新。再次运行可切换摘要方式，已有笔记会保留。', 'Create a local Markdown vault and search index. Choose a digest method. With a global npm install, press Enter at the first update prompt to enable automatic updates. Run the wizard again to change digest settings and keep your notes.'],
    options: [
      vaultPath,
      ['-y, --yes', '跳过交互并保留已有偏好。首次使用时默认离线摘要，更新仅提醒。', 'Skip prompts and keep existing preferences. A fresh setup uses offline digests and update notifications only.'],
      ['--no-git', '跳过知识库内的 git init。', 'Skip git init in the vault.'],
      ['--no-rc', '保留当前默认知识库，不改写 ~/.mdbrainrc。', 'Leave the default vault in ~/.mdbrainrc unchanged.'],
    ],
    examples: [
      ['', '首次使用，按提示完成配置', 'Follow the setup wizard'],
      ['--path ~/work-notes --no-rc', '创建独立的工作知识库，保留原来的默认目录', 'Create a work vault without changing the default path'],
      ['--yes --no-git', '跳过向导和 Git 初始化', 'Skip prompts and Git initialization'],
    ],
    note: ['没有 API Key？可以使用已登录的 Codex CLI 或 Antigravity CLI，也可以选择「当前 Agent」或离线摘要。', 'No API key? Use a signed-in Codex CLI or Antigravity CLI, choose Current Agent, or generate digests offline.'],
  },
  sync: {
    title: ['接入 AI 助手', 'Connect assistants'],
    summary: ['检测本机客户端，为它们链接 CORE.md 和已批准的技能，并配置 MCP。修改已有配置前会备份。同步后请重启已打开的客户端。', 'Detect local clients, link CORE.md and approved skills, and configure MCP. Existing settings are backed up before changes. Restart any open clients after syncing.'],
    options: [
      vaultPath,
      ['--dry-run', '仅查看计划创建的链接、备份和配置变更，不写入文件。', 'Preview links, backups and configuration changes without writing files.'],
      ['--agent <names...>', '只同步指定客户端，多个名称用空格分隔。可选 claude-code、codex、antigravity、opencode、deepseek-harness、workbuddy。', 'Limit sync to space-separated names. Choose from claude-code, codex, antigravity, opencode, deepseek-harness and workbuddy.'],
    ],
    examples: [
      ['', '同步所有检测到的客户端', 'Sync all detected clients'],
      ['--dry-run', '查看将改动哪些文件', 'Inspect planned file changes'],
      ['--agent workbuddy --dry-run', '预览 WorkBuddy 的配置变更', 'Preview WorkBuddy setup'],
      ['--agent workbuddy', '只接入 WorkBuddy 桌面端', 'Connect only WorkBuddy desktop'],
      ['--agent codex claude-code', '只同步 Codex 和 Claude Code', 'Sync only Codex and Claude Code'],
    ],
    note: ['请先启动一次 WorkBuddy。同步后重启，进入「专家·技能·连接器 → 连接器 → 自定义连接器」，找到 mdbrain 并点击「信任」，然后新建会话。', 'Launch WorkBuddy once before syncing. Restart it, open Experts, skills & connectors → Connectors → Custom connectors, trust mdbrain and start a new chat.'],
  },
  status: {
    title: ['检查日报与客户端状态', 'Check digest and client health'],
    summary: ['先看最近一次成功整理的时间和待处理记录。没有新增内容时，最近一次扫描可以晚于最近一次成功整理。默认只读取本地信息，模型状态参考过去 24 小时的调用结果。', 'Start with the last successful digest and pending records. A later scan may have found no new activity. The default check uses local data, including model results from the past 24 hours.'],
    options: [
      vaultPath,
      ['--days <n>', '查看近 1 至 30 天的会话、整理和 MCP 调用，默认 7 天。', 'Show sessions, digest results and MCP calls for the last 1–30 days. Defaults to 7.'],
      ['--verbose', '展开同步、连接、定时任务、MCP 工具和各模型用量。Token 只统计已上报的用量。', 'Include sync, connections, schedules, tool counts and reported token usage by model.'],
      ['--test', '给所选 CLI、模型 API 或 Ollama 发送固定短消息，可能消耗额度。不会发送会话和笔记。离线和当前 Agent 模式只检查本地状态。', 'Send a fixed prompt to the selected CLI, API or Ollama. This may use quota. No sessions or notes are sent. Offline and Current Agent modes use local checks only.'],
      jsonOutput,
    ],
    examples: [
      ['', '查看最近一次整理和定时任务', 'Check the last digest and schedule'],
      ['--days 30 --verbose', '按客户端查看近 30 天的活动', 'Review the last 30 days by client'],
      ['--test', '模型显示“待验证”时，测试能否收到预期回复', 'Check for the expected reply when the model is unverified'],
      ['--json', '导出结构化状态', 'Get a machine-readable report'],
    ],
    note: ['“已配置”表示本地文件齐全，“已连接”表示收到了活跃的 MCP 握手。首次接入 WorkBuddy 请先在客户端信任 mdbrain。启用系统定时整理并配置模型后，仍有记录待处理且连续失败 3 轮、积压超过 24 小时或错过多个周期时，mdbrain 会尝试发出桌面通知。同类问题每天最多一次，发送失败时在终端补报，恢复后再提醒。可在知识库配置中设置 digest.notifications 为 false 关闭提醒。', 'Configured means the local files are in place. Connected requires a live MCP handshake. Trust mdbrain in WorkBuddy on first use. With an OS schedule and a model configured, pending records trigger a desktop alert after 3 failed runs, a 24-hour backlog or multiple missed cycles. Each issue is reported at most once a day, with terminal fallback and a recovery notice. Set digest.notifications to false in the vault configuration to opt out.'],
  },
  digest: {
    title: ['生成工作日报', 'Create a digest'],
    summary: ['整理本地对话和相关 Git 提交，写入 daily/YYYY-MM-DD.md。默认只处理今天新增或变化的记录。使用云端服务时，脱敏后的对话摘录、路径、命令和提交信息可能发给所选服务。', 'Summarize local sessions and related Git commits in daily/YYYY-MM-DD.md. By default only new or changed activity from today is included. Cloud services may receive redacted excerpts, paths, commands and commit details.'],
    options: [
      vaultPath,
      ['-d, --date <YYYY-MM-DD>', '指定截止日期，默认为今天。', 'Set the last day to scan. Defaults to today.'],
      ['--lookback-days <n>', '含截止日期在内，连续检查多少天。默认 1 天，最多 30 天。', 'Scan consecutive days including the end date. Defaults to 1, up to 30.'],
      ['--idle-minutes <n>', '跳过最近 n 分钟内仍活跃的会话。手动运行默认 0，不跳过。', 'Skip sessions active in the last n minutes. Manual runs default to 0, with no idle filter.'],
      ['--dry-run', '只在终端查看精简、脱敏后的记录，不调用模型，也不保存日报。', 'Preview trimmed, redacted records locally without calling a model or saving a digest.'],
      ['--force', '重新处理所选日期的记录，生成时会覆盖已有日报，包括手动修改的内容。', 'Reprocess selected dates. Writing the new digests overwrites existing ones, including manual edits.'],
      ['--no-llm', '不调用模型，直接生成并保存离线日报，记录处理进度。', 'Generate and save an offline digest without calling a model. This advances processing progress.'],
      ['--trigger <source>', '标记本次运行来源。默认 manual，定时任务使用 schedule。此参数不会创建定时任务。', 'Identify the run source. Defaults to manual. Scheduled jobs use schedule. This flag does not create a job.'],
      ['--repo <paths...>', '额外包含指定 Git 仓库的提交，多个路径用空格分隔。', 'Include commits from additional Git repositories. Separate paths with spaces.'],
    ],
    examples: [
      ['', '生成今天的日报', 'Create today’s digest'],
      ['--date 2026-12-18 --lookback-days 3', '整理 12 月 16 日至 18 日的记录', 'Process December 16 through 18'],
      ['--repo . --dry-run', '包含当前仓库，在本地查看脱敏记录', 'Preview records including the current repository'],
      ['--no-llm', '保存离线日报', 'Save a digest offline'],
    ],
    note: ['默认也会扫描 WorkBuddy 本地会话。可在知识库配置中设置 agents.workbuddy 为 false，跳过该客户端的同步和采集。选择「当前 Agent」后，请在已接入的客户端中说「用 mdbrain 整理今天的工作并保存日报」。该模式下仍可用 --dry-run 预览或用 --no-llm 生成离线日报。', 'WorkBuddy conversations are included by default. Set agents.workbuddy to false in the vault configuration to skip sync and collection for this client. In Current Agent mode ask your connected assistant to “Use mdbrain to summarize today’s work and save the digest.” You can still use --dry-run for a preview or --no-llm for an offline digest.'],
  },
  reindex: {
    title: ['更新搜索索引', 'Refresh the index'],
    summary: ['手动编辑 Markdown 后，用这条命令把文件变化同步到本地 SQLite 全文索引，同时刷新 CORE.md 中的近期笔记目录。', 'After editing Markdown files, sync changes to the local SQLite search index and refresh the list of recent notes in CORE.md.'],
    options: [
      vaultPath,
      ['--full', '清空并重建整个索引，保留原始笔记。默认仅同步变化。', 'Rebuild the entire index while preserving your notes. The default is incremental sync.'],
    ],
    examples: [
      ['', '同步最近修改的文件', 'Index recent changes'],
      ['--full', '搜索结果不完整时重建索引', 'Rebuild the index if results are missing'],
    ],
  },
  schedule: {
    title: ['管理定时任务', 'Schedule digests'],
    summary: ['通过 macOS 的 launchd 或 Linux 的 cron 管理定时任务。选择「当前 Agent」时，跳过系统调度，可以通过 WorkBuddy 本地任务生成日报。', 'Manage scheduled digests with launchd on macOS or cron on Linux. In Current Agent mode, use a local WorkBuddy task instead of a system job.'],
    options: [],
    children: ['schedule install', 'schedule workbuddy', 'schedule status', 'schedule uninstall'],
    examples: [
      ['--help', '查看所有定时任务子命令', 'List scheduling commands'],
      ['help install', '查看安装参数', 'Show installation options'],
    ],
  },
  'schedule install': {
    title: ['启用定时任务', 'Enable a schedule'],
    summary: ['安装或更新当前用户的定时任务。默认每天 22:30 检查今天和昨天的记录，暂时跳过最近 15 分钟仍有活动的会话。', 'Install or update the current user’s job. By default it checks today and yesterday at 22:30, skipping sessions active in the last 15 minutes.'],
    options: [
      vaultPath,
      ['--digest-hour <n>', '每天运行的小时，范围 0–23，默认 22。', 'Hour of day, 0–23. Defaults to 22.'],
      ['--digest-minute <n>', '每天运行的分钟，范围 0–59，默认 30。', 'Minute of the hour, 0–59. Defaults to 30.'],
      ['--interval-hours <n>', '改为每隔 n 小时运行，代替每天固定时间。', 'Run every n hours instead of at a fixed time each day.'],
      ['--lookback-days <n>', '每次检查包含今天在内的最近 n 天。默认 2 天，最多 30 天。', 'Scan the last n days including today. Defaults to 2, up to 30.'],
      ['--idle-minutes <n>', '暂时跳过最近 n 分钟有活动的会话。默认 15，设为 0 可关闭。', 'Skip sessions active within n minutes. Defaults to 15. Use 0 to disable.'],
      ['--digest-only', '只安装日报任务。当前版本默认启用，保留此选项兼容已有脚本。', 'Install only the digest job. Already enabled by default, retained for existing scripts.'],
      ['--dry-run', '预览任务配置，不写入系统。', 'Preview the job without installing it.'],
    ],
    examples: [
      ['--digest-only', '按默认时间运行', 'Use the default daily schedule'],
      ['--digest-hour 18 --digest-minute 0', '每天 18:00 运行', 'Run daily at 18:00'],
      ['--interval-hours 3 --dry-run', '预览每 3 小时运行的配置', 'Preview a job that runs every three hours'],
    ],
  },
  'schedule workbuddy': {
    title: ['在 WorkBuddy 中定时生成日报', 'Schedule digests in WorkBuddy'],
    summary: ['运行 mdbrain init 选择「当前 Agent」，再用 mdbrain sync --agent workbuddy 同步并在客户端信任 mdbrain。下方命令只输出提示词，不会创建任务。', 'Choose Current Agent in mdbrain init, run mdbrain sync --agent workbuddy and trust mdbrain in the app. This command prints a prompt without creating a task.'],
    options: [vaultPath],
    examples: [
      ['', '获取整理当天新增记录的提示词', 'Print a prompt for today’s new records'],
    ],
    note: ['复制完整提示词，在 WorkBuddy 的「定时任务」中新建本地任务。核对工作区和实际访问权限，先单次试跑，再决定是否每天执行。请保持客户端运行，任务可能消耗账号额度。暂停或删除请在 WorkBuddy 中操作。', 'Paste the full prompt into a new local task in WorkBuddy. Check the workspace and actual permissions, then try a single run before scheduling daily runs. Keep the app running. Tasks may use account quota. Pause or remove them in WorkBuddy.'],
  },
  'schedule status': {
    title: ['查看定时任务', 'Check the schedule'],
    summary: ['查看当前用户已安装的 mdbrain 定时任务。要查看最近一次日报的结果，请运行 mdbrain status。', 'Inspect installed mdbrain jobs for the current user. For the most recent digest result, run mdbrain status.'],
    options: [],
    examples: [['', '确认定时任务是否已安装', 'Check whether a job is installed']],
  },
  'schedule uninstall': {
    title: ['移除定时任务', 'Remove the schedule'],
    summary: ['移除当前用户的 mdbrain 定时任务。知识库和已经保存的日报会保留。', 'Remove the current user’s mdbrain jobs. The vault and saved digests are kept.'],
    options: [['--dry-run', '查看将移除的任务，不做改动。', 'Preview the removal without changing anything.']],
    examples: [
      ['--dry-run', '检查移除范围', 'Preview the removal'],
      ['', '停止定时生成日报', 'Stop scheduled digests'],
    ],
  },
  logs: {
    title: ['查看运行日志', 'Inspect logs'],
    summary: ['查看最近的任务、错误和 MCP 调用。用量统计只包含模型实际返回的 Token 数据。版本更新记录请用 mdbrain update --history 查看。', 'Inspect recent jobs, errors and MCP calls. Token totals include only usage returned by models. For update events use mdbrain update --history.'],
    options: [
      vaultPath,
      ['-t, --type <type>', '按事件类型筛选。支持 digest、model-test、consolidate、mcp、sync、reindex、schedule、skill。', 'Filter by event type. Accepted values are digest, model-test, consolidate, mcp, sync, reindex, schedule and skill.'],
      ['-m, --month <YYYY-MM>', '只查看指定月份。默认查询全部月份。', 'Read one month. Defaults to all months.'],
      ['-e, --errors', '只看错误和警告。', 'Show only errors and warnings.'],
      ['-s, --stats', '汇总调用次数、Token 用量、文本缩减和 MCP 统计。', 'Summarize calls, token usage, text reduction and MCP activity.'],
      ['-n, --limit <n>', '限制列出的事件数，默认 20 条。不影响 --stats 汇总。', 'Limit listed events. Defaults to 20. Does not limit --stats.'],
      ['--prune <months>', '只保留最近指定月数的日志（含本月），永久删除更早的日志文件。此操作直接执行，不受筛选条件限制。', 'Keep the specified number of months including this month. Permanently deletes older log files immediately, regardless of filters.'],
      jsonOutput,
    ],
    examples: [
      ['', '查看最近 20 条记录', 'Show the last 20 events'],
      ['--stats --month 2026-12', '汇总指定月份的用量', 'Summarize usage for one month'],
      ['--type model-test', '查看最近的模型测试', 'Review recent model tests'],
      ['--type digest --errors', '排查日报错误和警告', 'Check digest errors and warnings'],
      ['--type mcp --limit 10 --json', '用 JSON 查看最近 10 次 MCP 调用', 'Print the last 10 MCP calls as JSON'],
    ],
  },
  update: {
    title: ['管理版本更新', 'Manage updates'],
    summary: ['直接运行会安装 npm 最新稳定版，包括跨主版本升级。只有通过 npm 全局安装的 mdbrain-cli 支持自更新和回退。只想查看版本时加 --check。下列选项每次只能使用一个。', 'Running without flags installs the latest stable npm release, even across major versions. Self-updates and rollback require a global npm install of mdbrain-cli. To check only, use --check. Choose one option per run.'],
    options: [
      ['--check', '查询 npm 最新稳定版，不安装。', 'Check the latest stable npm release without installing.'],
      ['--mode <mode>', 'auto 自动安装同一主版本的稳定更新，跨主版本只提醒。notify 仅提醒。off 关闭自动检查，保留手动操作。当前系统用户的所有知识库共用这一设置。', 'auto installs stable releases within the same major version and notifies for new majors. notify only sends reminders. off disables automatic checks. Manual commands still work. All vaults for this user share the setting.'],
      ['--history', '查看最近 200 条检查、安装、恢复和通知记录。', 'Show up to 200 recent checks, installs, recovery attempts and notifications.'],
      ['--rollback', '恢复到上次升级前验证过的版本，并跳过刚撤销的版本。旧版本仍须能从 npm 下载。', 'Restore the last verified prior version and skip the reverted release for automatic installs. The old version must still be on npm.'],
    ],
    examples: [
      ['--check', '检查是否有新版本', 'Check for a release'],
      ['', '立即升级到最新稳定版', 'Install the latest stable release now'],
      ['--mode auto', '启用自动更新', 'Enable automatic updates'],
      ['--mode notify', '仅接收提醒', 'Only notify me'],
      ['--mode off', '关闭自动检查', 'Turn off automatic checks'],
      ['--history', '查看更新记录', 'Inspect update history'],
      ['--rollback', '回退到上一个已验证版本', 'Roll back to the previous verified version'],
    ],
    note: ['普通交互式命令或定时日报结束后，每 24 小时最多自动检查一次。提醒优先通过 macOS 或 Linux 桌面通知送达。通知服务不可用时，下次交互式命令结束后在终端补发。更新后请重启已打开的 MCP 客户端。', 'After interactive commands or scheduled digests, automatic checks run at most once every 24 hours. macOS and Linux desktop notifications are preferred. If unavailable, a reminder appears after the next interactive command. Restart open MCP clients after updating.'],
  },
  mcp: {
    title: ['启动 MCP 服务', 'Start the MCP server'],
    summary: ['通过标准输入输出为客户端提供本地记忆工具。完成 mdbrain sync 后通常由客户端自动启动，无需手动运行。直接运行会等待协议消息，按 Ctrl+C 退出。', 'Serve local memory tools over standard input and output. After mdbrain sync your client normally starts the server automatically. Running it manually waits for protocol messages. Press Ctrl+C to exit.'],
    options: [vaultPath],
    examples: [
      ['', '手动配置客户端时使用的启动命令', 'Launch command for manual client setup'],
      ['--path ~/work-notes', '连接指定知识库', 'Connect to a specific vault'],
    ],
    note: ['只有「当前 Agent」模式才提供 prepare_digest 和 commit_digest。所有接入此知识库的 MCP 客户端都可以请求整理后的对话记录，请只连接可信客户端。', 'Only Current Agent mode enables prepare_digest and commit_digest. All connected MCP clients can then request prepared conversation records. Only connect trusted clients.'],
  },
  help: {
    title: ['查看帮助和版本', 'Help and version'],
    summary: ['用 mdbrain help 查看命令列表。想查看某个命令的用法，可以在命令后加 --help，无需运行该操作。', 'Use mdbrain help to list commands. Append --help to a command to inspect its usage without running the action.'],
    options: [
      ['[command]', '可选的命令名，例如 digest。子命令可用 mdbrain schedule help install。', 'Optional command name, such as digest. For a subcommand use mdbrain schedule help install.'],
      ['-V, --version', '全局选项。运行 mdbrain --version 显示已安装版本。', 'Global option. Run mdbrain --version to print the installed version.'],
    ],
    examples: [
      ['', '列出所有命令', 'List commands'],
      ['digest', '查看日报命令帮助', 'Read the digest help'],
      ['--version', '查看本机版本', 'Print the installed version'],
    ],
  },
};

const detail = document.getElementById('commandDetail');
const sidebar = document.getElementById('commandNav');
const picker = document.getElementById('commandPicker');
const search = document.getElementById('commandSearch');
const clearSearch = document.getElementById('clearSearch');
const names = groups.flatMap(group => group[2]);
const text = pair => pair[currentLang === 'zh' ? 0 : 1];
const rowText = row => text(row.slice(1));
const hashFor = name => '#' + name.replaceAll(' ', '-');
const currentCommand = () => names.find(name => hashFor(name) === location.hash) || 'init';

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function linkTo(name, className, label) {
  const link = element('a', className, label);
  link.href = hashFor(name);
  return link;
}

function renderNavigation() {
  sidebar.replaceChildren();
  picker.replaceChildren();
  const placeholder = element('option', '', text(['选择命令', 'Commands']));
  placeholder.disabled = true;
  placeholder.value = '';
  picker.append(placeholder);
  for (const [zh, en, members] of groups) {
    const label = text([zh, en]);
    const group = element('optgroup');
    group.label = label;
    sidebar.append(element('h2', '', label));
    for (const name of members) {
      const child = name.includes(' ');
      const navLink = linkTo(name, child ? 'subcommand' : '', child ? name.split(' ')[1] : name);
      navLink.title = text(commands[name].title);
      navLink.setAttribute('aria-label', name + ' · ' + navLink.title);
      sidebar.append(navLink);
      const option = element('option', '', name);
      option.value = name;
      group.append(option);
    }
    picker.append(group);
  }
}

function example(name, row) {
  const command = name === 'help' && row[0] === '--version'
    ? 'mdbrain --version'
    : ['mdbrain', name, row[0]].filter(Boolean).join(' ');
  const block = element('div', 'example');
  const line = element('div', 'shell-line');
  const prompt = element('span', '', '$');
  prompt.setAttribute('aria-hidden', 'true');
  const copy = element('button', 'copy-btn', text(['复制', 'Copy']));
  copy.type = 'button';
  Object.assign(copy.dataset, { copy: command, zh: '复制', en: 'Copy' });
  copy.setAttribute('aria-label', copy.textContent + ' ' + command);
  copy.setAttribute('aria-live', 'polite');
  line.append(prompt, element('code', '', command), copy);
  block.append(element('p', '', rowText(row)), line);
  return block;
}

function optionTable(command) {
  const table = element('table');
  const header = table.createTHead().insertRow();
  header.append(element('th', '', text(['参数', 'Option'])), element('th', '', text(['说明', 'Description'])));
  const body = table.createTBody();
  for (const row of [...command.options, helpOption]) {
    const tr = body.insertRow();
    const flag = element('th');
    flag.scope = 'row';
    flag.append(element('code', '', row[0]));
    if (['--prune', '--force'].includes(row[0].split(' ')[0])) tr.className = 'caution';
    tr.append(flag, element('td', '', rowText(row)));
  }
  return table;
}

function renderCommand(name) {
  const command = commands[name];
  const group = groups.find(group => group[2].includes(name));
  const crumb = element('div', 'reference-crumb');
  crumb.append(element('span', '', text(group)), ' / ', text(command.title));
  const title = element('h2', 'command-title');
  title.append('mdbrain ', element('span', '', name));
  const optionsTitle = element('h3', '', text(['参数说明', 'Options']));
  optionsTitle.tabIndex = -1;
  const jump = element('button', 'jump-options', optionsTitle.textContent + ' ↓');
  jump.type = 'button';
  jump.onclick = () => {
    optionsTitle.focus({ preventScroll: true });
    optionsTitle.scrollIntoView({ block: 'start' });
  };
  crumb.append(jump);
  detail.append(crumb, title, element('p', 'command-summary', text(command.summary)));

  if (command.children) {
    const links = element('div', 'command-list');
    for (const child of command.children) links.append(resultLink(child));
    detail.append(element('h3', '', text(['子命令', 'Subcommands'])), links);
  }
  if (command.note) detail.append(element('p', 'command-note', text(command.note)));
  detail.append(element('h3', '', text(['使用示例', 'Examples'])));
  for (const row of command.examples) detail.append(example(name, row));
  detail.append(optionsTitle, optionTable(command));

  const pager = element('nav', 'reference-pager');
  const index = names.indexOf(name);
  if (index > 0) pager.append(linkTo(names[index - 1], 'previous', '← ' + names[index - 1]));
  if (index < names.length - 1) pager.append(linkTo(names[index + 1], 'next', names[index + 1] + ' →'));
  detail.append(pager);
}

function resultLink(name, match) {
  const link = linkTo(name, 'command-result');
  link.append(element('code', '', 'mdbrain ' + name), element('span', '', text(commands[name].title)));
  if (match) link.append(element('small', '', match[0] + ' · ' + rowText(match)));
  return link;
}

function renderResults(query) {
  const terms = query.toLowerCase().split(/\s+/);
  const results = element('div', 'command-list');
  const matches = [];
  const literal = query.toLowerCase().replace(/^mdbrain\s+/, '');
  const flags = terms.filter(term => term.startsWith('-'));
  for (const name of names) {
    const command = commands[name];
    const options = [...command.options, helpOption];
    const rows = [...options, ...command.examples];
    const fields = ['mdbrain ' + name, ...command.title, ...command.summary, ...(command.note ?? []), ...rows.flat()];
    const content = fields.join(' ').toLowerCase();
    if (!terms.every(term => content.includes(term))) continue;
    if (!flags.every(flag => options.some(row => row[0].toLowerCase().includes(flag)))) continue;
    const match = options.find(row => terms.some(term => row[0].toLowerCase().includes(term)));
    // Exact commands first, then command prefixes, translated titles and finally full text.
    const rank = name === literal ? 0 : name.startsWith(literal) ? 1 :
      command.title.join(' ').toLowerCase().includes(literal) ? 2 : 3;
    matches.push({ name, match, rank });
  }
  matches.sort((a, b) => a.rank - b.rank);
  for (const { name, match } of matches) results.append(resultLink(name, match));
  const count = matches.length;
  const title = element('h2', 'result-count', text(['找到 ' + count + ' 条命令', 'Matching commands (' + count + ')']));
  title.setAttribute('role', 'status');
  detail.append(title, results);
  if (!count) {
    detail.append(element('p', 'command-summary', text(['试试「更新」、digest 或 --dry-run。', 'Try “update”, “digest” or “--dry-run”.'])));
    const reset = element('button', 'btn-outline', text(['清空搜索', 'Clear search']));
    reset.onclick = resetSearch;
    detail.append(reset);
  }
}

function render() {
  const name = currentCommand();
  const query = search.value.trim();
  clearSearch.hidden = !search.value;
  picker.value = query ? '' : name;
  for (const link of sidebar.querySelectorAll('a')) {
    if (!query && link.hash === hashFor(name)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  detail.replaceChildren();
  if (query) renderResults(query);
  else renderCommand(name);
  document.title = (query ? 'mdbrain' : 'mdbrain ' + name) + ' · ' + text(['命令参考', 'CLI reference']);
}

function localize() {
  search.placeholder = text(['搜索命令或参数', 'Search commands or flags']);
  search.setAttribute('aria-label', search.placeholder);
  clearSearch.setAttribute('aria-label', text(['清空搜索', 'Clear search']));
  picker.setAttribute('aria-label', text(['选择命令', 'Choose a command']));
  sidebar.setAttribute('aria-label', text(['命令分类', 'Command groups']));
  renderNavigation();
  render();
}

function showCommand() {
  search.value = '';
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
  const selected = sidebar.querySelector('[aria-current]');
  if (selected && selected.offsetParent) selected.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  detail.focus({ preventScroll: true });
}

function resetSearch() {
  search.value = '';
  render();
  search.focus();
}

document.addEventListener('languagechange', localize);
window.addEventListener('hashchange', showCommand);
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (link && link.hash === location.hash && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    showCommand();
  }
});
picker.addEventListener('change', () => {
  if (picker.value === currentCommand()) showCommand();
  else location.hash = hashFor(picker.value);
});
clearSearch.addEventListener('click', resetSearch);
search.addEventListener('input', () => {
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
});
document.addEventListener('keydown', event => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === '/' && event.target !== search) {
    event.preventDefault();
    search.focus();
    search.select();
  } else if (event.key === 'Escape' && search.value) {
    event.preventDefault();
    resetSearch();
  } else if (event.key === 'Enter' && event.target === search && search.value.trim()) {
    detail.querySelector('.command-result')?.click();
  }
});
localize();
