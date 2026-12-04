import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { AuthGate } from './AuthGate.tsx';
import { captureInstallPrompt } from './pwa.ts';
import { applyUrl } from './simple/nav.ts';
import { watchForUpdates } from './updates.ts';
import { trackViewport } from './viewport.ts';
import './styles.css';

trackViewport();
captureInstallPrompt();
watchForUpdates();

// The service worker needs the https address (or localhost). Over plain http the page simply works without it.
if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      /* the page works without it */
    });
  });
  // A tapped notification asks an open window to go where the notification points.
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { type?: string; url?: string } | null;
    if (d?.type === 'navigate' && typeof d.url === 'string') applyUrl(d.url);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>
      <App />
    </AuthGate>
  </StrictMode>,
);
