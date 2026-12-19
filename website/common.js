// Shared by the landing page and CLI reference, including dynamically rendered examples.
const langToggle = document.getElementById('langToggle');
let currentLang = 'zh';
try {
  if (sessionStorage.getItem('mdbrain.lang') === 'en') currentLang = 'en';
} catch { /* Storage can be disabled. */ }

function applyLanguage(lang) {
  currentLang = lang;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.querySelectorAll('[data-zh][data-en]').forEach(el => {
    el.textContent = el.dataset[lang];
  });
  langToggle.textContent = lang === 'zh' ? 'EN' : '中文';
  langToggle.setAttribute('aria-label', lang === 'zh' ? 'Switch to English' : '切换到中文');
}

if (currentLang === 'en') applyLanguage(currentLang);
langToggle.addEventListener('click', () => {
  applyLanguage(currentLang === 'zh' ? 'en' : 'zh');
  try { sessionStorage.setItem('mdbrain.lang', currentLang); } catch { /* Optional. */ }
  document.dispatchEvent(new Event('languagechange'));
});

document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-copy]');
  if (!button) return;
  const text = button.dataset.copy;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = currentLang === 'zh' ? '已复制 ✓' : 'Copied ✓';
  } catch {
    // Keep the command selectable when clipboard access is blocked.
    window.prompt(currentLang === 'zh' ? '请手动复制命令' : 'Copy the command manually', text);
    return;
  }
  setTimeout(() => {
    button.textContent = button.dataset[currentLang];
  }, 1500);
});
