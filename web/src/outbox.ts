// Reactive outbox for text added while the server is unreachable, plus automatic send when it comes back.
import { useSyncExternalStore } from 'react';
import { goView, proposalChanged } from './actions.ts';
import { ApiFailure, api, errorMessage, isCode, markOffline, onReachability } from './api.ts';
import { makeQueuedAdd, outboxSentText, readOutbox, writeOutbox, type NewQueuedAdd, type QueuedAdd } from './outboxStore.ts';
import { goTab } from './simple/nav.ts';
import { getState, notify } from './store.ts';

export interface OutboxSnapshot {
  items: QueuedAdd[];
  sendingId: string | null;
  flushing: boolean;
}

let snapshot: OutboxSnapshot = {
  items: readOutbox(),
  sendingId: null,
  flushing: false,
};
const listeners = new Set<() => void>();

function setSnapshot(patch: Partial<OutboxSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((l) => l());
}

export function useOutbox(): OutboxSnapshot {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

export function hasOutboxItems(): boolean {
  return snapshot.items.length > 0 || snapshot.flushing;
}

function hasPendingAuto(): boolean {
  return snapshot.items.some((i) => !i.error);
}

/** Saves an addition locally on this device so it can be sent once the server answers. */
export function enqueueAdd(entry: NewQueuedAdd): QueuedAdd {
  const item = makeQueuedAdd(entry);
  const next = [...readOutbox(), item];
  writeOutbox(next);
  setSnapshot({ items: next });
  return item;
}

export function removeQueuedAdd(id: string): void {
  const next = snapshot.items.filter((i) => i.id !== id);
  writeOutbox(next);
  setSnapshot({ items: next });
}

function dropItem(id: string) {
  const next = readOutbox().filter((i) => i.id !== id);
  try {
    writeOutbox(next);
  } catch {
    /* already sent to the server; keep memory in sync */
  }
  setSnapshot({ items: next });
}

function markItemError(id: string, message: string) {
  const next = snapshot.items.map((i) => (i.id === id ? { ...i, error: message } : i));
  try {
    writeOutbox(next);
  } catch {
    /* keep in-memory error visible */
  }
  setSnapshot({ items: next });
}

function isAuthError(e: unknown): boolean {
  return isCode(e, 'unauthorized') || (e instanceof ApiFailure && e.status === 401);
}

let activeFlush: Promise<{ sent: number; failed: number; offline: boolean }> | null = null;

/**
 * Sends queued additions in order. Stops if the server is still unreachable or asks to sign in.
 * With `manual: true`, also retries items that previously got a server error.
 */
export function flushOutbox(opts: { manual?: boolean; id?: string } = {}): Promise<{ sent: number; failed: number; offline: boolean }> {
  if (activeFlush) return activeFlush;
  const manual = opts.manual === true;
  const run = (async () => {
    const startItems = readOutbox();
    setSnapshot({ items: startItems });
    const todo = startItems.filter((i) => (opts.id ? i.id === opts.id : manual || !i.error));
    if (todo.length === 0) return { sent: 0, failed: 0, offline: false };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      markOffline();
      if (manual) notify('info', "Still can't reach Sidera. Kept on this device.");
      return { sent: 0, failed: 0, offline: true };
    }

    setSnapshot({ flushing: true });
    let sent = 0;
    let failed = 0;
    let hitOffline = false;

    try {
      for (const item of todo) {
        if (item.error) {
          const cleared = snapshot.items.map((i) => (i.id === item.id ? { ...i, error: null } : i));
          try {
            writeOutbox(cleared);
          } catch {
            /* ignore */
          }
          setSnapshot({ items: cleared });
        }
        setSnapshot({ sendingId: item.id });
        try {
          if (item.route === 'capture') await api.capture(item.text);
          else await api.ingest({ text: item.text, title: item.title, filename: item.filename ?? null });
          dropItem(item.id);
          sent++;
        } catch (e) {
          if (isCode(e, 'network')) {
            hitOffline = true;
            break;
          }
          if (isAuthError(e)) break;
          const msg = isCode(e, 'no_provider') ? 'No AI provider is chosen for this yet.' : errorMessage(e);
          markItemError(item.id, msg);
          failed++;
        }
      }
    } finally {
      setSnapshot({ sendingId: null, flushing: false });
    }

    if (sent > 0) {
      void proposalChanged();
      notify('ok', outboxSentText(sent), {
        label: 'Open Inbox',
        run: () => (getState().uiMode === 'simple' ? goTab('inbox') : goView('review')),
      });
    }
    if (hitOffline && manual) notify('info', "Still can't reach Sidera. Kept on this device.");
    else if (failed > 0 && manual) notify('error', 'Could not send some saved text. Check the Inbox for details.');

    return { sent, failed, offline: hitOffline };
  })().finally(() => {
    activeFlush = null;
  });
  activeFlush = run;
  return run;
}

const FLUSH_INTERVAL = 15_000;

/** Watches for the server coming back (network, focus, reachability, periodic check) and sends queued text. */
export function watchOutbox(): () => void {
  if (hasPendingAuto()) void flushOutbox();
  const onOnline = () => {
    if (hasPendingAuto()) void flushOutbox();
  };
  const onFocus = () => {
    if (hasPendingAuto()) void flushOutbox();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible' && hasPendingAuto()) void flushOutbox();
  };
  const stopReach = onReachability((ok) => {
    if (ok && hasPendingAuto()) void flushOutbox();
  });
  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible' && hasPendingAuto()) void flushOutbox();
  }, FLUSH_INTERVAL);
  return () => {
    stopReach();
    window.removeEventListener('online', onOnline);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisible);
    clearInterval(timer);
  };
}
