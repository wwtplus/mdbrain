const TERMINAL_HTML = {
  status: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain status</span>
<span class="t-dim">mdbrain status —</span> <span class="t-cyan">~/mdbrain</span>
  Vault:    CORE.md <span class="t-dim">(37 lines)</span> | FTS5 index: <span class="t-green">ready</span>
  Docs:     total=18 <span class="t-dim">(daily=12, projects=3, notes=3, skills=2, inbox=0)</span>

Agents:
  - Claude Code      <span class="t-green">[READY]</span> <span class="t-dim">(rule=ok, mcp=ok)</span>
  - Codex            <span class="t-green">[READY]</span> <span class="t-dim">(rule=ok, mcp=ok)</span>
  - Antigravity      <span class="t-green">[READY]</span> <span class="t-dim">(rule=ok, mcp=ok)</span>
  - OpenCode         <span class="t-green">[READY]</span> <span class="t-dim">(rule=ok, mcp=ok)</span>
  - DeepSeek Harness <span class="t-green">[READY]</span> <span class="t-dim">(rule=ok, mcp=ok)</span>

LLM &amp; Schedule:
  LLM:      <span class="t-blue">openai/gpt-5-mini</span> <span class="t-dim">(or local ollama/qwen3:8b)</span>
  Schedule: <span class="t-green">digest=installed</span> <span class="t-dim">(every 3h, lookback=2d, idle=15m)</span><span class="t-cursor"></span>`,

  digest: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain digest --date 2026-12-18</span>
Digest for <span class="t-cyan">2026-12-18</span> — <span class="t-green">5 session(s)</span> from <span class="t-dim">[claude-code, codex, antigravity, opencode, dsh, git]</span>
  Dehydration: 59852 -&gt; 10050 chars (<span class="t-green">83% reduced</span>), redactions: <span class="t-amber">2</span>
  Mode:        LLM (<span class="t-blue">openai/gpt-5-mini</span>)
  Tokens:      in=<span class="t-amber">4764</span>, out=<span class="t-amber">980</span>, total=<span class="t-amber">5744</span> <span class="t-dim">| 3.1s</span>
  Written:     <span class="t-cyan">daily/2026-12-18.md</span> <span class="t-green">✓</span>
  Memory Map:  <span class="t-dim">CORE.md Hot Memory Map refreshed (4 topics, 5 daily)</span><span class="t-cursor"></span>`,

  sync: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain sync --dry-run</span>
<span class="t-amber">[DRY RUN]</span> Sync plan for vault: <span class="t-cyan">~/mdbrain</span>
Approved skills (2): <span class="t-green">deploy-check, db-debug</span>

<span class="t-blue">[Claude Code]</span> detected
  Rule:  <span class="t-green">would_link</span> -&gt; <span class="t-cyan">~/.claude/CLAUDE.md</span>
  MCP:   <span class="t-amber">would_update</span> -&gt; ~/.claude.json <span class="t-dim">(backup: *.bak.20261219-164836)</span>

<span class="t-blue">[Codex]</span> detected
  Rule:  <span class="t-amber">would_backup_and_link</span> -&gt; <span class="t-cyan">~/.codex/AGENTS.md</span>
  MCP:   <span class="t-amber">would_update</span> -&gt; ~/.codex/config.toml

<span class="t-blue">[DeepSeek Harness]</span> detected
  Rule:  <span class="t-green">would_link</span> -&gt; <span class="t-cyan">~/.dsh/AGENTS.md</span>
  MCP:   <span class="t-amber">would_update</span> -&gt; ~/.dsh/profiles/web/cordis.patch.yml<span class="t-cursor"></span>`,

  logs: `<span class="t-prompt">$</span> <span class="t-cmd">mdbrain logs --stats --month 2026-12</span>
mdbrain log stats <span class="t-dim">(month: 2026-12)</span>:
  Events:  <span class="t-green">42</span> <span class="t-dim">(errors: 0, warnings: 0)</span>
  By type: digest=12, mcp=26, sync=2, reindex=2

LLM Token Usage:
  Total: <span class="t-amber">12 call(s)</span> | in=48210 | out=11420 | total=<span class="t-amber">59630</span>
    - <span class="t-blue">openai/gpt-5-mini</span>: 12 call(s), total=<span class="t-amber">59630</span>

Dehydration &amp; Privacy:
  Runs: 12 | 612400 -&gt; 118200 chars (<span class="t-green">81% reduced</span>) | secrets redacted: <span class="t-amber">7</span>

MCP Audit:
  Calls: <span class="t-cyan">26</span> <span class="t-dim">(search_memory=11, read_memory=9, list_recent=4, write_memory=2)</span><span class="t-cursor"></span>`,
};

const outputEl = document.getElementById('terminalOutput');
const tabs = document.querySelectorAll('.term-tab');

function selectTab(name) {
  tabs.forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === name);
  });
  if (outputEl && TERMINAL_HTML[name]) {
    outputEl.innerHTML = TERMINAL_HTML[name];
  }
}

tabs.forEach((tab) => {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
});

selectTab('status');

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

// Copy command buttons
let currentLang = 'zh';
document.querySelectorAll('.copy-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const text = btn.dataset.copy;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = currentLang === 'zh' ? '已复制 ✓' : 'Copied ✓';
      setTimeout(() => {
        btn.textContent = prev;
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  });
});

// Bilingual ZH / EN toggle
const langToggle = document.getElementById('langToggle');

function applyLanguage(lang) {
  currentLang = lang;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.querySelectorAll('[data-zh][data-en]').forEach((el) => {
    el.textContent = el.dataset[lang];
  });
  if (langToggle) {
    langToggle.textContent = lang === 'zh' ? 'EN' : '中文';
  }
}

if (langToggle) {
  langToggle.addEventListener('click', () => {
    applyLanguage(currentLang === 'zh' ? 'en' : 'zh');
  });
}
