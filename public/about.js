// Lumen's about page: the theme chosen in the app applies here too, and the page has its own switch.
// This is a file of its own, not a script written into the page, because the production build's Content Security
// Policy only runs scripts that come from Lumen's own files.
try { const t = localStorage.getItem('lumen-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* storage blocked */ }
addEventListener('DOMContentLoaded', () => {
  document.getElementById('theme').onclick = () => {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('lumen-theme', root.dataset.theme); } catch { /* storage blocked */ }
  };
});
