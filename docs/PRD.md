# mdbrain 产品需求文档（PRD）

## 1. 背景与问题定义

随着 AI Coding Agent 进入多工具并存阶段，开发者经常在同一天内交替使用 **Claude Code、Codex、Antigravity、OpenCode** 等本地 Agent，导致严重的上下文割裂：

1. **跨工具记忆孤岛**：每个 Agent 有各自的规则文件（`CLAUDE.md`、`AGENTS.md` 等）与私有记忆，切换工具必须重新交代背景。
2. **情景记忆断档**：第二天很难跨工具快速回答“我昨天做了什么、做到哪了、还有什么坑没填”。
3. **黑盒方案心智负担重**：云端 SaaS 或向量库记忆方案存在隐私顾虑、黑盒难排错、后台持续消耗 Embedding/LLM 费用等问题。
4. **重复经验无法升华成技能**：高频踩坑和固定工作流停留在一次性聊天里，无法沉淀为跨所有 Agent 通用的 `SKILL.md`。

---

## 2. 产品定位与目标

* **产品名称**：`mdbrain`
* **产品定位**：面向多 Agent 开发者的**纯本地 Markdown 共享记忆、每日摘要与技能进化 CLI + MCP 工具**。
* **核心目标**：
  1. 用一套透明、轻量的本地 Markdown 目录，同时满足**人类阅读/编辑**与**多 Agent 共享读写**；
  2. 通过**日志脱水 + 定时摘要**，低成本解决“跨工具记住每天做了什么”；
  3. 通过**周度整理 + 人工把关的 `SKILL.md` 提炼**，让个人外脑随时间自动去重、保鲜并持续进化。

### 四层记忆的使用边界

按[四层记忆模型](./ARCHITECTURE.md#四层记忆模型)组织信息。L0 原始记录用于生成日报和追溯细节，L1 核心记忆提供共享规则和笔记目录，L2 情景记忆支持按日期回顾工作，L3 长期记忆用于复用决策、经验和技能。只在需要时读取日报或项目笔记，普通检索不采集原始会话。

### 边界定义（非目标 / Non-Goals）
* ❌ 不做云端账号体系与 SaaS 托管；
* ❌ 不引入重型向量数据库或常驻重量级后台服务；
* ❌ 不把原始聊天记录全量搬运进主知识库；
* ❌ 不做重型前端大平台（所有数据可直接用任意文本/Markdown 编辑器打开）。

---

## 3. 目标用户与典型使用场景

### 目标用户
重度使用 2 个及以上本地 AI Agent（如 Claude Code + Codex + Antigravity + OpenCode）的个人开发者、架构师、独立开发者。

### 核心场景
1. **跨工具无缝接力**：上午在 Claude Code 做架构设计并踩了一个依赖坑，下午在 Codex 写实现时直接问“上午的方案和坑是什么”，Codex 通过 MCP 秒查共享记忆继续干活。
2. **次日快速回忆**：第二天早上在任意 Agent 中问“我昨天做了什么，还有哪些没收尾？”，直接读取 `daily/YYYY-MM-DD.md` 精准回答。
3. **长期知识沉淀**：把平时积累的项目约定、架构决策、技术笔记统一存在 `projects/` 和 `notes/`，人机共用、永不锁定。
4. **技能提炼（规划中）**　每周整理时，系统从多次出现的部署或排错流程中草拟 `SKILL.md`。用户审核通过后，可同步到已接入的助手。

---

## 4. 功能需求拆解

### F1. 统一本地知识库初始化（`mdbrain init`）
* 创建标准目录结构（`~/mdbrain/`，支持自定义路径）：
  * `CORE.md`：全局个人档案、固定偏好、编码与沟通规范、记忆调用约定；
  * `daily/`：按天存放的跨端工作摘要（`YYYY-MM-DD.md`）；
  * `monthly/`：按月归档的压缩摘要（`YYYY-MM.md`）；
  * `projects/`：按项目组织的长期决策、架构与踩坑记录；
  * `notes/`：个人通用知识笔记与思考；
  * `skills/`：正式生效的共享技能目录；
  * `skills-inbox/`：待人工审核的候选技能目录；
  * `.mdbrain/`：配置文件 `config.json` 与可重建的本地 SQLite FTS5 索引（默认加入 `.gitignore`）。
* 自动初始化 Git 仓库。已有 `.gitignore` 时保留用户规则并按需补齐 `.mdbrain/`，重复执行不重复写入。Git 已跟踪配置文件时，禁止向导保存明文密钥。
* 重新初始化保留已有 `config.json`。JSON 无效时提示路径并停止，避免在错误信息中展示文件内容。修改已有配置前生成 `*.bak.<时间戳>` 备份。
* 在交互式终端中可选引导配置每日摘要大模型（OpenAI 兼容 / Anthropic / Gemini / 本地 Ollama，自动以 `600` 权限写入 `.mdbrain/config.json`；传 `--yes` 可跳过进入非交互模式）。
* 无密钥向导探测 Codex CLI、Antigravity CLI 的可执行性，提供当前 Agent、离线和已有模型选项。区分找到程序、能启动、登录状态与真实推理结果。用户同意数据范围和测试后才向 CLI 发送固定短消息，失败保留原配置。普通体检不生成内容，`status --test` 显式验证所选 CLI。

### F2. 多 Agent 规则与技能软链接同步（`mdbrain sync`）
* 自动探测本机已安装的 **Claude Code、Codex、Antigravity、OpenCode、DeepSeek Harness（`dsh`）** 配置路径：
  * 将 `CORE.md` 安全链接（或按配置挂载）到各端全局规则入口（`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、`~/.gemini/config/GEMINI.md`、`~/.config/opencode/AGENTS.md`、`~/.dsh/AGENTS.md`）；
  * 将 `skills/` 下的正式技能同步/软链接至各端各自的全局 skills 目录（含 `~/.dsh/skills/`）。
* 冲突保护：若目标位置已有用户原文件，自动备份后再提示合并或链接，绝不静默覆盖。

### F3. 本地轻量 MCP Server（`mdbrain mcp`）
* 采用 `stdio` 传输协议，由各 Agent 按需拉起，零常驻端口占用。
* 提供精简、低 Token 占用的核心工具集：
  * `search_memory`：基于 SQLite FTS5 的全文/关键词/标签/目录混合检索，返回精简片段与路径；
  * `read_memory`：按路径读取指定 Markdown 笔记；
  * `write_memory`：按规范结构创建或更新笔记（自动维护 YAML frontmatter 并增量刷新索引）；
  * `list_recent`：快速获取最近 N 天的 `daily/` 摘要或近期更新的记忆列表。
* 仅在当前 Agent 模式开放两步摘要。用户请求整理后，`prepare_digest` 按完整会话分批返回脱敏材料，`commit_digest` 只提交该批次并刷新索引。拒绝重复、过期和进度冲突的提交。普通查询不采集会话。
* 跨项目沙箱无阻：无论 Agent 在哪个代码仓库运行，均可无权限拦截地读写 `~/mdbrain/`。
* 在 `CORE.md` 中默认约定**按需检索**（不要求每轮必查），控制上下文 Token 消耗。

### F4. 每日会话日志脱水与摘要（`mdbrain digest`）
* 通过插件化 Adapter 扫描当日（或指定日期范围）有更新的本地日志源：
  * Claude Code 本地会话日志（JSONL）；
  * Codex 本地会话日志（JSONL）；
  * Antigravity 本地会话日志（JSONL）；
  * OpenCode 本地会话库（SQLite 只读查询）；
  * 可选：配置的工作区 `git log`（当日提交摘要）。
* **本地脱水预处理（0 Token）**：
  * 自动剥离大段工具原始输出（如 `read_file` 源码块、超长构建日志、base64 内容）；
  * 自动脱敏（正则过滤常见 API Key、Token、Bearer、私钥、密码等敏感信息）。
* **轻量模型摘要生成**：
  * 仅输出高密度结构化摘要写入 `daily/YYYY-MM-DD.md`（分区：完成事项、关键决策、踩坑与解法、未完待办）；
  * 每条摘要附带溯源标签（如 `[Claude Code | project-a | 14:30]`），便于极少数情况下回查原日志；
  * 支持同一天内多次增量运行（幂等更新，不重复堆砌）；
  * 模型异常或空响应时保留待重试预览，下次扫描该日期时重试。成功后替换预览并保留手工备注。主动离线和未配置模型的摘要正常标记完成。
  * 复用用户本机已登录的官方 CLI，禁止代管订阅凭据、自动切换服务或将摘要自身当成新工作。仅有新增内容才发起请求。当前 Agent 模式不自动运行推理。

### F5. 每周记忆整理（规划中，`mdbrain consolidate`）
* 扫描过去 7 天（可配置）的 `daily/` 摘要与现有 `projects/`、`CORE.md`：
  1. **晋升**：识别具有长期复用价值的架构决策、高频踩坑与个人偏好，生成更新建议或写入对应 `projects/` / `notes/`；
  2. **冲突消解**：当最新决策与旧记忆冲突时，以最新结论为准更新旧文档并标注更新日期；
  3. **月度压缩**：跨月时自动将上月 `daily/` 聚合成 `monthly/YYYY-MM.md`，保留历史脉络。

### F6. 技能提炼与人工审核闭环（规划中，`mdbrain skill`）
* 在 `consolidate` 阶段同步识别**重复出现 ≥2 次的排查套路、固定工作流或复杂操作 SOP**，草拟符合开放 `SKILL.md` 标准的技能文件，输出至 `skills-inbox/<skill-name>/SKILL.md`。
* **严格人工把关（Human-in-the-Loop）**：候选技能不会自动生效。
* 提供 `mdbrain skill review` / `approve` / `reject` 命令：用户审核通过后，将技能移入 `skills/` 并刷新已接入客户端的软链接。

### F7. 定时任务一键管理（`mdbrain schedule`）
* 支持 macOS `launchd` 与 Linux `cron`：
  * 默认配置每日晚间自动执行 `mdbrain digest`（可选白天每 2～3 小时增量执行）；
  * 当前 CLI 默认只安装摘要任务。两端均支持 `--digest-only`，周度整理任务留待 Phase 3。
* 提供 `schedule install` / `status` / `uninstall` 一键管理。

### F8. 本地运行日志、Token 账单与 MCP 审计（`mdbrain logs`）
* **全生命周期事件记录**：统一记录 4 类本地事件（按月分片存储于 `.mdbrain/logs/events-YYYY-MM.jsonl`，不入 Git）：
  1. **提炼流水线**（`digest` / `consolidate`）：触发来源（手动/定时）、日期、扫描端、命中会话数、脱水前后字符数与压缩率、脱敏拦截次数、调用 `provider/model`、Token 消耗明细（输入 / 输出 / 思考 / 缓存 / 总计）、耗时、产物路径及降级原因；
  2. **MCP 读写审计**（`mcp`）：工具名（`search_memory` / `read_memory` / `write_memory` / `list_recent`）、关键参数摘要（如 `query` / `path` / `mode`）、命中数或写入字节数、耗时与执行状态；
  3. **同步与维护变更**（`sync` / `reindex` / `skill` / `schedule`）：涉及 Agent、软链接与配置备份路径（`*.bak.*`）、索引变更统计与技能审核记录；
  4. **告警与异常**：集中记录解析失败、LLM 报错或超时等，便于排查定时任务静默失败。
* **隐私与体积约束**：日志中**严禁记录** API Key、原始会话正文与笔记正文；按月分片且支持保留周期清理（默认保留最近 6 个月）。
* **CLI 查询与统计面板**：提供 `mdbrain logs`（支持 `--type`、`--month`、`--errors`、`--stats`、`--limit`、`--json`），一键查看时间线、按模型分组的 Token 消耗账单、累计脱水率与 MCP 命中率；提供 `mdbrain status` 一键体检（汇总 Vault 文档数、四端 Agent 规则与 MCP 接入状态、LLM 配置与定时任务状态）。

### F9. 自动更新与版本提醒

**目标**　用户即使平时只在 Agent 中工作，也能在定时摘要运行后通过系统通知获知更新。首期采用系统原生通知和 CLI 两个渠道，不向 AI 对话或 MCP 工具结果插入版本提醒。

#### 初始化与用户选择

首次交互式 `mdbrain init` 在摘要配置之后单独询问更新偏好。对可自更新的 npm 全局安装，默认选中“自动更新”，按回车确认。向导应说明联网频率、全局安装范围和系统通知用途。偏好按操作系统用户保存，多份知识库共享。重复初始化沿用已选模式。旧用户尚未做出选择，或首次使用 `--yes` 跳过向导时，按“仅提醒”处理。

| 模式 | 检测到新的正式稳定版时 |
| --- | --- |
| 自动更新（`auto`） | 同一主版本自动安装，验证成功后只发一条完成通知。跨主版本仅提醒，等待手动升级 |
| 仅提醒（`notify`） | 显示当前版本、目标版本和手动升级方式，不下载安装包 |
| 关闭自动检查（`off`） | 不主动联网、安装或发送更新提醒，仍可手动检查 |

源码、`npm link`、项目局部安装和 `npx` 跳过自动安装选项，说明应使用原安装方式维护。手动查版本仍可用。更新检查会访问 npm，完全离线用户可关闭自动检查。

#### 用户在哪里看到提醒

| 事件 | 系统原生通知示例 | CLI 补充信息 |
| --- | --- | --- |
| 仅提醒或跨主版本 | **mdbrain 有新版本** · {当前版本} → {目标版本}，运行 `mdbrain update` 升级 | 显示版本变化及手动更新命令 |
| 自动安装并验证通过 | **mdbrain 已更新至 {目标版本}** · 下次运行生效，已启动的 MCP 客户端需重启 | `status` 显示当前版本、更新模式、最近检查时间及结果 |
| 安装或验证失败 | **mdbrain 更新未完成** · 运行 `mdbrain status` 查看处理建议 | 说明失败阶段、已验证的可用版本和恢复措施 |

* 主渠道为 macOS 通知中心和 Linux 桌面通知。无桌面会话、缺少通知组件、权限被拒或发送失败时，在下一次交互式终端补提示。系统可能静默处理通知，`status` 始终可查本地记录。
* 同一目标版本的同类事件只主动提醒一次，系统已接收后不在终端重复弹出。失败后成功可另发完成通知。无更新、临时断网和检查超时不弹窗。过期提醒在升级、关闭检查或目标版本变化后清除。
* 沿用普通交互式命令及定时摘要的执行时机，每 24 小时最多自动检查一次。没有符合条件的运行就不检查，不新增常驻服务。更新失败不影响摘要、索引或原命令的退出状态。

#### 操作与验收

* `mdbrain update --check` 立即查版本，`mdbrain update` 手动升级，`mdbrain update --mode auto|notify|off` 修改偏好。手动操作直接返回结果，不重复发送桌面通知。
* `mdbrain update --history` 查看本机更新记录，`mdbrain update --rollback` 尝试回退至上一个验证通过的版本。回退后暂停对该目标版本的自动重装。
* 验收覆盖首次回车、重复初始化、非交互跳过、三种模式、跨主版本、桌面通知与终端补发、并发去重、断网、安装失败及回退。对 MCP、CI、`--json`、`--no-llm` 和 `--dry-run` 验证无额外输出及隐式更新行为。

---

## 5. 非功能性需求与约束

| 维度 | 要求 |
| :--- | :--- |
| **Token 成本** | `CORE.md` < 200 行；MCP 工具定义总计 < 2,000 tokens；单篇笔记建议 500～1,500 字；日志脱水压缩率 ≥ 80%；摘要/整理默认适配轻量低价模型（BYOK / Ollama）。 |
| **隐私与安全** | 100% 本地存储；发送给摘要模型前必须经过本地脱敏过滤器；支持完全离线模式（搭配本地 Ollama）。 |
| **可靠性与无锁死** | SQLite 索引损坏时可随时执行 `mdbrain reindex` 从 Markdown 100% 重建；卸载工具后所有 `.md` 文件完全独立可用。 |
| **跨平台与安装体验** | Node.js ≥ 20，支持 `npm install -g mdbrain` 或 `npx mdbrain`，开箱零重依赖。 |

---

## 6. 里程碑规划（分三期落地）

### Phase 1（v0.1 MVP）：底座 + MCP + 规则同步
* [x] 项目工程骨架（TypeScript + CLI + 测试）
* [x] `mdbrain init`：初始化目录、`CORE.md` 模板、Git 初始化
* [x] 本地 SQLite FTS5 索引引擎（含增量更新与全量重建）
* [x] `mdbrain mcp`：实现 `search_memory` / `read_memory` / `write_memory` / `list_recent`
* [x] `mdbrain sync`：支持 Claude Code / Codex / Antigravity / OpenCode 全局规则与 MCP 配置接入

### Phase 2（v0.2）：每日自动摘要闭环 + 本地可观测日志
* [x] 实现 4 个日志 Adapter（Claude Code、Codex、Antigravity、OpenCode）+ Git Log 采集器
* [x] 实现本地脱水器 + 敏感信息脱敏器
* [x] 统一 LLM Provider 封装（OpenAI / Anthropic / Gemini / Ollama 兼容接口）
* [x] `mdbrain digest`（支持全量与当日增量更新）+ `mdbrain schedule` 定时任务
* [x] 本地结构化日志、Token 账单与 MCP 审计（`events-YYYY-MM.jsonl` + `mdbrain logs`）

### v0.2.2：免 API Key 摘要与版本维护
* [x] 初始化配置保护、Linux 摘要任务独立安装、模型失败后按日期重试
* [x] Codex CLI、Antigravity CLI 与当前 Agent 的两步 MCP 摘要
* [x] 自动更新与版本提醒（F9），含初始化偏好、系统通知、CLI 补充提醒与回退

### Phase 3（v0.3）：自我进化闭环（记忆整理 + 技能提炼）
* [ ] `mdbrain consolidate`：周度记忆晋升、冲突消解与月度归档
* [ ] 候选 `SKILL.md` 自动草拟至 `skills-inbox/`
* [ ] `mdbrain skill review/approve/reject` 人工审核流程与已接入客户端的技能同步
* [ ] 完善文档、发布 npm 包与开源仓库
