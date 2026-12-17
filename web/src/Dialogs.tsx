// Modal dialogs: confirmation, new node, merge. Esc closes (handled in App's keyboard code).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { GraphNode, Op } from '../../shared/types.ts';
import { errorMessage, isCode } from './api.ts';
import { commit, conflictText, selectNode, undoChange } from './actions.ts';
import { buildMergeChange, postMergePatch, resolveMergeTitle } from './merge.ts';
import { NodePicker } from './NodePicker.tsx';
import { toLinkType } from './NodePanel.tsx';
import { getState, graph, notify, setState, useApp } from './store.ts';

function Modal({ title, children }: { title: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button.primary, button.danger');
    first?.focus();
    return () => prev?.focus?.();
  }, []);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setState({ dialog: null })}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  if (!dialog) return null;
  if (dialog.kind === 'confirm') return <Confirm {...dialog} />;
  if (dialog.kind === 'newNode') return <NewNode linkTo={dialog.linkTo} />;
  return <Merge nodeId={dialog.nodeId} title={dialog.title} />;
}

function Confirm(p: { title: string; body: string; confirmLabel: string; danger?: boolean; onConfirm: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={p.title}>
      <p>{p.body}</p>
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      <div className="row end">
        <button type="button" className="btn" onClick={() => setState({ dialog: null })}>
          Cancel
        </button>
        <button
          type="button"
          className={`btn ${p.danger ? 'danger' : 'primary'}`}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await p.onConfirm();
              setState({ dialog: null });
            } catch (e) {
              setErr(errorMessage(e));
              setBusy(false);
            }
          }}
        >
          {busy ? 'Working…' : p.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

function NewNode({ linkTo }: { linkTo: string | null }) {
  const meta = useApp((s) => s.meta);
  const other = linkTo ? graph.nodes.get(linkTo) : undefined;
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('note');
  const [notes, setNotes] = useState('');
  const [type, setType] = useState('RELATES_TO');
  const [dir, setDir] = useState<'out' | 'in'>('out');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    if (!title.trim() || !kind.trim()) return;
    setBusy(true);
    setErr(null);
    const ops: Op[] = [{ op: 'createNode', tempId: 'new', title: title.trim(), kind: kind.trim().toLowerCase(), notes: notes.trim() || undefined }];
    if (linkTo) {
      const t = toLinkType(type) || 'RELATES_TO';
      ops.push(dir === 'out' ? { op: 'createLink', from: 'new', to: linkTo, type: t } : { op: 'createLink', from: linkTo, to: 'new', type: t });
    }
    try {
      const r = await commit(`Created node "${title.trim()}"${other ? ` linked to "${other.title}"` : ''}`, ops);
      setState({ dialog: null });
      const id = r.idMap['new'];
      if (id) void selectNode(id);
    } catch (e) {
      setErr(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={other ? `New node linked to "${other.title}"` : 'New node'}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label>
          Kind
          <input list="new-kinds" value={kind} onChange={(e) => setKind(e.target.value)} required />
          <datalist id="new-kinds">
            {(meta?.kinds ?? []).map((k) => (
              <option key={k.kind} value={k.kind} />
            ))}
          </datalist>
        </label>
        <label>
          Notes (optional)
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {other && (
          <div className="row">
            <label className="grow">
              Link
              <select value={dir} onChange={(e) => setDir(e.target.value as 'out' | 'in')}>
                <option value="out">New node → {other.title}</option>
                <option value="in">{other.title} → new node</option>
              </select>
            </label>
            <label className="grow">
              Type
              <input list="new-link-types" value={type} onChange={(e) => setType(e.target.value)} />
              <datalist id="new-link-types">
                {(meta?.linkTypes ?? []).map((t) => (
                  <option key={t.type} value={t.type} />
                ))}
              </datalist>
            </label>
          </div>
        )}
        {err && (
          <div className="state error" role="alert">
            {err}
          </div>
        )}
        <div className="row end">
          <button type="button" className="btn" onClick={() => setState({ dialog: null })}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy || !title.trim()}>
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Merge({ nodeId, title }: { nodeId: string; title?: string }) {
  const meTitle = resolveMergeTitle(nodeId, title, graph.nodes);
  const [target, setTarget] = useState<GraphNode | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (meTitle === null) return null;
  return (
    <Modal title={`Merge "${meTitle}" into another node`}>
      <p>
        Pick the node to keep. Links, log entries and sources of "{meTitle}" move onto it, its notes are appended, and "{meTitle}" is removed. You can undo this.
      </p>
      <NodePicker label="Node to keep" placeholder="Search for the node to keep…" exclude={[nodeId]} onPick={setTarget} />
      {target && (
        <p data-testid="merge-preview">
          Keep <strong>{target.title}</strong> ({target.kind}); remove <strong>{meTitle}</strong>.
        </p>
      )}
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      <div className="row end">
        <button type="button" className="btn" data-testid="merge-cancel" onClick={() => setState({ dialog: null })}>
          Cancel
        </button>
        <button
          type="button"
          className="btn danger"
          data-testid="merge-confirm"
          disabled={!target || busy}
          onClick={async () => {
            if (!target) return;
            setBusy(true);
            setErr(null);
            try {
              const plan = buildMergeChange(nodeId, meTitle, target);
              const result = await commit(plan.summary, plan.ops);
              const s = getState();
              const patch = postMergePatch(s.uiMode, nodeId, target.id, s.selectedId);
              setState({ dialog: null, ...(patch ?? {}) });
              if (!patch) void selectNode(target.id);
              notify(
                'ok',
                plan.toast,
                {
                  label: 'Undo',
                  run: () => {
                    void undoChange(result.change.id).catch((e) =>
                      notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`),
                    );
                  },
                },
                { changeId: result.change.id },
              );
            } catch (e) {
              setErr(errorMessage(e));
              setBusy(false);
            }
          }}
        >
          {busy ? 'Merging…' : 'Merge'}
        </button>
      </div>
    </Modal>
  );
}
