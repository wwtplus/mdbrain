# mdbrain

> **One local Markdown brain for all your AI agents — shared notes, daily digests, and reusable skills.**
>
> 一份本地 Markdown，让 Claude Code、Codex、Antigravity、OpenCode、DeepSeek Harness 和 WorkBuddy 共享记忆。无需另配 API Key 即可开始。

上午在 Claude Code 里定下的方案，下午换到 Codex 也能接着用。把决策记到项目笔记里，或把当天的对话和 Git 提交整理成日报。接入同一知识库的助手就能按需查阅这些记录。

[用两台 Mac 工作？了解如何在局域网共享记忆](#两台-mac-在局域网共享记忆)

## 快速上手

### 让 AI 助手安装

把下面这段话发送给能操作本机终端的 AI 助手。

> 请按 https://wwtplus.github.io/mdbrain/install.md 帮我安装 mdbrain。先检查环境，向我确认接入的助手、整理方式和定时计划，再配置并验证结果。

助手会先检查本机环境，列出建议接入的客户端、要修改的文件和整理方式。确认后，助手可以完成配置。重启客户端、首次信任 WorkBuddy 连接器等操作仍可能需要你处理。仓库内可直接阅读 [安装指南](website/install.md) 和 [助手文档索引](website/llms.txt)。`doctor` 和 `setup` 从 v0.2.3 起提供。旧版用户可先用 `mdbrain --version` 查看版本，按原安装方式升级。

### 在终端安装

需要 Node.js 20 或更高版本。执行以下命令，查看推荐配置后按提示确认。

```bash
npm install -g mdbrain-cli
mdbrain setup
```

新知识库优先推荐已用 ChatGPT 登录的 Codex CLI，其次是可运行的 Antigravity CLI。没有合适的 CLI 时，有可接入客户端就建议用当前 Agent，否则使用离线摘要。再次运行保留已有摘要方式、更新偏好及任务。配置模型时会用一条固定消息验证响应，可能消耗额度。正式整理可能将脱敏后的会话、路径、命令和 Git 信息发给所选服务。

### 脚本与多设备安装

```bash
mdbrain doctor --json
mdbrain setup --agents codex,workbuddy --digest codex --interval-hours 3 --idle-minutes 15 --updates auto --notifications on --dry-run --json
```

示例假设两个客户端均已安装，Codex 已用 ChatGPT 登录，mdbrain 由 npm 全局安装。根据检查结果修改选项。确认后把 `--dry-run` 换成 `--yes`，其他参数保持不变。最后用 `mdbrain status --json` 查看实际状态。无需重复测试模型。

| 选项 | 说明 |
| --- | --- |
| `--path <dir>` | 使用指定知识库并将其设为默认。默认查找 `MDBRAIN_VAULT`、`~/.mdbrainrc`、`~/mdbrain` |
| `--agents <ids>` | 英文逗号分隔，默认同步检测到且可接入的客户端。用 `none` 跳过同步。此选项不限制日报采集来源 |
| `--digest <mode>` | `codex`、`agy`、`agent`、`offline`、`existing`（已保存的模型），或 `ollama`、`openai`、`anthropic`、`gemini` 搭配 `--model <name>`。新 API 凭据请在本机设环境变量 |
| `--interval-hours`、`--idle-minutes` | 分别接受 1–24 和 0–1440。新库选择 CLI 或模型接口，系统支持且无既有任务时，默认每 3 小时检查空闲 15 分钟的会话 |
| `--no-schedule` | 跳过系统定时配置，保留已有任务。当前 Agent 由客户端安排 |
| `--updates auto\|notify\|off` | 所有知识库共享。通过 npm 全局安装、首次新建知识库且没有既有偏好时默认自动更新 |
| `--notifications on\|off` | 本库的整理异常提醒，默认开启 |

`--dry-run` 不写入也不测试模型。非交互式执行或使用 `--json` 时，需要 `--yes` 才会应用。退出码 0 表示检查、预览或本地配置成功，2 且 `needsConfirmation=true` 表示等待确认，1 表示失败。模型测试失败时不会写入安装配置。后续失败可能已有部分步骤完成，请核对状态后重试。验收报告的 `pending` 会列出尚未验证的连接、首次定时执行和首份日报。

## 分步手动配置

已用 `setup` 完成配置时，可直接跳到生成日报的步骤。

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
| 想直接在 WorkBuddy、Claude Code 等客户端的对话里整理日报 | 3. 当前 Agent |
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

#### 接入腾讯 WorkBuddy 桌面端

先启动一次 WorkBuddy。只想接入这一个客户端时，运行以下命令。

```bash
mdbrain sync --agent workbuddy --dry-run
mdbrain sync --agent workbuddy
mdbrain status
```

重启 WorkBuddy，打开「专家·技能·连接器 → 连接器 → 自定义连接器」，找到 `mdbrain`，首次连接点击「信任」。新建会话，试着说「用 mdbrain 的 list_recent 列出最近的笔记」。“已配置”表示本地文件齐全。重启后看到“已连接”，说明 mdbrain 已收到该客户端的 MCP 握手。

| 用途 | WorkBuddy 用户目录 |
| --- | --- |
| 共享规则 | `~/.workbuddy/rules/mdbrain.md` 链接到 `CORE.md` |
| 共享技能 | `~/.workbuddy/skills/<名称>` 链接到知识库中已批准的技能 |
| MCP | 在 `~/.workbuddy/mcp.json` 的 `mcpServers` 中合并 `mdbrain` |
| 日报来源 | 只读扫描 `~/.workbuddy/projects/**/*.jsonl` 中的用户提问和已完成的助手回复 |

使用 WorkBuddy 登录账号写日报时，在 `mdbrain init` 里选 **3. 当前 Agent**，重启客户端后应能看到 6 个工具。其他模式提供 4 个记忆工具，也可以将 WorkBuddy 会话纳入日报。只在 macOS 的 WorkBuddy 5.13.2 做过实机验证。

### 3. 生成今天的日报

**使用 Codex CLI 或 Antigravity CLI 时**，mdbrain 会使用已登录的账号，把今天的工作记录整理成 Markdown 日报。Ollama、API 和离线摘要也使用同一条命令。

```bash
mdbrain digest
```

**选择「当前 Agent」时**，跳过上面的命令，直接在重启后的客户端里说「用 mdbrain 整理今天的工作并保存日报」。

有新记录时，日报会保存到知识库的 `daily/YYYY-MM-DD.md`。没有新增或更新的记录时，mdbrain 会跳过本次生成。以后可以直接问接入的助手「昨天做了什么？还有哪些没完成？」

### 4. 定时生成日报（可选）

macOS 和 Linux 用户可以安装定时任务。默认每天 22:30 检查今天和昨天的记录，暂时跳过最近 15 分钟仍有活动的会话。选择「当前 Agent」时跳过这条命令。

```bash
mdbrain schedule install --digest-only
```

可用 `mdbrain schedule status` 查看定时任务，用 `mdbrain schedule uninstall` 移除。想改为每 3 小时检查一次，可运行 `mdbrain schedule install --interval-hours 3`。

**通过 WorkBuddy 定时生成**　选择「当前 Agent」后，运行 `mdbrain schedule workbuddy`，将输出的完整提示词粘贴到 WorkBuddy 的「定时任务 → 新建」中。选择**本地**任务，保持电脑和客户端运行。建议先单次试跑，检查 `daily/` 后再改为每天执行。每次处理当天的新记录。

请核对任务实际显示的工作区、权限和账号用量。实测中，通过对话创建的任务即使要求默认权限，也可能保存为完全访问。该命令只输出提示词，不创建任务。查看、暂停和删除这类任务请在 WorkBuddy 中操作。

## 两台 Mac 在局域网共享记忆

两台 Mac 都需要 mdbrain v0.2.4 或更新版本，并各自有一个本地知识库。已有知识库可以直接使用。在同一可信的 IPv4 局域网内，先在第一台运行 `mdbrain peer pair`，再在第二台运行 `mdbrain peer join 826391`，把数字换成第一台显示的六位码。配对码五分钟有效。找不到设备时在第二条命令后加 `--host 192.168.1.10`，换成第一台的局域网地址。

核对两个终端的校验串完全一致，再分别输入 `yes`。确认后会首次双向同步并安装当前用户的登录后台任务。两台 Mac 登录、唤醒且能互相访问时，加入方每分钟尝试同步一次。离线期间各自正常读写。需要立即交接时执行 `mdbrain peer sync`。如果 macOS 询问本地网络访问权限，允许后再试。每台 Mac 同时支持一个配对库。

- **共享范围**　共享 `CORE.md` 的规则与偏好，以及 `daily/`、`monthly/`、`projects/`、`notes/`、`skills/` 下正式的 Markdown 文件。内容原样传输，包括写进笔记的敏感信息。只配对你信任的 Mac。原始对话、待审核技能、隐藏文件、脚本、密钥配置、日志、任务、索引和处理进度留在本机。新技能需要在接收端运行 `mdbrain sync` 接入助手。
- **日报**　每台照常写自己的 `daily/YYYY-MM-DD.md`。另一台的日报存在 `daily/YYYY-MM-DD/设备ID.md`。通过 MCP 按原路径读取能看到两份，全文搜索也能查到。同步传输已经保存的记忆，不会触发模型整理。
- **冲突与删除**　首次配对时，全新默认规则会接收另一台的自定义规则。其他同名内容不同会保留双方版本。有共同版本后会尝试用系统 Git 合并，合并失败或一边删除另一边又修改时，请用 `mdbrain peer conflicts` 查看对端副本。将两边对应文件整理为一致再同步。单边删除会传到另一台，旧版本在本地 `.mdbrain/peer/versions/`，解除配对不会删除已收到的记忆。重要内容请另行备份。
- **排查**　`mdbrain status` 和 `mdbrain peer list` 显示最近同步、本机变更和冲突数。后台任务没有运行时执行 `mdbrain peer start`。从两台电脑分别执行 `mdbrain peer remove` 可以停止服务并解除配对。当前支持单文件最多 4 MiB、每方向单条消息最多 32 MiB。

## 隐私与用量

- **不希望采集 WorkBuddy 会话？** `--agent` 只限制本次同步，日报默认扫描本机支持的会话目录。可在知识库 `.mdbrain/config.json` 中将 `agents.workbuddy` 设为 `false`，跳过该客户端的同步和采集。已有链接和 MCP 配置会保留，如需断开，请在 WorkBuddy 中停用连接器。

- **哪些数据会交给模型？** 知识库保存在本机。选择云端 CLI、API 或当前 Agent 时，所选服务或客户端可能收到多个工具的对话摘录、项目名、文件路径、命令和 Git 提交信息。mdbrain 会在本地精简记录并遮盖可识别的密钥，但仍可能遗漏敏感信息。客户端也可能保留会话。
- **想知道哪些记录会用于生成日报？** 可以运行 `mdbrain digest --dry-run`。它只在终端显示本次整理出的脱敏记录，不调用模型，也不写入日报。正式生成时会重新扫描，无需先预览或逐次确认。
- **只想在本机生成日报？** 选择离线摘要或本机 Ollama。也可以用 `mdbrain digest --no-llm` 直接保存一份离线日报。完全离线使用时，还可用 `mdbrain update --mode off` 关闭自动检查更新。
- **用的是哪个账号？** 选择 Codex 或 Antigravity CLI 前，请先在对应客户端登录。向导会征得同意，用固定短消息测试，成功后才保存设置。mdbrain 不复制登录令牌，失败时不会改用其他服务。用量和费用取决于客户端的账号、套餐及计费设置。参见 [Codex 登录](https://learn.chatgpt.com/docs/auth) 和 [Antigravity CLI 非交互使用](https://antigravity.google/docs/cli/headless/)。
- **哪些助手能请求对话摘录？** 只有「当前 Agent」模式会开放 `prepare_digest` 和 `commit_digest`。所有接入此知识库的 MCP 客户端都能通过这两个工具请求材料和保存日报，请只接入可信客户端。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `mdbrain doctor --json` | 检查安装环境、客户端和整理选项 |
| `mdbrain setup --dry-run` | 预览接入计划与文件变动 |
| `mdbrain setup` | 确认计划并执行安装验收 |
| `mdbrain sync --agent workbuddy` | 只同步 WorkBuddy 的规则、技能和 MCP 配置 |
| `mdbrain peer pair` / `mdbrain peer join <code>` | 两台 Mac 配对，启用全库双向同步 |
| `mdbrain peer sync` / `mdbrain peer list` | 立即同步或查看最近同步状态 |
| `mdbrain peer conflicts` / `mdbrain peer remove` | 查看冲突或解除本机配对 |
| `mdbrain schedule workbuddy` | 输出 WorkBuddy 本地日报任务的提示词 |
| `mdbrain status` | 查看上次成功整理、待处理记录、模型状态和下一次定时任务 |
| `mdbrain status --days 30 --verbose` | 查看近 30 天会话和 MCP 调用，以及同步、模型用量和版本详情 |
| `mdbrain status --test` | 给已选 CLI 或模型接口发送固定短消息，可能消耗额度 |
| `mdbrain status --json` | 输出机器可读的本地检查结果，可与 `--days` 和 `--test` 组合 |
| `mdbrain digest --date 2026-12-18` | 整理指定日期的记录，日期可替换 |
| `mdbrain logs --stats` | 查看摘要、MCP 调用和模型返回的 Token 用量统计 |
| `mdbrain reindex --full` | 根据 Markdown 文件重建本地搜索索引 |

### 怎么知道日报有没有在整理？

运行 `mdbrain status`，先看“最近成功”和“待整理”。定时任务扫描过，可能只是没有新增内容。模型失败时保存的临时预览也不会算作成功。活跃会话会等到空闲后再处理。超出定时回看范围的记录，可以按提示用 `mdbrain digest --date YYYY-MM-DD` 补跑。

- **整理模型**　默认只在本地检查。当前模型过去 24 小时有成功调用，就能看到时间和来源。切换模型或缺少近期结果时显示“待验证”。`mdbrain status --test` 可验证 Codex、Antigravity CLI、OpenAI 兼容接口、Anthropic、Gemini 或 Ollama，只发送固定测试消息，不附带笔记或会话。离线模式跳过推理，“当前 Agent”模式只查看本地 MCP 状态和最近提交。
- **会话与用量**　默认查看近 7 个自然日，可用 `--days 1` 到 `--days 30` 调整。跨天会话按 ID 去重，待整理按日期分别计算，包含关联 Git 记录。MCP 的“未确认”表示没有可识别的活跃连接，旧日志中的调用可能归到“来源未知”。今日、本月和累计 Token 取自保留的日志，包含已上报用量的测试，缺少数据时标记“部分”或“未上报”。
- **异常提醒**　启用系统定时整理并配置模型后，近 7 天仍有待处理记录，且连续失败 3 轮、积压超过 24 小时或定时任务错过多个周期时，mdbrain 会尝试发出 macOS 或 Linux 桌面通知。每个知识库同类问题每天最多提醒一次，成功整理并清空积压后提醒恢复。发送失败时在交互式终端补报。没有常驻监控，若定时任务完全停止，下次在终端执行 `status`、`sync`、`logs`、`reindex` 或 `digest` 时才有机会发现。
- **关闭提醒**　在知识库 `.mdbrain/config.json` 的 `digest` 对象中设置 `"notifications": false`，保留其他设置。手动整理、离线摘要和“当前 Agent”模式默认不会发送这些异常提醒。版本更新提醒单独设置。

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

**何时检查？** 普通交互式 CLI 或定时摘要结束后，每 24 小时最多自动检查一次。仅使用 MCP 且没有运行定时摘要时不会自动检查。CI、`doctor`、`setup`、`mdbrain status`、`--json`、`--dry-run`、`--no-llm` 和初始化不会触发隐式更新。更新偏好按系统用户共享，与摘要模型设置独立。完全离线时请选择 `off`。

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

**当前进度**　日报可手动或定时生成。「当前 Agent」模式支持在对话中请求日报，也可由 WorkBuddy 本地定时任务发起。月度归档目前需手动整理。每周自动整理记忆、自动生成月度归档、草拟技能及通过 CLI 审核技能仍在规划中。

---

## 文档导航

* [项目官网（GitHub Pages）](https://wwtplus.github.io/mdbrain/)
* [官网静态源码](./website/)
* [产品需求文档（PRD）](./docs/PRD.md)
* [技术架构设计（ARCHITECTURE）](./docs/ARCHITECTURE.md)
* [License (MIT)](./LICENSE)
