// The "+" sheet: paste text or pick a file and send it to be read. A short line goes to quick capture.
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, isCode, markOffline } from '../api.ts';
import { goView, proposalChanged } from '../actions.ts';
import { FILE_ACCEPT, FILE_KINDS, readPickedFile } from '../files.ts';
import { enqueueAdd } from '../outbox.ts';
import { notify, useApp } from '../store.ts';
import { PageLink } from '../PageLink.tsx';
import { useAsync } from '../ui.tsx';
import { goTab } from './nav.ts';
import { Sheet } from './Sheet.tsx';

const LINE_MAX = 200;
function isShortLine(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= LINE_MAX && !/[\r\n]/.test(t);
}

export function IngestSheet({ onClose, initialText = '', focusText = false }: { onClose: () => void; initialText?: string; focusText?: boolean }) {
  const settingsVersion = useApp((s) => s.settingsVersion);
  const offline = useApp((s) => s.offline);
  const settings = useAsync(() => api.aiSettings(), [settingsVersion]);
  const [text, setText] = useState(initialText);
  const [file, setFile] = useState<string | null>(null);
  /** The title of the web page whose text is in the box. It stays while that text is trimmed. */
  const [page, setPage] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [noProvider, setNoProvider] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // Runs after the sheet has focused itself, so the cursor ends up in the box, ready to type.
  useEffect(() => {
    if (focusText) box.current?.focus({ preventScroll: true });
  }, [focusText]);

  const trimmed = text.trim();
  const route: 'capture' | 'ingest' = !file && !page && isShortLine(text) ? 'capture' : 'ingest';
  const has = (job: 'ingest' | 'capture') => {
    const s = settings.data;
    if (!s) return true;
    const name = s.use[job];
    return !!name && s.profiles.some((p) => p.name === name);
  };
  const missing = settings.data !== null && !has(route);
  const hint = !trimmed
    ? 'A short line becomes a quick capture. Longer text is read in full. Nothing is saved until you accept it.'
    : route === 'capture'
      ? 'This one line goes to quick capture. It usually becomes one log entry, and you review it first.'
      : 'This text is read in full, and the AI proposes nodes, links and log entries. You review them first.';

  const saveOffline = (itemRoute: 'capture' | 'ingest', itemText: string, title?: string, filename?: string | null) => {
    try {
      enqueueAdd({ route: itemRoute, text: itemText, title, filename });
      markOffline();
      notify('info', "Can't reach Sidera. Saved on this device and will send when it's back.", {
        label: 'Open Inbox',
        run: () => goTab('inbox'),
      });
      onClose();
    } catch (qErr) {
      setErr(errorMessage(qErr));
      setBusy(false);
    }
  };

  const add = async () => {
    if (!trimmed || busy || fetching) return;
    const itemText = route === 'capture' ? trimmed : text;
    const title = route === 'ingest' && file ? file.replace(/\.[^.]+$/, '') : (page ?? undefined);
    const filename = route === 'ingest' ? file : null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      saveOffline(route, itemText, title, filename);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      if (route === 'capture') await api.capture(itemText);
      else {
        const r = await api.ingest({ text: itemText, title, filename });
        if (r.duplicate) notify('info', 'You have read this text before. The AI will only propose what is new.');
      }
      await proposalChanged();
      notify('ok', 'Sent. Sidera is reading it now.', { label: 'Open Inbox', run: () => goTab('inbox') });
      onClose();
    } catch (e) {
      if (isCode(e, 'network')) {
        saveOffline(route, itemText, title, filename);
        return;
      }
      if (isCode(e, 'no_provider')) setNoProvider(true);
      else setErr(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Sheet title="Add text" onClose={onClose} testid="ingest-sheet" tall>
      <div className="stack">
        <textarea
          ref={box}
          id="ingest-input"
          data-testid="ingest-input"
          className="ingest-input"
          rows={7}
          aria-label="Text to add"
          placeholder="Paste or write anything: a journal entry, notes, a plan, a link…"
          value={text}
          disabled={busy || fetching}
          onChange={(e) => {
            setText(e.target.value);
            if (file) setFile(null);
            if (page && !e.target.value.trim()) setPage(null);
          }}
        />
        {!page && !file && (
          <PageLink
            text={text}
            disabled={busy || reading !== null}
            onBusy={setFetching}
            onError={setErr}
            onPage={(t, title) => {
              setText(t);
              setPage(title);
            }}
          />
        )}
        {page && (
          <div className="attached" data-testid="attached-page">
            <span>Web page: {page} · {text.length.toLocaleString()} characters</span>
            <button
              type="button"
              className="linklike"
              onClick={() => {
                setPage(null);
                setText('');
              }}
            >
              remove
            </button>
          </div>
        )}
        {file && (
          <div className="attached" data-testid="attached">
            <span>Attached: {file} · {text.length.toLocaleString()} characters</span>
            <button
              type="button"
              className="linklike"
              onClick={() => {
                setFile(null);
                setText('');
              }}
            >
              remove
            </button>
          </div>
        )}
        <input
          ref={picker}
          type="file"
          accept={FILE_ACCEPT}
          hidden
          data-testid="file-input"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setErr(null);
            setReading(f.name);
            try {
              const picked = await readPickedFile(f);
              setText(picked.text);
              setFile(picked.filename);
              setPage(null);
            } catch (x) {
              setErr(`Could not read ${f.name}. ${errorMessage(x)}`);
            } finally {
              setReading(null);
            }
            if (picker.current) picker.current.value = '';
          }}
        />
        <button type="button" className="btn wide" onClick={() => picker.current?.click()} disabled={busy || fetching || reading !== null} data-testid="choose-file">
          {reading ? `Reading ${reading}…` : `Choose a file (${FILE_KINDS})`}
        </button>
        <p className="hint muted small-text" data-testid="composer-hint" data-route={trimmed ? route : 'none'}>
          {hint}
        </p>
        {offline && (
          <div className="state warn" role="status" data-testid="ingest-offline">
            <span>Sidera can't be reached right now. Your text will be saved on this device and sent when it's back.</span>
          </div>
        )}
        {(noProvider || missing) && (
          <div className="state warn" role="status" data-testid="no-provider">
            <span>No AI provider is chosen for this yet.</span>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                onClose();
                goView('settings');
              }}
            >
              Open AI settings
            </button>
          </div>
        )}
        {err && (
          <div className="state error" role="alert">
            {err}
          </div>
        )}
        <button type="button" className="btn primary wide" data-testid="btn-add" disabled={!trimmed || busy || fetching || missing} onClick={() => void add()}>
          {busy ? 'Sending…' : offline ? 'Save to send later' : 'Add to my graph'}
        </button>
      </div>
    </Sheet>
  );
}
