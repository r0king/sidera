// Which tab Simple mode shows, and how the address (?tab=, ?view=, ?run=) and notification taps move it.
import { useSyncExternalStore } from 'react';
import { talkChat } from '../chat.ts';
import { runStarted } from '../runs.ts';

export type Tab = 'talk' | 'inbox' | 'graph' | 'more';
export type MoreView = 'schedule' | 'digest' | 'timeline' | 'history';
export const TABS: Tab[] = ['talk', 'inbox', 'graph', 'more'];
const MORE_VIEWS: MoreView[] = ['schedule', 'digest', 'timeline', 'history'];

interface Nav {
  tab: Tab;
  more: MoreView | null;
}

function parse(search: string): { tab: Tab | null; more: MoreView | null; run: string | null } {
  const p = new URLSearchParams(search);
  const t = p.get('tab');
  const v = p.get('view');
  return {
    tab: TABS.includes(t as Tab) ? (t as Tab) : null,
    more: MORE_VIEWS.includes(v as MoreView) ? (v as MoreView) : null,
    run: p.get('run'),
  };
}

const first = parse(typeof location === 'undefined' ? '' : location.search);
let nav: Nav = { tab: first.tab ?? (first.more ? 'more' : 'talk'), more: first.more };
const listeners = new Set<() => void>();

function set(next: Nav) {
  nav = next;
  try {
    const u = new URL(location.href);
    u.searchParams.set('tab', next.tab);
    if (next.tab === 'more' && next.more) u.searchParams.set('view', next.more);
    else u.searchParams.delete('view');
    u.searchParams.delete('run');
    history.replaceState(null, '', u);
  } catch {
    /* the address is a convenience */
  }
  listeners.forEach((l) => l());
}

export function useNav(): Nav {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => nav,
  );
}
export function getNav(): Nav {
  return nav;
}

export function goTab(tab: Tab, more: MoreView | null = null) {
  set({ tab, more: tab === 'more' ? more : null });
}
export function goMore(view: MoreView | null) {
  set({ tab: 'more', more: view });
}

/** Opens a due check-in as an AI-opened talk. */
export function startRun(runId: string) {
  goTab('talk');
  runStarted(runId);
  void talkChat.openingTalk(runId).then((r) => {
    if (r === 'digest') goMore('digest');
  });
}

/** Handles an address like "/?run=r_x", "/?tab=inbox" or "/?tab=more&view=digest", from a link or a tapped notification. */
export function applyUrl(href: string) {
  let search = '';
  try {
    search = new URL(href, location.href).search;
  } catch {
    return;
  }
  const p = parse(search);
  if (p.run) startRun(p.run);
  else if (p.tab || p.more) goTab(p.tab ?? 'more', p.more);
}

/**
 * Text another app shared to Sidera (the phone's Share menu), which arrives as ?share=1&title=&text=&url=.
 * Read-only: the sheet it opens calls clearShared() when it closes.
 */
export function sharedAtLoad(search = typeof location === 'undefined' ? '' : location.search): string | null {
  const p = new URLSearchParams(search);
  if (p.get('share') !== '1') return null;
  const parts: string[] = [];
  for (const k of ['title', 'text', 'url']) {
    const v = (p.get(k) ?? '').trim();
    // Many apps put the link in "text" as well as "url"; do not repeat it.
    if (v && !parts.some((x) => x.includes(v))) parts.push(v);
  }
  return parts.length ? parts.join('\n').slice(0, 20000) : null;
}

/** True when the page was opened as "/?add=1": the Add shortcut on the phone's home screen, which opens the add sheet empty. */
export function addAtLoad(search = typeof location === 'undefined' ? '' : location.search): boolean {
  return new URLSearchParams(search).get('add') === '1';
}

/** Takes ?share=… and ?add=1 out of the address once the add sheet closes, so a reload does not open it again. */
export function clearShared() {
  try {
    const u = new URL(location.href);
    for (const k of ['share', 'title', 'text', 'url', 'add']) u.searchParams.delete(k);
    history.replaceState(null, '', u);
  } catch {
    /* the address bar is cosmetic */
  }
}

/** The first load: an address with ?run= starts that talk. */
export function applyInitialUrl() {
  const p = parse(location.search);
  if (p.run) startRun(p.run);
}

const addListeners = new Set<() => void>();

/** Asks Simple mode to open the Add sheet (the command palette's "Add something"). */
export function requestAdd() {
  addListeners.forEach((l) => l());
}
export function onAddRequest(l: () => void): () => void {
  addListeners.add(l);
  return () => addListeners.delete(l);
}
