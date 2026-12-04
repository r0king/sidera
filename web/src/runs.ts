// Check-ins that are waiting for the person. Polled every 30 seconds and when the window is focused again.
import { useSyncExternalStore } from 'react';
import type { CheckinRun } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { notify } from './store.ts';

let due: CheckinRun[] = [];
let loaded = false;
const listeners = new Set<() => void>();

function set(next: CheckinRun[]) {
  due = next;
  loaded = true;
  listeners.forEach((l) => l());
}

export function useDueRuns(): CheckinRun[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => due,
  );
}
export function runsLoaded(): boolean {
  return loaded;
}

export async function refreshRuns(): Promise<void> {
  try {
    set(await api.runs('due'));
  } catch {
    /* the "Can't reach Sidera" banner reports a lost connection; an old server without this route just has no runs */
  }
}

/** Starts polling; returns the stop function. */
export function watchRuns(): () => void {
  void refreshRuns();
  const t = setInterval(() => void refreshRuns(), 30000);
  const onFocus = () => void refreshRuns();
  const onVisible = () => {
    if (document.visibilityState === 'visible') void refreshRuns();
  };
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearInterval(t);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

export async function skipRun(id: string): Promise<boolean> {
  try {
    await api.skipRun(id);
    set(due.filter((r) => r.id !== id));
    return true;
  } catch (e) {
    notify('error', `Could not skip that check-in. ${errorMessage(e)}`);
    return false;
  }
}

/** Removes a run from the waiting list once it was started. */
export function runStarted(id: string) {
  set(due.filter((r) => r.id !== id));
}

// The schedule changed (saved in More, or a check-in was run), so open lists re-read it.
let scheduleVersion = 0;
const schedListeners = new Set<() => void>();
export function bumpSchedule() {
  scheduleVersion++;
  schedListeners.forEach((l) => l());
}
export function useScheduleVersion(): number {
  return useSyncExternalStore(
    (l) => {
      schedListeners.add(l);
      return () => schedListeners.delete(l);
    },
    () => scheduleVersion,
  );
}
