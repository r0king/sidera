// Export: download one area, one group or the whole graph, as a document to read, structured data, or CSV.
// Closed it is one button; open it asks the format and whether to leave private things out.
import { useEffect, useState } from 'react';
import type { ExportFormat, ExportFormatInfo, GraphNode } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { notify } from './store.ts';
import { Switch } from './simple/parts.tsx';

const DEFAULT_FORMATS: ExportFormatInfo[] = [
  { id: 'markdown', label: 'Markdown', hint: 'Reads like a document. Good for notes apps and for reading.' },
  { id: 'json', label: 'JSON', hint: 'Structured data, for other programs.' },
  { id: 'csv', label: 'CSV', hint: 'Log entries and numbers as a table, for spreadsheets.' },
];

/** `node` is an area or group; null exports the whole graph. */
export function ExportBox({ node }: { node: GraphNode | null }) {
  const [open, setOpen] = useState(false);
  const [formats, setFormats] = useState<ExportFormatInfo[]>(DEFAULT_FORMATS);
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [leaveOut, setLeaveOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = node ? `Export this ${node.kind}` : 'Export everything';

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .exportFormats()
      .then((list) => {
        if (cancelled || !list.length) return;
        setFormats(list);
        setFormat((cur) => (list.some((f) => f.id === cur) ? cur : list[0].id));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) {
    return (
      <button type="button" className="btn export-open" data-testid="export-open" onClick={() => setOpen(true)}>
        {label}…
      </button>
    );
  }

  const download = async () => {
    setBusy(true);
    setErr(null);
    try {
      const file = await api.exportFile({ node: node?.id, format, private: leaveOut ? 'leave-out' : 'include' });
      const url = URL.createObjectURL(file.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // The browser reads the file after the click, so it is let go a little later.
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      notify('ok', `Saved ${file.filename} to your downloads.`);
      setOpen(false);
    } catch (e) {
      setErr(`Not exported. ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const privacyNote =
    format === 'csv'
      ? leaveOut
        ? 'Nodes marked private and their log entries are left out. Look through the file before you share it: other log text may still mention them.'
        : 'Includes log entries on private things. Keep it somewhere safe.'
      : leaveOut
        ? 'Nodes marked private are left out, with their notes, log and links. Look through the file before you share it: your other notes may still mention them.'
        : 'The file holds the nodes, links, log and quotes, private ones included. Keep it somewhere safe.';

  return (
    <section className="export-box" data-testid="export-box" aria-label={label}>
      <strong>{label}</strong>
      <div className="seg stretch" role="group" aria-label="File format">
        {formats.map((f) => (
          <button key={f.id} type="button" data-testid={`export-${f.id}`} aria-pressed={format === f.id} onClick={() => setFormat(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      <span className="muted small-text">{formats.find((f) => f.id === format)?.hint}</span>
      <div className="aud-row">
        <span className="aud-label">Leave out private things</span>
        <Switch checked={leaveOut} label="Leave out private things" onChange={setLeaveOut} />
      </div>
      <span className="muted small-text">{privacyNote}</span>
      {err && (
        <span className="error-text small-text" role="alert">
          {err}
        </span>
      )}
      <div className="export-actions">
        <button type="button" className="btn quiet" onClick={() => { setOpen(false); setErr(null); }}>
          Cancel
        </button>
        <button type="button" className="btn primary" data-testid="export-download" disabled={busy} onClick={() => void download()}>
          {busy ? 'Preparing…' : 'Download'}
        </button>
      </div>
    </section>
  );
}
