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
    │       ├── init.ts           # mdbrain init
    │       ├── sync.ts           # mdbrain sync（规则、skills、MCP 配置同步）
    │       ├── mcp.ts            # mdbrain mcp（启动 stdio MCP Server）
    │       ├── digest.ts         # mdbrain digest（每日脱水摘要）
    │       ├── consolidate.ts    # mdbrain consolidate（周度整理与技能提炼）
    │       ├── skill.ts          # mdbrain skill review / approve / reject
    │       ├── reindex.ts        # mdbrain reindex（重建 SQLite 索引）
    │       ├── schedule.ts       # mdbrain schedule install / status / uninstall
    │       ├── logs.ts           # mdbrain logs（运行日志、Token 账单与 MCP 审计查询）
    │       └── status.ts         # mdbrain status（一键健康体检面板）
    ├── core/
    │   ├── config.ts             # 全局配置读写（~/.mdbrainrc 或 ~/mdbrain/.mdbrain/config.json）
    │   ├── vault.ts              # Markdown 文件读写、frontmatter 规范、路径安全校验
    │   ├── index-db.ts           # SQLite FTS5 索引构建、增量更新、BM25 检索
    │   ├── symlink.ts            # 跨 Agent 软链接管理与冲突备份机制
    │   ├── sync.ts               # 四端 Agent 探测、软链接与 MCP 配置同步
    │   ├── schedule.ts           # macOS launchd / Linux crontab 定时任务管理
    │   ├── logger.ts             # 按月分片 JSONL 事件日志写入、查询与统计聚合
    │   └── memory-map.ts         # CORE.md 固定预算热点目录索引（LRU + 置顶，<= 15 行）
    ├── mcp/
    │   └── server.ts             # MCP Server 定义与 4 个核心工具实现
    ├── adapters/                 # 插件化日志适配器（隔离各家易变的日志格式）
    │   ├── types.ts              # UnifiedSession / SessionTurn 标准接口
    │   ├── registry.ts           # 自动探测与注册可用适配器
    │   ├── claude-code.ts        # 解析 ~/.claude/projects/**/*.jsonl
    │   ├── codex.ts              # 解析 ~/.codex/sessions/**/*.jsonl
    │   ├── antigravity.ts        # 解析 ~/.gemini/antigravity-cli/brain/**/transcript.jsonl
    │   ├── opencode.ts           # 只读查询 opencode.db（SQLite: project/session/message/part）
    │   ├── deepseek-harness.ts   # 解析 ~/.dsh/sessions/**/session*.jsonl(.zstd)
    │   └── git.ts                # 采集活跃仓库当日 git log
    ├── pipeline/
    │   ├── dehydrate.ts          # 本地脱水器（过滤工具大块输出、代码原文、长日志）
    │   ├── redact.ts             # 本地脱敏器（API Key、Token、私钥、邮箱/密码过滤）
    │   ├── llm.ts                # 统一轻量 LLM 调用器（支持 OpenAI/Anthropic/Gemini/Ollama）
    │   ├── cli-provider.ts       # 探测官方 CLI、固定消息测试、受限子进程与响应解析
    │   ├── digest-runner.ts      # 每日摘要编排（幂等增量更新 daily/YYYY-MM-DD.md）
    │   └── consolidate-runner.ts # 周度整理编排（记忆晋升、冲突消解、技能草拟）
    └── templates/
        ├── CORE.md               # 默认全局规则模板
        └── prompts/              # digest / consolidate / skill-extract 系统提示词
```

---

## 3. 核心模块设计细节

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

#### 摘要来源与执行边界

* `config.json` 的 `digest.mode` 可选 `codex`、`agy`、`agent`、`offline`。缺省时沿用已有 `llm`，未配置则离线。`--dry-run` 仅预览，`--no-llm` 优先于上述模式。
* CLI 只允许固定程序，在独立临时目录内通过标准输入接收脱敏材料。Codex 使用临时只读会话，Antigravity 使用流式 JSON 和会话级工具限制。限制执行时间及输出大小，不将命令标准错误、登录数据或摘要写入运行日志。用专用提示前缀排除自身生成的会话。
* [Codex 非交互模式](https://learn.chatgpt.com/docs/non-interactive-mode) 和 [Antigravity 标准输入协议](https://antigravity.google/docs/cli/headless/) 由各自官方 CLI 处理登录和模型选择。`status --test` 只发送固定探测文本。模型与额度由客户端决定，缺失的用量不推算。

#### 摘要重试与调度

* `.mdbrain/state.json` 沿用 `watermarks[日期][会话 ID]`。模型成功、未配置模型或显式 `--no-llm` 时提交进度。请求失败或空响应时保留上次成功进度，强制重建失败则清空该日进度。
* 失败时在日报写入每个会话的简短预览，用 HTML 注释 `mdbrain:retry:<会话 ID 指纹>:<预览行指纹>` 定位。后续扫描只替换当次处理的会话，保留手工修改及仍在活跃的会话。日志使用 `details.mode=retry-pending`，替换预览时记录 `writeMode=replace-preview`。
* CLI 默认将 `digestOnly=true` 传给 `installSchedule`。macOS 仅写入摘要 plist，Linux 仅在 mdbrain 管理的 cron 区块内生成摘要命令。重试依赖下一次扫描覆盖相应日期，定时任务默认回看两天。

### 3.5 多 Agent 配置与软链接同步策略（`sync`）

1. **全局规则同步**：
   * Claude Code：`~/.claude/CLAUDE.md` → symlink to `~/mdbrain/CORE.md`
   * Codex：`~/.codex/AGENTS.md` → symlink to `~/mdbrain/CORE.md`
   * Antigravity：全局规则文件 → symlink 或按配置引用 `~/mdbrain/CORE.md`
   * OpenCode：`~/.config/opencode/AGENTS.md` → symlink to `~/mdbrain/CORE.md`
   * DeepSeek Harness（`dsh`）：`~/.dsh/AGENTS.md` → symlink to `~/mdbrain/CORE.md`
   * *安全兜底*：如果目标文件已存在且不是 `mdbrain` 管理的软链接，自动备份为 `*.bak.<timestamp>`，并在 CLI 中提示用户合并。
2. **技能库同步**：
   * 仅同步 `~/mdbrain/skills/<skill-name>`（正式已审核目录）到各 Agent 的全局 skills 目录（含 OpenCode 的 `~/.config/opencode/skills/` 与 DeepSeek Harness 的 `~/.dsh/skills/`）；
   * `~/mdbrain/skills-inbox/` 永不同步，确保未经人工审核的草稿不会被 Agent 误执行。
3. **MCP 配置注入**：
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
    "sources": ["claude-code", "codex", "antigravity", "opencode", "git"],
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
2. **`mcp`**：记录 `search_memory` / `read_memory` / `write_memory` / `list_recent` 的调用时间、关键参数摘要（`query` / `path` / `mode`）、命中数或读写字节数、耗时与成功状态。
3. **`sync` / `reindex` / `schedule` / `skill`**：记录涉及的 Agent、生成的备份路径（`*.bak.*`）、索引变更数及后续技能审核动作。
4. **告警与异常**：任意事件若发生告警或失败，均在 `status`（`ok` / `warn` / `error` / `skipped`）与 `error` / `warnings` 字段中结构化留痕，方便 `mdbrain logs --errors` 集中排查。

#### 隐私与运维约定
* **不落敏感正文**：日志永不记录 API Key、原始对话正文、笔记完整内容；只记录元数据、路径、统计数字与简短错误摘要。
* **零阻塞写入**：采用 append-only 追加写入，日志写入异常时静默吞错，绝不影响主流程（尤其是 MCP 响应与定时摘要）。
* **按月分片与清理**：默认保留最近 6 个月分片文件，支持通过 `mdbrain logs --stats` 按月聚合 Token 账单与 MCP 命中统计。

---

## 4. 关键风险与工程应对

| 风险 | 应对策略 |
| :--- | :--- |
| 各家 Agent 日志路径/字段改版 | 严格隔离在 `src/adapters/*.ts`，每个 Adapter 带 fixture 单元测试；解析失败时优雅降级并打印清晰提示，不影响其他端汇总。 |
| 同一天多次运行 `digest` 产生重复内容 | 在 `.mdbrain/state.json` 中记录每个会话文件的已处理 watermark（游标/哈希），仅对新增会话增量合并更新 `daily/YYYY-MM-DD.md`。 |
| 中文全文检索召回不足 | 采用 FTS5 `trigram` tokenizer（或轻量中英双索引），在无需任何外部模型和向量库的前提下确保中文短语精确召回。 |
| 用户担心隐私外泄 | 提供 `--dry-run`（本地预览脱水脱敏后的文本再决定是否发给 LLM），并原生支持本地 Ollama 零外网运行。 |
