// Export: download one area, one group or the whole graph, as a document to read or as data for other programs.
// Closed it is one button; open it asks the format and whether to leave private things out.
import { useState } from 'react';
import type { ExportFormat, GraphNode } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { notify } from './store.ts';
import { Switch } from './simple/parts.tsx';

const FORMATS: { id: ExportFormat; label: string; hint: string }[] = [
  { id: 'markdown', label: 'Markdown', hint: 'Reads like a document. Good for notes apps and for reading.' },
  { id: 'json', label: 'JSON', hint: 'Structured data, for other programs.' },
];

/** `node` is an area or group; null exports the whole graph. */
export function ExportBox({ node }: { node: GraphNode | null }) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [leaveOut, setLeaveOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = node ? `Export this ${node.kind}` : 'Export everything';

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

  return (
    <section className="export-box" data-testid="export-box" aria-label={label}>
      <strong>{label}</strong>
      <div className="seg stretch" role="group" aria-label="File format">
        {FORMATS.map((f) => (
          <button key={f.id} type="button" data-testid={`export-${f.id}`} aria-pressed={format === f.id} onClick={() => setFormat(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      <span className="muted small-text">{FORMATS.find((f) => f.id === format)?.hint}</span>
      <div className="aud-row">
        <span className="aud-label">Leave out private things</span>
        <Switch checked={leaveOut} label="Leave out private things" onChange={setLeaveOut} />
      </div>
      <span className="muted small-text">
        {leaveOut
          ? 'Nodes marked private are left out, with their notes, log and links. Look through the file before you share it: your other notes may still mention them.'
          : 'The file holds the nodes, links, log and quotes, private ones included. Keep it somewhere safe.'}
      </span>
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
