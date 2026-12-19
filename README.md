# mdbrain

> **One local Markdown brain for all your AI agents — shared memory, daily digests, and evolving skills.**
>
> 一份本地 Markdown，让 Claude Code、Codex、Antigravity、OpenCode 和 DeepSeek Harness 共享记忆。无需另配 API Key 即可开始。

---

## 为什么做 `mdbrain`？

如果你同时在用 **Claude Code、Codex、Antigravity、OpenCode** 等多个本地 AI Agent，一定遇到过这 4 个痛点：

1. **换个工具就失忆**：上午在 Claude Code 里定好的方案和踩过的坑，下午切到 Codex 还得重说一遍。
2. **第二天忘了昨天干了啥**：各家会话日志散落在不同目录，没法跨工具一键回顾昨天进度和未完待办。
3. **云端/向量记忆太黑盒**：不知道 AI 到底记了什么、有没有记错、有没有泄露隐私，删改困难还额外烧 Embedding 费用。
4. **重复踩坑无法沉淀**：同样的排查步骤和工作流反复教，却没有一套跨所有 Agent 通用的技能进化闭环。

**`mdbrain` 的解法极其克制：**
* **100% 本地纯 Markdown**：零云端绑定、零重型向量数据库，人用任何编辑器可直接读写，Git 原生备份。
* **冷热分层、极度省 Token**：主库只存高密度摘要与结构化知识，原始对话留在各端本地作冷备；本地 SQLite FTS5 索引实现毫秒级检索，**0 后台 Embedding 费用**。
* **四层闭环自动进化**：静态全局规则 + 每日日志脱水摘要 + 每周记忆整理消冲突 + 人工把关的 `SKILL.md` 技能提炼与多端同步。

---

## 核心架构（四层闭环）

```text
各 Agent 本地原始会话日志（Claude Code / Codex / Antigravity / OpenCode） + Git Log  [L0 原始冷数据]
        │
        ▼  mdbrain digest（本地脱水过滤 + 脱敏 + 轻量模型摘要，每日定时）
daily/YYYY-MM-DD.md                                                                 [L2 每日情景摘要]
        │
        ▼  mdbrain consolidate（每周整理：晋升 / 消冲突 / 归档 / 技能草拟）
        ├──▶ CORE.md / projects/ / notes/                                           [L1 & L3 长期记忆]
        └──▶ skills-inbox/ ──(人工确认)──▶ skills/<name>/SKILL.md                    [L3 共享技能库]
                                                  │
                       ┌──────────────────────────┴──────────────────────────┐
                       ▼                                                     ▼
           全局规则 & skills 软链接同步                              本地轻量 MCP Server
 (Claude Code / Codex / Antigravity / OpenCode)                 (跨项目安全检索与读写)
```

---

## 数据目录结构（默认 `~/mdbrain/`）

```text
~/mdbrain/
├── CORE.md                 # 全局核心规则与个人偏好（精简 <200 行，软链接同步各端）
├── daily/                  # 每日跨端工作摘要（如 2026-12-13.md）
├── monthly/                # 月度压缩归档（如 2026-12.md）
├── projects/               # 按项目沉淀的架构、决策、规范、踩坑记录
├── notes/                  # 个人知识笔记、技术复盘与思考
├── skills/                 # 正式生效的共享技能（SKILL.md，软链接同步各端）
├── skills-inbox/           # 自动提炼的候选技能待审箱（人工确认后移入 skills/）
└── .mdbrain/               # 内部配置与可随时重建的本地 SQLite FTS5 索引（不入 Git）
```

---

## 快速安装与极简 CLI

```bash
# 0. 全局安装（Node.js >= 20）
npm install -g mdbrain-cli

# 1. 创建知识库，选择摘要方式和更新偏好（--yes 跳过交互）
mdbrain init

# 2. 探测本机四端 Agent 并同步全局规则、skills 软链接与 MCP 配置（自动备份原文件）
mdbrain sync

# 3. 一键体检：查看知识库、四端接入、LLM 配置与定时任务状态
mdbrain status

# 4. 预览后生成日报。当前 Agent 模式在对话里请求整理，跳过第二条命令
mdbrain digest --dry-run
mdbrain digest

# 5. 查看运行日志、按模型统计的 Token 账单与 MCP 读写审计
mdbrain logs --stats

# 6. 启动本地 stdio MCP Server（由 Claude Code / Codex / Antigravity / OpenCode 自动拉起）
mdbrain mcp

# 7. 可选，每天生成摘要（当前 Agent 模式下手动触发）
mdbrain schedule install --digest-only
```

每周整理 `mdbrain consolidate` 和技能审核 `mdbrain skill review` 计划在 Phase 3 提供。

### 没有 API Key，怎么选？

在 `mdbrain init` 里选择摘要方式。再次运行可切换，`--yes` 保留原设置。

| 使用场景 | 初始化选择 | 如何生成摘要 |
| --- | --- | --- |
| 已在 Codex CLI 用 ChatGPT 登录 | Codex CLI | `mdbrain digest` 或定时任务 |
| 已在 Antigravity CLI 用 Google 账户登录 | Antigravity CLI（agy） | `mdbrain digest` 或定时任务 |
| 正在使用 Claude Code 等 MCP 客户端 | 当前 Agent | 执行 `mdbrain sync`，重启客户端，告诉它“用 mdbrain 整理今天的工作并保存日报” |
| 数据只留本机 | 离线摘要或本机 Ollama | `mdbrain digest` 或定时任务 |

选择 CLI 后，向导会说明发送范围，征得同意后用固定短消息测试，成功才保存。请先在官方客户端完成登录。用量和费用由客户端实际使用的账号、套餐及计费设置决定。普通 `mdbrain status` 只做本地检查，`mdbrain status --test` 可重新发起一次 CLI 测试，可能消耗额度。

**共享范围**　`mdbrain digest --dry-run` 可先在本地预览。云端 CLI 或当前 Agent 会收到跨工具的脱敏对话摘录、项目名、文件路径、命令和 Git 信息。脱敏无法识别所有隐私，客户端也可能保留会话。mdbrain 不复制登录令牌，失败时不会改用其他服务。参见 [Codex 登录](https://learn.chatgpt.com/docs/auth) 和 [Antigravity CLI 非交互使用](https://antigravity.google/docs/cli/headless/)。

**当前 Agent 模式**　仅在此模式下向连接此库的 MCP 客户端开放 `prepare_digest` 和 `commit_digest`。请只连接可信客户端。由当前对话生成并提交摘要，无需额外启动模型。后台任务不会代替 Agent 工作或推进摘要进度。显式运行 `--no-llm` 仍会提交离线摘要。

### 初始化与重试

* `mdbrain init` 会补齐已有 `.gitignore` 中的 `.mdbrain/` 规则。修改已有配置前会备份为 `*.bak.<时间戳>`。若 `config.json` 格式错误，修正原文件后再运行即可。
* 如果 Git 已经跟踪 `.mdbrain/config.json`，忽略规则不会取消跟踪。向导会拒绝把 API Key 写进该文件，建议使用环境变量。
* 模型请求失败或返回空内容时，当天摘要会显示“待重试”。下次扫描该日期时自动重试，成功后替换预览。超出定时扫描范围时可用 `mdbrain digest --date YYYY-MM-DD` 补跑。未配置模型或指定 `--no-llm` 时，离线摘要直接生效。

### 配置摘要模型（BYOK 或本地 Ollama）

在 `~/mdbrain/.mdbrain/config.json` 中添加 `llm` 字段即可支持 **OpenAI 兼容接口 / Anthropic / Gemini / 本地 Ollama**：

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

* 也可在本地离线场景设为 `"provider": "ollama", "model": "qwen3:8b"`，或直接运行 `mdbrain digest --no-llm`。

---

## 自动更新与版本提醒

> 从 v0.2.2 起支持。通过 npm 全局安装的旧版用户，请先运行一次 `npm install -g mdbrain-cli@latest`，再用 `mdbrain init` 选择更新偏好。已有知识库和摘要设置可保留。

首次交互式运行 `mdbrain init` 时，npm 全局安装用户可以在摘要设置之后选择更新方式。**按回车启用自动更新**，只自动安装同一主版本的正式稳定版。跨主版本时仅提醒。已有设置会保留，未做选择的老用户及首次使用 `--yes` 的用户默认仅接收提醒。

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

## 设计铁律

1. **一切皆标准 Markdown**：即使哪天卸载 `mdbrain`，你的全部知识、日记和技能依然是完好可读的纯文本文件。
2. **只存摘要，不搬垃圾**：原始会话留原地，摘要带来源溯源标签（工具 / 项目 / 时间）。
3. **Token 极度克制**：MCP 按需检索、本地脚本先脱水 80%+ 噪音、摘要任务支持轻量便宜模型或本地 Ollama。
4. **人机边界清晰**：摘要与记忆整理可自动运行，但 **Skill 上线必须经过人工确认**。

---

## 文档导航

* [项目官网（GitHub Pages）](https://wwtplus.github.io/mdbrain/)
* [官网静态源码](./website/)
* [产品需求文档（PRD）](./docs/PRD.md)
* [技术架构设计（ARCHITECTURE）](./docs/ARCHITECTURE.md)
* [License (MIT)](./LICENSE)
