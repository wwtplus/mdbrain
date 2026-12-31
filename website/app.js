const installToggles = document.querySelectorAll('#install [aria-controls]');
function showInstallPanel(toggle) {
  for (const button of installToggles) {
    const expanded = button === toggle;
    button.setAttribute('aria-expanded', String(expanded));
    document.getElementById(button.getAttribute('aria-controls')).hidden = !expanded;
  }
}
for (const button of installToggles) {
  button.addEventListener('click', () => {
    showInstallPanel(button.getAttribute('aria-expanded') === 'true' ? null : button);
  });
}
document.getElementById('install').addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  document.querySelector('#install [aria-expanded="true"]')?.focus();
  showInstallPanel(null);
});

function updateInstallPrompt() {
  document.getElementById('copy-install').dataset.copy = document.getElementById('install-prompt').textContent;
}
updateInstallPrompt();
document.addEventListener('languagechange', updateInstallPrompt);

const TERMINAL_HTML = {
  status: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain status</span>
<span class="t-dim">mdbrain 0.2.4  ·  ~/mdbrain</span>
<span class="t-green">● 整理正常</span>  ·  待整理 0  ·  活跃 1
  最近扫描  12-19 22:30  已完成
  最近成功  12-19 22:30  2026-12-19  ·  6 条
  整理模型  codex  ·  <span class="t-green">最近调用成功</span>  ·  整理 12-19 22:30
  定时整理  每天 22:30  ·  回看 2 天  ·  空闲 15 分钟

<span class="t-cyan">近 7 天</span>  ·  18 个会话  ·  整理 5 次成功 / 0 次失败 / 2 次跳过
  Claude Code       已配置  已连接  4 会话  12 调用  12-19 16:32
  Codex             已配置  已连接  9 会话  28 调用  12-19 22:26
  WorkBuddy         已配置  未确认  5 会话   2 调用  12-19 19:10
  MCP  42 次调用  ·  来源未知 0  ·  搜索命中 91%

知识库  19 篇  ·  82.4 KB  ·  CORE 37 行  ·  FTS5 正常
局域网  e2b99f06a341  ·  最近已连接  ·  上次同步 12-19 22:31  ·  本机变更 0  ·  冲突 0
Token   今日 未上报  ·  本月 未上报  ·  累计 未上报<span class="t-cursor"></span>`,
  statusEn: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain status</span>
<span class="t-dim">mdbrain 0.2.4  ·  ~/mdbrain</span>
<span class="t-green">● Digests healthy</span>  ·  0 pending  ·  1 active
  Last scan     12-19 22:30  Complete
  Last success  12-19 22:30  2026-12-19  ·  6 records
  Model         codex  ·  <span class="t-green">Last call succeeded</span>  ·  12-19 22:30
  Schedule      Daily 22:30  ·  2 days  ·  15 min idle

<span class="t-cyan">Last 7 days</span>  ·  18 sessions  ·  5 completed / 0 failed / 2 skipped
  Claude Code       Configured  Connected    4 sessions  12 calls
  Codex             Configured  Connected    9 sessions  28 calls
  WorkBuddy         Configured  Unconfirmed  5 sessions   2 calls
  MCP  42 calls  ·  0 unknown clients  ·  91% search hit rate

Vault   19 docs  ·  82.4 KB  ·  CORE 37 lines  ·  FTS5 ready
LAN     e2b99f06a341  ·  Last sync 12-19 22:31  ·  0 local changes  ·  0 conflicts
Tokens  No usage reported<span class="t-cursor"></span>`,

  digest: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain digest</span>
Digest for <span class="t-cyan">2026-12-19</span> — <span class="t-green">6 session(s)</span> from <span class="t-dim">[claude-code, codex, antigravity, opencode, deepseek-harness, workbuddy, git]</span>
  Dehydration: 59852 -&gt; 10050 chars (<span class="t-green">83% reduced</span>), redactions: <span class="t-amber">2</span>
  Mode:        LLM (<span class="t-blue">codex/default</span>)
  Written:     <span class="t-cyan">daily/2026-12-19.md</span><span class="t-cursor"></span>`,

  sync: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain sync</span>
Synced vault: <span class="t-cyan">~/mdbrain</span>
Approved skills (0): <span class="t-dim">(none)</span>

<span class="t-blue">[Claude Code]</span> detected
  Rule:  <span class="t-green">linked</span> -&gt; <span class="t-cyan">~/.claude/CLAUDE.md</span>
  MCP:   <span class="t-green">created</span> -&gt; ~/.claude.json

<span class="t-blue">[Codex]</span> detected
  Rule:  <span class="t-green">linked</span> -&gt; <span class="t-cyan">~/.codex/AGENTS.md</span>
  MCP:   <span class="t-amber">updated</span> -&gt; ~/.codex/config.toml
<span class="t-dim">…</span>
<span class="t-blue">[DeepSeek Harness]</span> detected
  Rule:  <span class="t-green">linked</span> -&gt; <span class="t-cyan">~/.dsh/AGENTS.md</span>
  MCP:   <span class="t-green">created</span> -&gt; ~/.dsh/profiles/web/cordis.patch.yml

<span class="t-blue">[WorkBuddy]</span> detected
  Rule:  <span class="t-green">linked</span> -&gt; <span class="t-cyan">~/.workbuddy/rules/mdbrain.md</span>
  MCP:   <span class="t-green">created</span> -&gt; ~/.workbuddy/mcp.json<span class="t-cursor"></span>`,

  logs: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain logs --stats --month 2026-12</span>
mdbrain log stats <span class="t-dim">(month: 2026-12)</span>:
  Events:  <span class="t-green">42</span> <span class="t-dim">(errors: 0, warnings: 0)</span>
  By type: digest=12, mcp=26, sync=2, reindex=2

LLM Token Usage:
  Total: <span class="t-amber">12 call(s)</span> | in=48210 | out=11420 | reasoning=0 | total=<span class="t-amber">59630</span>
    - <span class="t-blue">openai/gpt-5-mini</span>: 12 call(s), total=<span class="t-amber">59630</span> (in=48210, out=11420, reasoning=0)

Dehydration &amp; Privacy:
  Runs: 12 | 612400 -&gt; 118200 chars (<span class="t-green">81% reduced</span>) | secrets redacted: <span class="t-amber">7</span>

MCP Audit:
  Calls: <span class="t-cyan">26</span> <span class="t-dim">(search_memory=11, read_memory=9, list_recent=4, write_memory=2) | zero-hit searches: 1/11</span><span class="t-cursor"></span>`,
};

const outputEl = document.getElementById('terminalOutput');
const tabs = document.querySelectorAll('.term-tab');

function selectTab(name) {
  tabs.forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === name);
  });
  if (outputEl && TERMINAL_HTML[name]) {
    outputEl.innerHTML = TERMINAL_HTML[name === 'status' && document.documentElement.lang === 'en' ? 'statusEn' : name];
  }
}

tabs.forEach((tab) => {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
});

selectTab('status');
document.addEventListener('languagechange', () => {
  if (document.querySelector('.term-tab.active')?.dataset.tab === 'status') selectTab('status');
});

// Spotlight mouse tracking on cards
document.querySelectorAll('.spotlight').forEach((card) => {
  card.addEventListener('mousemove', (e) => {
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    card.style.setProperty('--my', `${e.clientY - rect.top}px`);
  });
});

// Scroll reveal animation
const observer = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        observer.unobserve(entry.target);
      }
    });
  },
  { threshold: 0.08, rootMargin: '0px 0px -30px 0px' },
);

document.querySelectorAll('.reveal').forEach((el) => observer.observe(el));

// Keep bilingual content in the HTML so switching languages preserves the selected example.
const questions = document.querySelectorAll('.memory-questions button');
questions.forEach(question => {
  question.addEventListener('click', () => {
    for (const item of questions) {
      const selected = item === question;
      item.setAttribute('aria-pressed', String(selected));
      document.getElementById(item.getAttribute('aria-controls')).hidden = !selected;
    }
  });
});
