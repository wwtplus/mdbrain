# mdbrain 技术架构设计（ARCHITECTURE）

## 1. 技术栈选型

| 层级 | 选型 | 说明 |
| :--- | :--- | :--- |
| **语言与运行时** | **TypeScript 5.x + Node.js ≥ 20**（ESM） | 开发者本机普及率最高，支持 `npx` / `npm i -g` 零环境折腾。 |
| **构建与包管理** | `pnpm` + `tsup`（或 `tsc`）+ `vitest` | 极快构建与单测，打包出干净的 CLI 可执行入口。 |
| **CLI 框架** | `commander` + `@clack/prompts` | 命令解析清晰，交互式初始化与技能审核体验友好。 |
| **MCP 协议** | `@modelcontextprotocol/sdk`（`StdioServerTransport`） | 官方标准 SDK，无端口冲突、随 Agent 启停。 |
| **本地检索引擎** | **SQLite FTS5**（`better-sqlite3` 或 Node 22+ `node:sqlite`） | 单文件、毫秒级全文检索、零后台进程、0 Embedding 费用。 |
| **Markdown 解析** | `gray-matter`（YAML frontmatter 解析） | 标准化提取标题、标签、类型、更新时间等元数据。 |
| **LLM 抽象层** | 轻量原生 `fetch` 适配（OpenAI Compatible / Anthropic / Gemini / Ollama） | 零重型 SDK 膨胀，支持用户自带 Key（BYOK）或纯本地模型。 |
| **定时调度** | macOS `launchd` plist / Linux `crontab` | 系统原生调度，无需常驻 Node 守护进程。 |

---

## 2. 源码目录结构规划

```text
mdbrain/
├── package.json
├── tsconfig.json
├── LICENSE
├── AGENTS.md
├── README.md
├── .github/workflows/
│   ├── ci.yml                    # Node 20/22/24 自动类型检查、构建与测试
│   └── pages.yml                 # 自动部署 website/ 至 GitHub Pages
├── website/                      # 纯静态双语官网（GitHub Pages）
│   ├── install.md                # 助手安装指南
│   ├── llms.txt                  # 助手文档入口
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── docs/
│   ├── PRD.md
│   └── ARCHITECTURE.md
└── src/
    ├── cli/
    │   ├── index.ts              # CLI 主入口与命令注册
    │   └── commands/
    │       ├── setup.ts          # doctor / setup、确认与输出
    │       ├── setup-plan.ts     # 安装计划、应用和验收
    │       ├── init.ts           # mdbrain init
    │       ├── peer.ts           # 两台 Mac 配对、同步与后台管理
    │       ├── sync.ts           # mdbrain sync（规则、skills、MCP 配置同步）
    │       ├── mcp.ts            # mdbrain mcp（启动 stdio MCP Server）
    │       ├── digest.ts         # mdbrain digest（每日脱水摘要）
    │       ├── consolidate.ts    # mdbrain consolidate（周度整理与技能提炼）
    │       ├── skill.ts          # mdbrain skill review / approve / reject
    │       ├── reindex.ts        # mdbrain reindex（重建 SQLite 索引）
    │       ├── schedule.ts       # mdbrain schedule install / status / uninstall / workbuddy
    │       ├── logs.ts           # mdbrain logs（运行日志、Token 账单与 MCP 审计查询）
    │       ├── update.ts         # 更新命令与命令结束后的自动检查
    │       ├── status-view.ts    # 终端报告、颜色和排查建议
    │       └── status.ts         # mdbrain status（一键健康体检面板）
    ├── peer/
    │   ├── store.ts              # 本机信任关系和配对进度
    │   ├── files.ts              # 文件清单、差量、冲突处理
    │   ├── transport.ts          # 局域网发现、TLS 与配对
    │   └── service.ts            # macOS 用户 LaunchAgent
    ├── core/
    │   ├── doctor.ts             # 环境探测与推荐
    │   ├── config.ts             # 全局配置读写（~/.mdbrainrc 或 ~/mdbrain/.mdbrain/config.json）
    │   ├── vault.ts              # Markdown 文件读写、frontmatter 规范、路径安全校验
    │   ├── index-db.ts           # SQLite FTS5 索引构建、增量更新、BM25 检索
    │   ├── symlink.ts            # 跨 Agent 软链接管理与冲突备份机制
    │   ├── sync.ts               # 六端 Agent 探测、软链接与 MCP 配置同步
    │   ├── schedule.ts           # macOS launchd / Linux crontab 定时任务管理
    │   ├── update.ts             # 版本策略、互斥锁、更新历史、通知去重和回退
    │   ├── update-install.ts     # npm 来源核验、版本查询、安装与启动验证
    │   ├── activity.ts           # 会话与按日进度的只读比对
    │   ├── digest-health.ts      # 扫描、成功、连续失败和调度判定
    │   ├── digest-alerts.ts      # 异常与恢复通知、终端补报
    │   ├── mcp-clients.ts        # 握手标识归类与活跃连接
    │   ├── status-stats.ts       # MCP 统计与分时段用量
    │   ├── notifications.ts      # macOS 和 Linux 原生通知
    │   ├── logger.ts             # 按月分片 JSONL 事件日志写入、查询与统计聚合
    │   └── memory-map.ts         # CORE.md 固定预算热点目录索引（LRU + 置顶，<= 15 行）
    ├── mcp/
    │   └── server.ts             # MCP Server、4 个记忆工具及 2 个可选摘要工具
    ├── adapters/                 # 插件化日志适配器（隔离各家易变的日志格式）
    │   ├── types.ts              # UnifiedSession / SessionTurn 标准接口
    │   ├── registry.ts           # 自动探测与注册可用适配器
    │   ├── claude-code.ts        # 解析 ~/.claude/projects/**/*.jsonl
    │   ├── codex.ts              # 解析 ~/.codex/sessions/**/*.jsonl
    │   ├── antigravity.ts        # 解析 ~/.gemini/antigravity-cli/brain/**/transcript.jsonl
    │   ├── opencode.ts           # 只读查询 opencode.db（SQLite: project/session/message/part）
    │   ├── jsonl.ts              # 共用的 JSONL 文件遍历
    │   ├── workbuddy.ts          # 解析 ~/.workbuddy/projects/**/*.jsonl
    │   ├── deepseek-harness.ts   # 解析 ~/.dsh/sessions/**/session*.jsonl(.zstd)
    │   └── git.ts                # 采集活跃仓库当日 git log
    ├── pipeline/
    │   ├── dehydrate.ts          # 本地脱水器（过滤工具大块输出、代码原文、长日志）
    │   ├── redact.ts             # 本地脱敏器（API Key、Token、私钥、邮箱/密码过滤）
    │   ├── llm.ts                # 统一轻量 LLM 调用器（支持 OpenAI/Anthropic/Gemini/Ollama）
    │   ├── model-health.ts       # 模型配置识别、探测和错误分类
    │   ├── cli-provider.ts       # 探测官方 CLI、固定消息测试、受限子进程与响应解析
    │   ├── digest-runner.ts      # 每日摘要编排（幂等增量更新 daily/YYYY-MM-DD.md）
    │   └── consolidate-runner.ts # 周度整理编排（记忆晋升、冲突消解、技能草拟）
    └── templates/
        ├── CORE.md               # 默认全局规则模板
        └── prompts/              # digest / consolidate / skill-extract 系统提示词
```

---

## 3. 核心模块设计细节

### 四层记忆模型

层级描述信息的用途和读取时机。L0 保留在源工具中，L1–L3 共用一个 Markdown 知识库。层号不表示处理顺序，也不作为数据库字段或 MCP 查询参数。

| 层级 | 数据来源与写入 | 读取方式 |
| --- | --- | --- |
| L0 原始记录 | 各客户端写入的会话日志与相关仓库的 Git 提交 | 日报任务通过适配器按日期采集。普通 MCP 笔记检索不会扫描原始会话 |
| L1 核心记忆 | `CORE.md` 保存偏好、规则及自动维护的近期笔记目录 | `sync` 通过软链接接入全局规则。目录提供笔记路径和近期日报日期，正文按需读取 |
| L2 情景记忆 | `daily/YYYY-MM-DD.md` 保存日报，`monthly/YYYY-MM.md` 保存手动整理的月度归档 | 通过 `list_recent` 查找近期记录，或按路径用 `read_memory` 读取 |
| L3 长期记忆 | 用户或助手将项目决策和经验写入 `projects/`、`notes/`，正式技能位于 `skills/<name>/SKILL.md` | 通过 `search_memory` 定位并按需读取。正式技能由 `sync` 链接到客户端，`skills-inbox/` 草稿不参与同步 |

**生成日报（L0 → L2）**　`digest` 在本地精简原始记录并脱敏，再按所选方式生成日报。当前 Agent 模式通过 `prepare_digest` 和 `commit_digest` 完成同一流程。保存日报后刷新 SQLite 索引和 L1 中的近期笔记目录。使用云端服务时，脱敏后的摘录可能交给该服务。

**按需查阅（L1 → L2 或 L3）**　助手根据共享规则和问题选择要读的文件。回顾昨日进度时查日报，复用设计决策时查项目笔记。L1 中的目录默认最多列出 12 个主题和一行最近 5 份日报的日期，加上起止标记共不超过 15 行。

**规划中的整理**　当前可以手动编辑长期笔记或通过 `write_memory` 保存结论。自动从日报整理长期知识、生成月度归档、草拟技能和提供审核命令的工作见 [PRD](./PRD.md) 第三阶段。

### AI 安装与验收

1. `website/install.md` 与 `website/llms.txt` 由 Pages 按原路径提供，也随 npm 包分发。助手先检查运行时及 CLI 帮助，再调用 `doctor --json`。探测复用客户端目录、CLI 探针、凭据解析、调度识别和全局 npm 安装识别。FTS5 使用内存库检查。只报告版本、路径、登录状态和凭据是否可用。
2. `prepareSetup` 生成公开的 `plan` 并在闭包内保留私有配置。`syncAllAgents` 仅在初始化预览时允许缺少 CORE。新库默认选中可用客户端，建议 Codex、agy、当前 Agent 或离线摘要。显式接入的客户端必须已检测到且未禁用。`--agents` 只控制同步。选择已保存服务用 `existing`，新增 API 通过环境变量取密钥。
3. `setup --dry-run --json` 输出 `phase=preview`。非交互应用缺少 `--yes` 时附带 `needsConfirmation=true` 并返回 2。确认后使用固定消息测试 CLI/API，先不落日志。失败时保留原状，成功后检查配置是否变更，再执行初始化、索引、同步、更新偏好和调度。只有实际测试写入 `model-test`。离线和客户端模式无推理。
4. 仅对需要变更的本库计划调用 `installSchedule`，固定 Node 与 CLI 入口。macOS 使用启动参数数组，Linux 转义 cron 参数、保留非托管任务并在用户状态目录备份旧 crontab。已有计划默认保留；无法确认归属时不覆盖。既有用户配置按原规则备份。
5. 最后复用 `collectMdbrainStatus` 核对本地配置，返回 `phase=applied`、`checks`、`pending`、备份和计划。失败退出码 1，返回分类错误及执行阶段。各阶段独立落盘，后期失败时先核对已完成部分再重试。不会生成真实日报、触发隐式更新或发送健康提醒。

### 初始化与配置保护

`vault.ts` 在创建配置前检查 `.gitignore`，缺少有效规则时备份原文件并在末尾追加 `.mdbrain/`。再次初始化只读取已有配置。`config.ts` 仅在文件不存在时使用默认配置，损坏的 JSON 或非对象根节点会触发不含原文的错误。配置写入时跳过内容相同的文件，在修改 `config.json` 或 `~/.mdbrainrc` 前创建 `*.bak.<时间戳>`，写入权限为 `0600`。保存本地 API Key 前通过 `git ls-files` 检查配置是否已被跟踪。

### 3.1 Markdown 规范与元数据（Single Source of Truth）
所有由 `mdbrain` 写入的笔记均采用标准 Markdown + 轻量 YAML frontmatter：

```markdown
---
title: 项目 A 鉴权架构决策
type: project # daily | monthly | project | note | skill
project: project-a
tags: [auth, jwt, architecture]
updated: 2026-12-13
sources:
  - agent: claude-code
    time: 2026-12-13T14:30:00+08:00
---

## 结论
...
```

> **设计原则**：即使完全不写 frontmatter（用户自己随手建的 `.md` 文件），索引器也必须正常解析和检索，零强制门槛。

---

### 3.2 本地检索引擎（SQLite FTS5）
索引文件位于 `~/mdbrain/.mdbrain/index.sqlite`（**可随时删除重建**）。

```sql
-- 文档元数据表（用于快速增量比对 mtime / hash）
CREATE TABLE IF NOT EXISTS docs (
  path TEXT PRIMARY KEY,
  title TEXT,
  type TEXT,
  project TEXT,
  tags TEXT,
  mtime_ms INTEGER,
  content_hash TEXT
);

-- FTS5 全文检索虚表（支持中英文分词优化）
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  path UNINDEXED,
  title,
  tags,
  body,
  tokenize = 'unicode61'
);
```

* **中文检索优化**：对中文查询做轻量 N-gram / 分词切分或结合 SQLite FTS5 trigram tokenizer，保证中英文混合技术笔记的高召回率。
* **增量同步**：每次 MCP 检索前快速比对文件 `mtime_ms`，仅重新索引有变动的文件（毫秒级，无需常驻文件系统 watcher）。

---

### 3.3 MCP 工具契约（极简、低 Token）

默认暴露四个记忆工具，选择当前 Agent 模式并重启 MCP 后增加两个摘要工具。

| 工具名 | 参数 | 返回值 | 典型场景 |
| :--- | :--- | :--- | :--- |
| `search_memory` | `query`, `type?`, `project?`, `limit?` (默认 5) | 命中笔记的路径、标题、日期、精简摘要片段 | 查历史决策、踩坑、项目约定 |
| `read_memory` | `path` | 完整 Markdown 内容 | 定位后精读某篇具体笔记 |
| `write_memory` | `path`, `content`, `mode?` (`overwrite` \| `append`) | 写入结果与规范化路径 | 沉淀新决策、手动同步当前进度 |
| `list_recent` | `days?` (默认 7), `type?` | 最近日记或最近更新笔记清单 | 回答“我昨天/这周做了什么” |
| `prepare_digest` | `date?` | 单次批次 ID、脱敏材料与摘要要求，或无新增提示 | 用户主动要求生成日报 |
| `commit_digest` | `batchId`, `markdown` | 已写入的日报路径 | 当前 Agent 提交同一批材料的摘要 |

每个 MCP 服务实例只保留最新批次，15 分钟有效。按完整会话分批，每批目标上限为 24,000 字符，单条超长会话独占一批。`hasMore=true` 时提交后再次准备。日期和会话进度由服务端绑定。准备不写日报或推进进度。提交时检查模式和已处理进度，复用日报增量写入、重试预览替换、热点与索引刷新。进程重启后需重新准备。审计只记工具名及执行结果，不保存材料或摘要正文。

---

### 3.4 日志适配器与脱水脱敏流水线（`digest`）

```text
各端原始日志 (JSONL / OpenCode SQLite 只读)
   │
   ▼  1. Adapter 标准化（各家仅需实现 ~60 行解析逻辑）
UnifiedSession { agent, project, startedAt, turns: [{ role, text, filesTouched, commands }] }
   │
   ▼  2. 本地脱水（0 Token，压缩率 80%～90%）
   - 丢弃工具返回的原始文件内容、超长 stdout/stderr（保留前 200 字符或错误首行）
   - 丢弃 base64 / 二进制 / 纯格式输出
   - 保留：用户提问 + Agent 最终结论 + 修改的文件路径列表 + 关键命令
   │
   ▼  3. 本地脱敏（0 Token）
   - 正则替换 sk-* / ghp_* / Bearer * / AWS Key / PEM 私钥 / URL 凭据为 [REDACTED]
   │
   ▼  4. 轻量模型摘要（低成本 LLM）
   - 按项目分组生成今日摘要（完成事项 / 决策 / 踩坑 / 待办 + 溯源标签）
   - 幂等写入 daily/YYYY-MM-DD.md
```

---

#### WorkBuddy 桌面端会话

* 注册 `workbuddy` 适配器，只读遍历 `~/.workbuddy/projects/**/*.jsonl`。不扫描 `~/.codebuddy/`、认证目录或应用数据库。知识库的 `agents.workbuddy` 缺省为 `true`，设为 `false` 可跳过默认同步及日报采集，不会撤销已建立的连接。
* 以 `type=message` 为入口。用户 `input_text` 只保留 `<user_query>` 包裹的正文，助手只保留 `status=completed` 的 `output_text`。排除系统上下文、推理、工具结果、不完整行。通过 `sessionId` 和 `cwd` 归组，用本地日期过滤 `timestamp`。进度键为 `workbuddy:<sessionId>`，缺失时使用文件名。对当天有效轮次计算 SHA-256，避免其他日期的追加或用量事件触发重复摘要。
* 任务提示词以 `[mdbrain:internal-digest:v1]` 开头。另识别直接或经 `DeferExecuteTool` 发起的 mdbrain 摘要调用，排除对应问答，保留同一会话的其他工作。其余内容沿用共用的精简、脱敏、Git 关联及批次提交逻辑。

#### 摘要来源与执行边界

* `config.json` 的 `digest.mode` 可选 `codex`、`agy`、`agent`、`offline`。缺省时沿用已有 `llm`，未配置则离线。`--dry-run` 仅预览，`--no-llm` 优先于上述模式。
* CLI 只允许固定程序，在独立临时目录内通过标准输入接收脱敏材料。Codex 使用临时只读会话，Antigravity 使用流式 JSON 和会话级工具限制。限制执行时间及输出大小，不将命令标准错误、登录数据或摘要写入运行日志。用专用提示前缀排除自身生成的会话。
* [Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) 和 [Antigravity 标准输入协议](https://antigravity.google/docs/cli/headless/) 由各自官方 CLI 处理登录和模型选择。`status --test` 只发送固定探测文本。模型与额度由客户端决定，缺失的用量不推算。

#### 摘要重试与调度

* `.mdbrain/state.json` 沿用 `watermarks[日期][会话 ID]`。模型成功、未配置模型或显式 `--no-llm` 时提交进度。请求失败或空响应时保留上次成功进度，强制重建失败则清空该日进度。
* 失败时在日报写入每个会话的简短预览，用 HTML 注释 `mdbrain:retry:<会话 ID 指纹>:<预览行指纹>` 定位。后续扫描只替换当次处理的会话，保留手工修改及仍在活跃的会话。日志使用 `details.mode=retry-pending`，替换预览时记录 `writeMode=replace-preview`。
* CLI 默认将 `digestOnly=true` 传给 `installSchedule`。macOS 仅写入摘要 plist，Linux 仅在 mdbrain 管理的 cron 区块内生成摘要命令。重试依赖下一次扫描覆盖相应日期，定时任务默认回看两天。
* `schedule workbuddy` 要求 `digest.mode=agent`，仅向标准输出写入当日任务提示词，操作说明写入标准错误。WorkBuddy 在本机通过 MCP 拉取和提交，按 `skipped` 和 `hasMore` 结束或继续。此路径不调用内置 CLI、不读取登录凭据，也不自动授予工作区权限。系统调度器不管理 WorkBuddy 任务。

### 3.5 多 Agent 配置与软链接同步策略（`sync`）

1. **全局规则同步**：
   * Claude Code：`~/.claude/CLAUDE.md` → symlink to `~/mdbrain/CORE.md`
   * Codex：`~/.codex/AGENTS.md` → symlink to `~/mdbrain/CORE.md`
   * Antigravity：全局规则文件 → symlink 或按配置引用 `~/mdbrain/CORE.md`
   * OpenCode：`~/.config/opencode/AGENTS.md` → symlink to `~/mdbrain/CORE.md`
   * DeepSeek Harness（`dsh`）：`~/.dsh/AGENTS.md` → symlink to `~/mdbrain/CORE.md`
   * WorkBuddy：`~/.workbuddy/rules/mdbrain.md` → symlink to `~/mdbrain/CORE.md`，新会话加载，保留项目的 `AGENTS.md`。
   * *安全兜底*：如果目标文件已存在且不是 `mdbrain` 管理的软链接，自动备份为 `*.bak.<timestamp>`，并在 CLI 中提示用户合并。
2. **技能库同步**：
   * 仅同步 `~/mdbrain/skills/<skill-name>`（正式已审核目录）到各 Agent 的全局 skills 目录（含 OpenCode 的 `~/.config/opencode/skills/`、DeepSeek Harness 的 `~/.dsh/skills/` 和 WorkBuddy 的 `~/.workbuddy/skills/`）；
   * `~/mdbrain/skills-inbox/` 永不同步，确保未经人工审核的草稿不会被 Agent 误执行。
3. **MCP 配置注入**：
   * WorkBuddy 使用 `~/.workbuddy/mcp.json` 的 `mcpServers.mdbrain`。默认通过 Node 与构建后 CLI 的绝对路径运行 `mcp --path <vault>`，避免桌面进程缺失 shell 的 PATH 或连接到其他库。显式自定义启动命令和参数保持原样。合并前备份，配置结构不兼容时保留原文件并报错。`status --json` 中 `ready` 仅指本地配置齐全，`clientTrust: "unverified"` 表示仍需在客户端确认连接。
   * 自动检测并向 Claude Code、Codex、Antigravity、OpenCode（`~/.config/opencode/opencode.json` 的 `mcp` 字段）、DeepSeek Harness（`~/.dsh/profiles/web/cordis.patch.yml` 的 `@deepseek-ai/dsh-mcp-manager/server` 条目）的配置文件中幂等注册 `mdbrain` server（`command: "mdbrain"`, `args: ["mcp"]`）。

---

### 3.6 本地结构化日志与可观测性设计（`logs`）

日志存储在 `~/mdbrain/.mdbrain/logs/events-YYYY-MM.jsonl`（已在 `.gitignore` 中，不入 Git，按自然月自动分片）。

#### 统一事件结构（JSONL 单行）
```json
{
  "timestamp": "2026-12-19T00:03:45.120Z",
  "type": "digest",
  "status": "ok",
  "trigger": "manual",
  "durationMs": 42800,
  "details": {
    "date": "2026-12-13",
    "sources": ["claude-code", "codex", "antigravity", "opencode", "deepseek-harness", "workbuddy", "git"],
    "sessionsFound": 6,
    "sessionsProcessed": 6,
    "rawChars": 78680,
    "dehydratedChars": 20615,
    "compressionRatio": 0.74,
    "redactionCount": 0,
    "mode": "llm",
    "provider": "openai",
    "model": "MiniMax-M4",
    "outputPath": "daily/2026-12-13.md"
  },
  "usage": {
    "inputTokens": 6240,
    "outputTokens": 1120,
    "reasoningTokens": 2380,
    "cachedTokens": 0,
    "totalTokens": 9740
  },
  "warnings": []
}
```

#### 四类事件覆盖
1. **`digest` / `consolidate`**：记录触发来源（`manual` / `schedule`）、脱水漏斗、脱敏拦截次数、LLM `provider/model`、各家统一归一化的 `usage`（`inputTokens` / `outputTokens` / `reasoningTokens` / `cachedTokens` / `totalTokens`）、耗时、写入路径与降级告警。
2. **`mcp`**：记录 `search_memory` / `read_memory` / `write_memory` / `list_recent` 的调用时间、客户端类型与操作元数据（`client` / `path` / `mode`）、命中数或读写字节数、耗时与成功状态。
3. **`sync` / `reindex` / `schedule` / `skill`**：记录涉及的 Agent、生成的备份路径（`*.bak.*`）、索引变更数及后续技能审核动作。
4. **告警与异常**：任意事件若发生告警或失败，均在 `status`（`ok` / `warn` / `error` / `skipped`）与 `error` / `warnings` 字段中结构化留痕，方便 `mdbrain logs --errors` 集中排查。

#### 日报状态与通知

1. `status` 读取 Markdown 文件数和字节数，只读查询 `docs_fts`，并以 `syncAllAgents(dryRun)` 检查配置。最近 1–30 个本地自然日的会话与 `state.json` 按日期、ID、watermark 比对。Claude Code 和 Codex 一次读取多日 JSONL，再按本地日期还原每日进度。会话按 ID 去重，待处理数按会话日和 Git 仓库日计算，排除内部摘要和暂缓处理的活跃会话。安装时间可知时，早于任务首次回看范围的待整理记录只展示，不触发提醒。不另存会话正文。
2. 日志 `digest.details.runId` 关联同一次命令扫描的各日期。窗口统计按日期任务计数，连续失败按轮计数，空扫描不增加或清零失败数。仅正式写入计入成功，`retry-pending` 即使写出预览也算失败。兼容旧日志，缺少轮次 ID 时按单条事件计算。
3. 模型调用记录 `provider`、`model`、`profile`（服务、模型、端点与环境变量名的摘要，不使用密钥值）和分类后的 `failure`。固定短消息验证写入 `model-test` 事件，包括耗时及可选 `usage`，不写入日报，不推进进度。当前配置 24 小时内的最近测试或真实调用用于健康提示。今日、本月与累计 Token 仅汇总保留日志中实际返回的数据，缺失次数见 `missing`。
4. MCP 握手后只记录已知客户端标识，其他名称归入 `unknown`，新日志不保存搜索词。stdio 进程在 `.mdbrain/connections/<pid>.json` 每分钟刷新 `client` 与 `at`，连接关闭时清理。报告仅采信 150 秒内且进程仍存在的记录。历史调用与当前连接分别展示，旧客户端需要重启才会上报。
5. 识别本库 launchd plist 或受管 cron 块的周期、空闲时间和回看天数，推算下次运行时间。间隔任务依赖安装时间或最近定时扫描，未知时不猜测。超过两个周期加 15 分钟未见定时扫描，标记可能漏跑。休眠或日志清理会影响判断。
6. `digest` 结束或交互式 `status`、`sync`、`logs`、`reindex` 检查近 7 天的积压。当前 Agent、离线、无本库计划、CI、JSON、预览、显式模型测试、`--no-llm` 及非默认统计窗口跳过提醒。`digest.notifications` 默认开启。每库 `.mdbrain/digest-alerts.json` 保存 `sent`（按异常类型的最近通知日期）、`active`（首次异常时间）和 `pending`（待补报类型）。短时互斥锁和原子替换用于去重，通知失败不影响主流程。恢复需有更新的成功记录且无积压。

#### 隐私与运维约定
* **不落敏感正文**：日志永不记录 API Key、原始对话正文、笔记完整内容；只记录元数据、路径、统计数字与简短错误摘要。
* **零阻塞写入**：采用 append-only 追加写入，日志写入异常时静默吞错，绝不影响主流程（尤其是 MCP 响应与定时摘要）。
* **按月分片与清理**：默认保留最近 6 个月分片文件，支持通过 `mdbrain logs --stats` 按月聚合 Token 账单与 MCP 命中统计。

---

### 3.7 自动更新与版本提醒

本节对应 [产品需求 F9](./PRD.md#f9-自动更新与版本提醒)。CLI 和 MCP 服务的版本号均取自构建时的 `package.json`。更新逻辑只从 CLI 触发。

#### 触发与执行

1. **入口**　初始化向导保存用户偏好，不在初始化期间升级。普通交互式 CLI 命令和定时摘要结束后才进入自动检查。手动更新独立执行，避免再次触发自动检查。`mdbrain status` 仅从本地读取版本信息，跳过隐式更新。MCP 启动和调用、`doctor`、`setup`、CI、`--json`、`--dry-run`、`--no-llm` 和 `schedule workbuddy` 均跳过隐式检查、安装和提醒。
2. **安装识别**　核对当前可执行文件的真实路径、npm 全局安装目录和包名 `mdbrain-cli`。仅允许直接安装的 npm 全局包自更新。无法确认归属、源码链接、局部依赖及临时安装只提供手动查询和原安装方式的说明。不得自动提权。
3. **检查**　按系统用户加互斥锁，锁内复查偏好和上次尝试时间。自动请求间隔至少 24 小时，手动检查可跳过时间限制。以 npm 的 `latest` 为版本来源，按语义版本比较，排除预发布、相同版本和降级。直接查询 `https://registry.npmjs.org/mdbrain-cli/latest`，核对包名和正式版本号。自动查询超时 3 秒，手动查询超时 15 秒。请求不得包含知识库、会话、模型配置或凭据。
4. **安装与恢复**　自动模式仅安装已核定的同主版本稳定版。先将原版本及目标版本以 `started` 状态写入历史，写入失败则停止。安装前验证当前版本，通过 npm 全局安装指定版本，核验包名、包版本及独立进程的 `--version` 输出。验证失败尝试恢复原版本并再次验证。未能确认恢复时明确标记“待人工处理”，不得报告成功。回退后记录跳过的目标版本，直到用户主动升级或出现更新版本。
5. **结果隔离**　检查、安装和通知分别记录结果，单独设置超时。通知发送失败不重装软件，更新失败不改动日报、摘要进度、知识库配置或原命令退出状态。锁在完成或失败后释放，超过 10 分钟的遗留锁可清理。

#### 通知分发

| 环境 | 首选渠道 | 不可用时 |
| --- | --- | --- |
| macOS 图形会话 | 通过 `osascript` 提交系统原生通知，按用户通知权限展示 | 保存待提醒事件 |
| Linux 图形会话 | 通过已有的 `notify-send` 提交桌面通知 | 保存待提醒事件，不自动安装桌面依赖 |
| 无图形会话、SSH 或后台任务缺少桌面访问权限 | 只记录结果和待提醒事件 | 下次交互式 CLI 在主输出结束后通过标准错误流补发 |

用“目标版本 + 事件类型”去重。自动安装流程只发最终的成功或失败事件。系统接口接受请求后记为已提交，无法据此判断用户是否阅读。下一次交互式 CLI 优先消费仍然有效的待提醒事件，不受联网检查间隔限制。已提交或已补发的事件不再主动提示，状态面板可随时查看。通知内容仅含产品名、版本及简短操作提示，不展示本机路径、原始错误或外部发布正文。

#### 用户级数据

| 数据 | 存储位置 | 主要字段 |
| --- | --- | --- |
| 更新偏好 | `~/.config/mdbrain/updates.json` | 模式、回退后跳过的版本 |
| 检查缓存与互斥锁 | `~/.cache/mdbrain/updates.json` 和同目录 `update.lock` | 上次尝试和成功时间、最新稳定版、进程标识及锁创建时间 |
| 更新历史与通知状态 | `~/.local/state/mdbrain/updates.json` | 最近 200 条事件的时间、触发来源、原版本、目标版本、安装及恢复结果、通知渠道和状态 |

通知提交超时为 2.5 秒。历史记录中的 `channel` 取值为 `desktop`（系统接受）、`pending`（待补发）、`cli`（终端已补发）或 `cleared`（已失效）。安装失败分别记录检查、安装或验证阶段，以及原版本仍可用、已恢复或需人工处理的结果。

偏好修改前按项目约定备份为 `*.bak.<时间戳>`。用户级记录与各知识库的摘要日志分开，避免多库重复检查或发送通知。缓存损坏可重建，偏好无法解析时停止自动安装。更新过程不改写 Agent 的 MCP 配置。

---

### 3.8 局域网同步（`peer`，v0.2.4）

1. 两台 Mac 各持有一份库。用户启动配对后用系统 OpenSSL 生成本机身份。UDP 43672 定向广播发现，TCP 43672 建立 TLS 1.3 连接。六位临时码限时五分钟，最多五次尝试。双方在终端核对 [Node TLS 连接校验串](https://nodejs.org/api/tls.html#tlssocketexportkeyingmateriallength-label-context) 并确认后才传输文件。重连在交换清单前校验双方已固定的证书指纹。
2. `.mdbrain/peer/` 仅本机可用。证书与私钥为 `cert.pem`、`key.pem`。`link.json` 保存本端与对端指纹、发起角色与可选地址。`progress.json` 保存对端、最近同步时间、每个文件的共同版本和未解决冲突列表。`versions/` 存替换前的内容，`conflicts/` 存对端分歧副本，均按路径和内容摘要定位。解除配对会撤销信任并备份进度，保留历史文件。
3. 双端交换相对路径及当前、基准内容的 SHA-256，缺失值为 null。仅发送不同文件，校验内容和路径，限制单文件 4 MiB、单帧 32 MiB。仅允许正式记忆目录内的普通 Markdown 和根目录 CORE，排除隐藏路径和链接。写入前检查本地版本，保留旧版并原子替换。双方同时修改时按设备 ID 排序后用系统 Git 三方合并。首次配对时若一端为未编辑的默认 CORE 模板，则采用另一端的规则。其他无共同版本、基线不一致、删除与编辑相撞或合并失败时保留冲突，等双方内容一致后清除待处理标记。
4. 线上路径 `daily/YYYY-MM-DD/<设备ID>.md` 映射到作者本机原日报路径，在另一端作为独立文件保存。MCP 读取原路径时聚合，FTS5 按文件索引。CORE 近期目录不参与内容比较，由各端刷新并按日期去重。同步不传输整理进度和模型配置。
5. 配对后两台机器各运行用户级 LaunchAgent，加入方每 60 秒发起双向同步。手动 `peer sync` 可从任一端发起。`peer start` 重装后台任务，`peer serve` 前台监听，`peer remove` 停止本机任务。`status --json` 的 peer 包含设备短 ID、对端 ID、最近交换时间、150 秒内是否同步、本地相对基准的变更数及冲突数。

## 4. 关键风险与工程应对

| 风险 | 应对策略 |
| :--- | :--- |
| 各家 Agent 日志路径/字段改版 | 严格隔离在 `src/adapters/*.ts`，每个 Adapter 带 fixture 单元测试；解析失败时优雅降级并打印清晰提示，不影响其他端汇总。 |
| 同一天多次运行 `digest` 产生重复内容 | 在 `.mdbrain/state.json` 中记录每个会话文件的已处理 watermark（游标/哈希），仅对新增会话增量合并更新 `daily/YYYY-MM-DD.md`。 |
| 中文全文检索召回不足 | 采用 FTS5 `trigram` tokenizer（或轻量中英双索引），在无需任何外部模型和向量库的前提下确保中文短语精确召回。 |
| 用户担心隐私外泄 | 提供 `--dry-run`（本地预览脱水脱敏后的文本再决定是否发给 LLM），并原生支持本地 Ollama 零外网运行。 |
