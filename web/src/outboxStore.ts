// Persistent offline queue for Add (quick capture and text ingest). Pure storage helpers so Node tests can run them.

export const OUTBOX_KEY = 'sidera.outbox.v1';

export interface QueuedAdd {
  id: string;
  route: 'capture' | 'ingest';
  text: string;
  title?: string;
  filename?: string | null;
  createdAt: string;
  error: string | null;
}

export interface NewQueuedAdd {
  route: 'capture' | 'ingest';
  text: string;
  title?: string;
  filename?: string | null;
}

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStore(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isQueuedAdd(v: unknown): v is QueuedAdd {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    o.id.length > 0 &&
    (o.route === 'capture' || o.route === 'ingest') &&
    typeof o.text === 'string' &&
    o.text.trim().length > 0 &&
    typeof o.createdAt === 'string'
  );
}

/** Reads saved unsent additions from device storage. Returns [] if empty or unreadable. */
export function readOutbox(store: StorageLike | null = defaultStore()): QueuedAdd[] {
  if (!store) return [];
  try {
    const raw = store.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isQueuedAdd).map((x) => ({
      id: x.id,
      route: x.route,
      text: x.text,
      ...(typeof x.title === 'string' && x.title ? { title: x.title } : {}),
      ...(x.filename !== undefined ? { filename: x.filename } : {}),
      createdAt: x.createdAt,
      error: typeof x.error === 'string' && x.error ? x.error : null,
    }));
  } catch {
    return [];
  }
}

/** Saves the queue on the device, or clears the key when empty. Throws a plain message if storage is full or blocked. */
export function writeOutbox(items: QueuedAdd[], store: StorageLike | null = defaultStore()): void {
  if (!store) throw new Error('This browser cannot save unsent text locally.');
  try {
    if (items.length === 0) store.removeItem(OUTBOX_KEY);
    else store.setItem(OUTBOX_KEY, JSON.stringify(items));
  } catch {
    throw new Error('Could not save on this device. Storage may be full or blocked.');
  }
}

export function makeQueuedAdd(entry: NewQueuedAdd, now = new Date()): QueuedAdd {
  const rand = Math.random().toString(36).slice(2, 7);
  return {
    id: `q_${now.getTime().toString(36)}_${rand}`,
    route: entry.route,
    text: entry.text,
    ...(entry.title ? { title: entry.title } : {}),
    ...(entry.filename ? { filename: entry.filename } : {}),
    createdAt: now.toISOString(),
    error: null,
  };
}

/** One-line label for a queued addition in the Inbox card. */
export function previewText(item: Pick<QueuedAdd, 'text' | 'title' | 'filename'>, max = 80): string {
  if (item.filename) return item.filename;
  if (item.title) return item.title;
  const line = (item.text.trim().split(/\r?\n/)[0] ?? '').replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line || 'Saved text';
  return line.slice(0, max - 1).trimEnd() + '…';
}

export function outboxSentText(sent: number): string {
  return sent === 1 ? 'Sent your saved note. Sidera is reading it now.' : `Sent ${sent} saved notes. Sidera is reading them now.`;
}
