// Synchronous FOUC prevention: applies stored theme override before first paint.
// External file (not inline) to comply with Chrome Extension MV3 CSP.
try {
  const stored = localStorage.getItem('juniormail-color-scheme');
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta && (stored === 'light' || stored === 'dark')) {
    meta.content = stored;
  }
} catch {
  // Ignore storage errors; default "light dark" follows system preference.
}
