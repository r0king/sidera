// Small shared pieces: async loading hook, loading/error/empty states, formatting.
import { useCallback, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { errorMessage } from './api.ts';

export interface Async<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (v: T | null) => void;
}

/** Runs `fn` on mount and whenever `deps` change; ignores answers that arrive out of order. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const ticket = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    const mine = ++ticket.current;
    setLoading(true);
    fnRef.current().then(
      (v) => {
        if (ticket.current !== mine) return;
        setData(v);
        setError(null);
        setLoading(false);
      },
      (e) => {
        if (ticket.current !== mine) return;
        setError(errorMessage(e));
        setLoading(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload, setData };
}

export interface Paged<T> {
  items: T[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
  reload: () => void;
  setItems: Dispatch<SetStateAction<T[]>>;
}

/** Loads pages of `pageSize` items with out-of-order protection and deduplication by id. */
export function usePaged<T>(
  fetchPage: (offset: number, limit: number) => Promise<T[]>,
  pageSize: number,
  deps: unknown[],
  idOf: (item: T) => string,
): Paged<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [tick, setTick] = useState(0);
  const ticket = useRef(0);
  const fnRef = useRef(fetchPage);
  fnRef.current = fetchPage;
  const idRef = useRef(idOf);
  idRef.current = idOf;

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const mine = ++ticket.current;
    setLoading(true);
    setLoadingMore(false);
    fnRef.current(0, pageSize).then(
      (page) => {
        if (ticket.current !== mine) return;
        setItems(page);
        setHasMore(page.length === pageSize);
        setError(null);
        setLoading(false);
      },
      (e) => {
        if (ticket.current !== mine) return;
        setError(errorMessage(e));
        setLoading(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, pageSize, tick]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore) return;
    const mine = ticket.current;
    const offset = items.length;
    setLoadingMore(true);
    fnRef.current(offset, pageSize).then(
      (page) => {
        if (ticket.current !== mine) return;
        setItems((prev) => {
          const seen = new Set(prev.map((x) => idRef.current(x)));
          const added = page.filter((x) => !seen.has(idRef.current(x)));
          return [...prev, ...added];
        });
        setHasMore(page.length === pageSize);
        setError(null);
        setLoadingMore(false);
      },
      (e) => {
        if (ticket.current !== mine) return;
        setError(errorMessage(e));
        setLoadingMore(false);
      },
    );
  }, [loading, loadingMore, hasMore, items.length, pageSize]);

  return { items, loading, loadingMore, error, hasMore, loadMore, reload, setItems };
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return (
    <div className="state loading" role="status">
      <span className="spinner" aria-hidden="true" /> {what}…
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state error" role="alert">
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="btn small" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state empty">{children}</div>;
}

export function PanelHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="panel-head">
      <h2>{title}</h2>
      <div className="grow" />
      {children}
    </header>
  );
}

export function timeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 8) return `${Math.round(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dayLabel(date: string): string {
  const d = new Date(date + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

export function shortDate(date: string): string {
  const d = new Date(date + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function fmtNumber(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

/** Text field that keeps a draft and reports on blur or Enter, so edits save in place. */
export function InlineInput(props: {
  value: string;
  onCommit: (v: string) => unknown;
  label: string;
  className?: string;
  list?: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  const commit = () => {
    const v = draft.trim();
    if (v === props.value) return;
    if (!v) {
      setDraft(props.value);
      return;
    }
    void props.onCommit(v);
  };
  return (
    <input
      className={props.className}
      aria-label={props.label}
      list={props.list}
      placeholder={props.placeholder}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setDraft(props.value);
          e.stopPropagation();
        }
      }}
    />
  );
}
