# mdbrain

> **One local Markdown brain for all your AI agents — shared notes, daily digests, and reusable skills.**
>
> 一份本地 Markdown，让 Claude Code、Codex、Antigravity、OpenCode 和 DeepSeek Harness 共享记忆。无需另配 API Key 即可开始。

上午在 Claude Code 里定下的方案，下午换到 Codex 也能接着用。把决策记到项目笔记里，或把当天的对话和 Git 提交整理成日报。接入同一知识库的助手就能按需查阅这些记录。

## 快速上手

### 1. 安装并初始化

需要 Node.js 20 或更高版本。运行向导，选择摘要方式和更新偏好。默认知识库在 `~/mdbrain/`。

```bash
npm install -g mdbrain-cli
mdbrain init
```

**没有 API Key 也能生成日报。** 根据你平时使用的工具，在向导里选一项即可。

| 你的使用习惯 | 在向导中选择 |
| --- | --- |
| 已在 Codex CLI 用 ChatGPT 登录 | 1. Codex CLI |
| 已在 Antigravity CLI 用 Google 账户登录 | 2. Antigravity CLI（agy） |
| 想直接在 Claude Code 等客户端的对话里整理日报 | 3. 当前 Agent |
| 想用本机 Ollama 或自己的 API | 4. Ollama / API |
| 不调用模型，只在本机整理记录 | 5. 离线摘要 |

以后可重新运行 `mdbrain init` 切换方式。直接按回车保留当前摘要设置。首次跳过配置时使用离线摘要。

### 2. 接入本机的 AI 助手

同步时会自动备份需要修改的已有配置。想先查看哪些文件会改动，可单独运行 `mdbrain sync --dry-run`。

```bash
mdbrain sync
mdbrain status
```

`sync` 会为检测到的客户端同步规则、技能和 MCP 配置。用 `mdbrain status` 查看接入结果，然后重启已打开的客户端。通常由客户端启动 `mdbrain mcp`，无需手动运行。

### 3. 生成今天的日报

**使用 Codex CLI 或 Antigravity CLI 时**，mdbrain 会使用已登录的账号，把今天的工作记录整理成 Markdown 日报。Ollama、API 和离线摘要也使用同一条命令。

```bash
mdbrain digest
```

**选择「当前 Agent」时**，跳过上面的命令，直接在重启后的客户端里说「用 mdbrain 整理今天的工作并保存日报」。

有新记录时，日报会保存到知识库的 `daily/YYYY-MM-DD.md`。没有新增或更新的记录时，mdbrain 会跳过本次生成。以后可以直接问接入的助手「昨天做了什么？还有哪些没完成？」

### 4. 定时生成日报（可选）

macOS 和 Linux 用户可以安装定时任务。默认每天 22:30 检查今天和昨天的记录，暂时跳过最近 15 分钟仍有活动的会话。「当前 Agent」需要在对话中手动触发，请跳过这一步。

```bash
mdbrain schedule install --digest-only
```

可用 `mdbrain schedule status` 查看定时任务，用 `mdbrain schedule uninstall` 移除。想改为每 3 小时检查一次，可运行 `mdbrain schedule install --interval-hours 3`。

## 隐私与用量

- **哪些数据会交给模型？** 知识库保存在本机。选择云端 CLI、API 或当前 Agent 时，所选服务或客户端可能收到多个工具的对话摘录、项目名、文件路径、命令和 Git 提交信息。mdbrain 会在本地精简记录并遮盖可识别的密钥，但仍可能遗漏敏感信息。客户端也可能保留会话。
- **想知道哪些记录会用于生成日报？** 可以运行 `mdbrain digest --dry-run`。它只在终端显示本次整理出的脱敏记录，不调用模型，也不写入日报。正式生成时会重新扫描，无需先预览或逐次确认。
- **只想在本机生成日报？** 选择离线摘要或本机 Ollama。也可以用 `mdbrain digest --no-llm` 直接保存一份离线日报。完全离线使用时，还可用 `mdbrain update --mode off` 关闭自动检查更新。
- **用的是哪个账号？** 选择 Codex 或 Antigravity CLI 前，请先在对应客户端登录。向导会征得同意，用固定短消息测试，成功后才保存设置。mdbrain 不复制登录令牌，失败时不会改用其他服务。用量和费用取决于客户端的账号、套餐及计费设置。参见 [Codex 登录](https://learn.chatgpt.com/docs/auth) 和 [Antigravity CLI 非交互使用](https://antigravity.google/docs/cli/headless/)。
- **哪些助手能请求对话摘录？** 只有「当前 Agent」模式会开放 `prepare_digest` 和 `commit_digest`。所有接入此知识库的 MCP 客户端都能通过这两个工具请求材料和保存日报，请只接入可信客户端。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `mdbrain status` | 查看知识库、客户端、摘要设置和定时任务状态，不调用模型 |
| `mdbrain status --test` | 向选定的 Codex 或 Antigravity CLI 发送测试消息，可能消耗额度 |
| `mdbrain digest --date 2026-12-18` | 整理指定日期的记录，日期可替换 |
| `mdbrain logs --stats` | 查看摘要、MCP 调用和模型返回的 Token 用量统计 |
| `mdbrain reindex --full` | 根据 Markdown 文件重建本地搜索索引 |

### 初始化与重试

* `mdbrain init` 会补齐已有 `.gitignore` 中的 `.mdbrain/` 规则。修改已有配置前会备份为 `*.bak.<时间戳>`。若 `config.json` 格式错误，修正原文件后再运行即可。
* 如果 Git 已经跟踪 `.mdbrain/config.json`，忽略规则不会取消跟踪。向导会拒绝把 API Key 写进该文件，建议使用环境变量。
* 模型请求失败或返回空内容时，当天摘要会显示“待重试”。下次扫描该日期时自动重试，成功后替换临时摘要。超出定时扫描范围时可用 `mdbrain digest --date YYYY-MM-DD` 补跑。未配置模型或指定 `--no-llm` 时，离线摘要直接生效。

### 使用自己的 API Key 或本地 Ollama

运行 `mdbrain init`，选择「Ollama / API」，再选择 OpenAI 兼容接口、Anthropic、Gemini 或本地 Ollama。如果已通过环境变量设置 API Key，只需在向导里填入变量名。提示粘贴密钥时直接按回车即可。

如需手动配置，下面是 `~/mdbrain/.mdbrain/config.json` 中使用环境变量的示例。请保留其他设置。若已选择其他摘要方式，单独添加 `llm` 不会切换模式，需在向导中选择「已有模型」。

```json
{
  "llm": {
    "provider": "openai",
    "model": "gpt-5-mini",
    "baseUrl": "https://api.openai.com/v1",
    "apiKeyEnv": "OPENAI_API_KEY"
  }
}
```

---

## 自动更新与版本提醒

> 从 v0.2.2 起支持。通过 npm 全局安装的旧版用户，请先运行一次 `npm install -g mdbrain-cli@latest`，再用 `mdbrain init` 选择更新偏好。已有知识库和摘要设置可保留。

首次交互式运行 `mdbrain init` 时，npm 全局安装用户可以在摘要设置之后选择更新方式。**按回车启用自动更新**，只自动安装同一主版本的正式稳定版。跨主版本时仅提醒。已有设置会保留，未做选择的老用户及首次使用 `mdbrain init --yes` 的用户默认仅接收提醒。

| 命令 | 用途 |
| --- | --- |
| `mdbrain status` | 查看当前版本、缓存的 npm 版本、更新模式和最近结果 |
| `mdbrain update --check` | 手动查询 npm 最新稳定版，不安装 |
| `mdbrain update` | 立即升级，包括跨主版本升级 |
| `mdbrain update --mode auto` | 开启自动安装 |
| `mdbrain update --mode notify` | 仅提醒 |
| `mdbrain update --mode off` | 关闭自动检查，保留手动操作 |
| `mdbrain update --history` | 查看最近 200 条检查、安装、恢复及通知记录 |
| `mdbrain update --rollback` | 回退到本工具上次升级前验证过的版本，跳过刚撤销的版本，仍可手动升级 |

**在哪里看提醒？** 优先查看 macOS 通知中心或 Linux 桌面通知。自动安装成功后只发完成通知。若通知服务不可用或通过 SSH 使用，下一次普通交互式命令结束时会在终端补发一次。系统接收通知后仍可能被专注模式静音，可运行 `mdbrain update --history` 查看记录。已启动的 MCP 客户端需要重启才能加载新版本。

**何时检查？** 普通交互式 CLI 或定时摘要结束后，每 24 小时最多自动检查一次。仅使用 MCP 且没有运行定时摘要时不会自动检查。CI、`--json`、`--dry-run`、`--no-llm` 和初始化不会触发隐式更新。更新偏好按系统用户共享，与摘要模型设置独立。完全离线时请选择 `off`。

仅直接通过 npm 全局安装的 `mdbrain-cli` 支持自更新。源码、`npm link`、局部安装和 `npx` 可手动查版本，请通过原安装方式升级。安装失败会检查原版本，必要时尝试重新安装。回退需要原版本仍可从 npm 获取。详情见 [产品需求 F9](./docs/PRD.md#f9-自动更新与版本提醒)。

---

## 核心架构与数据目录

### 四层记忆

mdbrain 按用途把记忆分成四层。助手通过共享规则了解你的偏好和笔记位置，需要细节时再查阅相关文件。这样，日常对话就不用带上完整的历史记录。

| 层级 | 内容与位置 | 什么时候用 |
| --- | --- | --- |
| **L0 原始记录** | 各工具的本地会话日志、Git 提交 | 生成日报，或回到原始记录核对细节 |
| **L1 核心记忆** | `CORE.md` 中的偏好、协作规则和近期笔记目录 | `mdbrain sync` 将它接入客户端的全局规则，供日常对话使用 |
| **L2 情景记忆** | `daily/` 日报、`monthly/` 月度归档 | 按日期回顾工作进度，查找未完成的任务 |
| **L3 长期记忆** | `projects/` 项目决策、`notes/` 经验笔记、`skills/` 共享技能 | 按主题查找决策依据，复用已有流程 |

例如，`mdbrain digest` 从 L0 提取当天记录，在本机精简、脱敏后生成 L2 日报。第二天换到另一个助手，它可以根据 L1 的规则，通过 MCP 查阅这份日报。如果一项技术选型值得长期保留，可以自己写入 L3 项目笔记，或请助手保存。笔记通过本地 SQLite FTS5 检索，已有技能可用 `mdbrain sync` 同步。

### 数据目录

默认目录是 `~/mdbrain/`。你可以直接用编辑器查看或修改 Markdown 文件，也可以自行用 Git 备份。原始会话日志留在各个工具的目录里。

```text
~/mdbrain/
├── CORE.md         # 共享规则、个人偏好和近期笔记目录
├── daily/          # 按日期保存的日报
├── monthly/        # 月度归档目录
├── projects/       # 项目决策与经验
├── notes/          # 个人笔记
├── skills/         # 通过 mdbrain sync 共享的技能
├── skills-inbox/   # 待审核的候选技能
└── .mdbrain/       # 本地配置、运行日志和可重建的搜索索引
```

**当前进度**　日报可手动或定时生成。「当前 Agent」模式需要在对话中手动触发。月度归档目前需手动整理。每周自动整理记忆、自动生成月度归档、草拟技能及通过 CLI 审核技能仍在规划中。

---

## 文档导航

* [项目官网（GitHub Pages）](https://wwtplus.github.io/mdbrain/)
* [官网静态源码](./website/)
* [产品需求文档（PRD）](./docs/PRD.md)
* [技术架构设计（ARCHITECTURE）](./docs/ARCHITECTURE.md)
* [License (MIT)](./LICENSE)
