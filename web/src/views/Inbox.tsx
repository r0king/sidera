// Inbox: quick capture, paste or pick a file, and the list of past sources.
import { useEffect, useRef, useState } from 'react';
import type { Source, SourceSummary } from '../../../shared/types.ts';
import { api, errorMessage, isCode, markOffline } from '../api.ts';
import { goView, openReview, refreshPending } from '../actions.ts';
import { FILE_ACCEPT, FILE_KINDS, readPickedFile } from '../files.ts';
import { enqueueAdd, flushOutbox, removeQueuedAdd, useOutbox } from '../outbox.ts';
import { previewText } from '../outboxStore.ts';
import { PageLink } from '../PageLink.tsx';
import { notify, setState, useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, plural, timeAgo, useAsync } from '../ui.tsx';

function NoProvider() {
  return (
    <div className="state warn" role="status" data-testid="no-provider">
      <span>
        No AI provider is set up for reading text yet. Pick one in <button type="button" className="linklike" onClick={() => goView('settings')}>Settings</button> and Sidera can start proposing nodes. You can still add and edit everything by hand on the map.
      </span>
    </div>
  );
}

export function Inbox() {
  const settings = useAsync(() => api.aiSettings(), []);
  const sources = useAsync(() => api.sources(), []);
  const outbox = useOutbox();
  const [capture, setCapture] = useState('');
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [filename, setFilename] = useState<string | null>(null);
  const [busy, setBusy] = useState<'capture' | 'ingest' | null>(null);
  /** The box holds a fetched page, so its own address is not offered again. */
  const [fromPage, setFromPage] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [noProvider, setNoProvider] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const ingestProfile = settings.data?.use.ingest ?? null;
  const missing = settings.data !== null && (!ingestProfile || !settings.data.profiles.some((p) => p.name === ingestProfile));
  const showNoProvider = noProvider || missing;

  const fail = (e: unknown) => {
    if (isCode(e, 'no_provider')) setNoProvider(true);
    else setErr(errorMessage(e));
  };

  const saveOffline = (itemRoute: 'capture' | 'ingest', itemText: string, itemTitle?: string, itemFile?: string | null) => {
    try {
      enqueueAdd({ route: itemRoute, text: itemText, title: itemTitle, filename: itemFile });
      markOffline();
      notify('info', "Can't reach Sidera. Saved on this device and will send when it's back.");
      return true;
    } catch (qErr) {
      setErr(errorMessage(qErr));
      return false;
    }
  };

  const doCapture = async () => {
    const trimmed = capture.trim();
    if (!trimmed) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (saveOffline('capture', trimmed)) setCapture('');
      return;
    }
    setBusy('capture');
    setErr(null);
    try {
      const r = await api.capture(trimmed);
      setCapture('');
      void refreshPending();
      openReview(r.proposalId);
    } catch (e) {
      if (isCode(e, 'network')) {
        if (saveOffline('capture', trimmed)) setCapture('');
      } else fail(e);
    } finally {
      setBusy(null);
    }
  };

  const doIngest = async () => {
    if (!text.trim()) return;
    const itemTitle = title.trim() || undefined;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (saveOffline('ingest', text, itemTitle, filename)) {
        setText('');
        setTitle('');
        setFilename(null);
        setFromPage(false);
      }
      return;
    }
    setBusy('ingest');
    setErr(null);
    try {
      const r = await api.ingest({ text, title: itemTitle, filename });
      if (r.duplicate) notify('info', 'You have read this text before. The AI will only propose what is new.');
      setText('');
      setTitle('');
      setFilename(null);
      setFromPage(false);
      sources.reload();
      void refreshPending();
      openReview(r.proposalId);
    } catch (e) {
      if (isCode(e, 'network')) {
        if (saveOffline('ingest', text, itemTitle, filename)) {
          setText('');
          setTitle('');
          setFilename(null);
          setFromPage(false);
        }
      } else fail(e);
    } finally {
      setBusy(null);
    }
  };

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    setReading(f.name);
    try {
      const picked = await readPickedFile(f);
      setText(picked.text);
      setFilename(picked.filename);
      if (!title.trim()) setTitle(picked.filename.replace(/\.[^.]+$/, ''));
    } catch (e) {
      setErr(`Could not read ${f.name}. ${errorMessage(e)}`);
    } finally {
      setReading(null);
    }
    if (file.current) file.current.value = '';
  };

  return (
    <div className="view">
      <PanelHeader title="Inbox" />
      {showNoProvider && <NoProvider />}
      {settings.error && <ErrorBox message={`Could not check the AI settings. ${settings.error}`} onRetry={settings.reload} />}
      {outbox.items.length > 0 && (
        <div className="outbox-box" data-testid="full-outbox">
          <div className="row">
            <span className="lbl">Waiting to send ({outbox.items.length})</span>
            <span className="grow" />
            <button type="button" className="btn small" disabled={outbox.flushing} onClick={() => void flushOutbox({ manual: true })}>
              {outbox.flushing ? 'Sending…' : 'Send now'}
            </button>
          </div>
          <ul className="stale-rows">
            {outbox.items.map((item) => (
              <li key={item.id} className="stale-row outbox-row">
                <div className="outbox-info">
                  <span className="otd-title">{previewText(item)}</span>
                  <span className="otd-sub">{timeAgo(item.createdAt)}</span>
                  {item.error && <span className="error-text">{item.error}</span>}
                </div>
                <button type="button" className="btn small quiet" disabled={outbox.sendingId === item.id} onClick={() => removeQueuedAdd(item.id)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void doCapture();
        }}
      >
        <label htmlFor="quick-capture" className="lbl">
          Quick capture
        </label>
        <div className="row">
          <input id="quick-capture" value={capture} onChange={(e) => setCapture(e.target.value)} placeholder="e.g. ran 5k, felt slow" disabled={busy !== null} />
          <button type="submit" className="btn" disabled={busy !== null || !capture.trim()}>
            {busy === 'capture' ? 'Sending…' : 'Capture'}
          </button>
        </div>
      </form>

      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void doIngest();
        }}
      >
        <label htmlFor="paste-text" className="lbl">
          Paste text to read
        </label>
        <textarea
          id="paste-text"
          className="paste"
          rows={9}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (filename) setFilename(null);
            if (!e.target.value.trim()) setFromPage(false);
          }}
          placeholder="Paste a summary, notes, a journal entry, or a link to a web page…"
          disabled={busy !== null || fetching}
        />
        {!filename && !fromPage && (
          <PageLink
            text={text}
            disabled={busy !== null || reading !== null}
            onBusy={setFetching}
            onError={setErr}
            onPage={(t, pageTitle) => {
              setText(t);
              setFromPage(true);
              if (!title.trim()) setTitle(pageTitle);
            }}
          />
        )}
        <div className="row">
          <input aria-label="Title (optional)" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (optional)" disabled={busy !== null} />
          <input ref={file} type="file" accept={FILE_ACCEPT} hidden onChange={(e) => void pickFile(e.target.files?.[0])} data-testid="file-input" />
          <button type="button" className="btn" onClick={() => file.current?.click()} disabled={busy !== null || fetching || reading !== null} title={FILE_KINDS}>
            {reading ? `Reading ${reading}…` : 'Pick a file…'}
          </button>
        </div>
        {filename && <div className="muted small-text">From file: {filename}</div>}
        <div className="row end">
          <span className="muted small-text">{text.trim() ? `${text.length.toLocaleString()} characters` : ''}</span>
          <button type="submit" className="btn primary" disabled={busy !== null || fetching || !text.trim()}>
            {busy === 'ingest' ? 'Starting…' : 'Read this'}
          </button>
        </div>
      </form>
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}

      <h3 className="sub">Past sources</h3>
      {sources.loading && !sources.data && <Loading what="Loading sources" />}
      {sources.error && <ErrorBox message={sources.error} onRetry={sources.reload} />}
      {sources.data && sources.data.length === 0 && <Empty>Nothing has been read yet. Paste some text above.</Empty>}
      <ul className="rows sources">
        {(sources.data ?? []).map((s) => (
          <SourceRow key={s.id} s={s} />
        ))}
      </ul>
    </div>
  );
}

function SourceRow({ s }: { s: SourceSummary }) {
  const openId = useApp((st) => st.sourceId);
  const open = openId === s.id;
  const [full, setFull] = useState<Source | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!open || full) return;
    api.source(s.id).then(setFull, (e) => setErr(errorMessage(e)));
  }, [open, full, s.id]);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  return (
    <li ref={ref} className={`source ${open ? 'open' : ''}`}>
      <button type="button" className="source-head" aria-expanded={open} onClick={() => setState({ sourceId: open ? null : s.id })}>
        <span className="t">{s.title || s.filename || 'Untitled'}</span>
        <span className="muted">
          {s.kind} · {timeAgo(s.createdAt)} · {plural(s.nodeCount, 'node')}, {plural(s.entryCount, 'entry', 'entries')}
        </span>
      </button>
      {open && (
        <div className="source-body">
          {!full && !err && <Loading what="Loading the text" />}
          {err && <ErrorBox message={err} />}
          {full && <pre className="source-text">{full.text}</pre>}
        </div>
      )}
    </li>
  );
}
