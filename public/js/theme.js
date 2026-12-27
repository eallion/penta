(function () {
  const STORAGE_KEY = 'penta_theme';
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

  function storedTheme() {
    try {
      const value = localStorage.getItem(STORAGE_KEY);
      return value === 'light' || value === 'dark' ? value : '';
    } catch {
      return '';
    }
  }

  function systemTheme() {
    return media && media.matches ? 'light' : 'dark';
  }

  function currentTheme() {
    return storedTheme() || systemTheme();
  }

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#f6f7f9' : '#0a0a0a');
    window.dispatchEvent(new CustomEvent('penta:themechange', { detail: { theme: next } }));
  }

  function setTheme(theme, persist = true) {
    const next = theme === 'light' ? 'light' : 'dark';
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // storage may be unavailable in private browsing
      }
    }
    applyTheme(next);
  }

  function toggleTheme() {
    setTheme(currentTheme() === 'light' ? 'dark' : 'light');
  }

  applyTheme(currentTheme());

  function init() {
    applyTheme(currentTheme());
    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-theme-toggle]');
      if (!button) return;
      event.preventDefault();
      toggleTheme();
    });
    if (media) {
      const onChange = () => {
        if (!storedTheme()) applyTheme(systemTheme());
      };
      if (media.addEventListener) media.addEventListener('change', onChange);
      else if (media.addListener) media.addListener(onChange);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.PentaTheme = {
    get: currentTheme,
    set: setTheme,
    toggle: toggleTheme,
  };
})();
