// Keeps an open Sidera on the newest build. Reopening the app always loads the newest page (the
// service worker fetches it from the network first), but an installed app left open in the
// background keeps running the code it started with. So whenever the app comes back to the
// foreground, and every 30 minutes while it is open, it asks the server which build is current.
// If it changed, the app reloads itself, unless something has been typed and not sent: then it
// offers a Reload button instead, so nothing is lost.
import { hasOutboxItems } from './outbox.ts';
import { notify } from './store.ts';

const EVERY = 30 * 60_000;
const ENTRY = /<script[^>]+src="(\/assets\/index-[^"]+\.js)"/;

/** The main script of the build this page is running. */
function runningBuild(): string | null {
  const s = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return s ? new URL(s.src, location.href).pathname : null;
}

/** True when a text box holds something the person typed and has not sent, or the outbox is waiting to send. */
function unsentText(): boolean {
  if (hasOutboxItems()) return true;
  return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type="text"], input:not([type])')]
    .some((el) => el.value.trim().length > 0);
}

let offered = false;
let checking = false;

async function check(): Promise<void> {
  if (checking || offered) return;
  const current = runningBuild();
  if (!current) return; // the development server, which updates itself
  checking = true;
  try {
    const res = await fetch('/', { cache: 'no-store', headers: { accept: 'text/html' } });
    if (!res.ok) return;
    const latest = ENTRY.exec(await res.text())?.[1];
    if (!latest || latest === current) return;
    // Also pick up a changed service worker.
    void navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => undefined);
    if (!unsentText()) {
      location.reload();
      return;
    }
    offered = true;
    notify('info', 'A new version of Sidera is ready.', { label: 'Reload', run: () => location.reload() });
  } catch {
    /* offline or the server is restarting: try again later */
  } finally {
    checking = false;
  }
}

export function watchForUpdates(): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
  window.addEventListener('focus', () => void check());
  setInterval(() => {
    if (document.visibilityState === 'visible') void check();
  }, EVERY);
}
