// Keeps --app-h equal to the visible height (so the composer stays above the on-screen keyboard)
// and marks <html data-kb="open"> while the keyboard is up, so the tab bar can step aside.
export function trackViewport() {
  const root = document.documentElement;
  const vv = window.visualViewport;
  let tallest = vv ? vv.height : window.innerHeight;
  const apply = () => {
    const h = vv ? vv.height : window.innerHeight;
    if (h > tallest || Math.abs(window.innerWidth - lastW) > 80) tallest = h;
    lastW = window.innerWidth;
    root.style.setProperty('--app-h', `${Math.round(h)}px`);
    const editing = document.activeElement instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    root.dataset.kb = editing && h < tallest - 140 ? 'open' : 'closed';
    if (vv && vv.offsetTop > 0 && editing) window.scrollTo(0, 0);
  };
  let lastW = window.innerWidth;
  apply();
  vv?.addEventListener('resize', apply);
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', () => {
    tallest = 0;
    setTimeout(apply, 250);
  });
  document.addEventListener('focusin', () => setTimeout(apply, 50));
  document.addEventListener('focusout', () => setTimeout(apply, 120));
}
