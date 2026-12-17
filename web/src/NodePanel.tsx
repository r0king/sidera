// The panel for the selected node: edit in place, links, log, charts, sources, merge and delete.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { GraphNode, LogEntry, Op, Status } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { clearPath, clearSelection, commit, openSource, selectNode, showMoreLinks, showSubgraphPath, today } from './actions.ts';
import { AudienceSwitch } from './AudienceSwitch.tsx';
import { KindIcon } from './KindIcon.tsx';
import { ExportBox } from './ExportBox.tsx';
import { DueField, takesDue } from './DueField.tsx';
import { OrganiseCard } from './Organise.tsx';
import { isHiddenFromAi, Lock } from './Lock.tsx';
import { LinkGroups } from './NodeLinks.tsx';
import { SeriesChart } from './chart.tsx';
import { NodePicker } from './NodePicker.tsx';
import { areaColour, graph, setState, useApp, useGraphVersion } from './store.ts';
import { ErrorBox, InlineInput, Loading, fmtNumber, plural, shortDate, useAsync } from './ui.tsx';

const STATUS_OPTIONS: (Status | '')[] = ['', 'active', 'paused', 'done', 'rejected'];
const DEFAULT_TYPES = ['PART_OF', 'SUPPORTS', 'BLOCKS', 'EXPLAINS', 'ADDRESSES', 'REPLACES', 'APPLIES', 'TRIGGERS', 'PREPARED_WITH', 'RELATES_TO'];

export function toLinkType(s: string): string {
  return s.trim().replace(/[\s-]+/g, '_').toUpperCase();
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="np-section">
      <h3>
        {title}
        {aside && <span className="aside">{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

/** Saves edits as one change each, tracking whether one is in flight and what went wrong. */
export function useRunner() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (summary: string, ops: Op[]): Promise<boolean> => {
    setBusy(true);
    setErr(null);
    try {
      await commit(summary, ops);
      return true;
    } catch (e) {
      setErr(`Not saved. ${errorMessage(e)}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, run };
}

export function NodePanel() {
  const id = useApp((s) => s.selectedId);
  if (!id) return null;
  return <NodePanelFor key={id} id={id} />;
}

function NodePanelFor({ id }: { id: string }) {
  const version = useApp((s) => s.dataVersion);
  const meta = useApp((s) => s.meta);
  const detail = useAsync(() => api.node(id), [id, version]);
  const series = useAsync(() => api.series(id), [id, version]);
  const { busy, err, run } = useRunner();
  useGraphVersion();

  const d = detail.data;
  if (detail.error && !d) {
    return (
      <aside className="node-panel float" data-testid="node-panel" aria-label="Node">
        <button type="button" className="icon-btn close" aria-label="Close node panel" onClick={() => clearSelection()}>
          ×
        </button>
        <ErrorBox message={detail.error} onRetry={detail.reload} />
      </aside>
    );
  }
  if (!d) {
    return (
      <aside className="node-panel float" data-testid="node-panel" aria-label="Node">
        <Loading what="Loading the node" />
      </aside>
    );
  }
  const n = d.node;
  const q = `"${n.title}"`;
  const colour = areaColour(n.areaId);
  const areaTitle = n.areaId && n.areaId !== n.id ? (meta?.areas.find((a) => a.id === n.areaId)?.title ?? graph.nodes.get(n.areaId)?.title ?? null) : null;
  const loaded = graph.linkCount(id);
  const linkTypes = Array.from(new Set([...(meta?.linkTypes ?? []).map((t) => t.type), ...DEFAULT_TYPES]));

  return (
    <aside className="node-panel float" data-testid="node-panel" aria-label={`Node: ${n.title}`}>
      <div className="np-head">
        <span className="kind-tile" style={{ color: colour }} title={n.kind} aria-hidden="true">
          <KindIcon kind={n.kind} size={18} />
        </span>
        <InlineInput
          className="title-input"
          label="Title"
          value={n.title}
          onCommit={(v) => run(`Renamed ${q} to "${v}"`, [{ op: 'updateNode', id, patch: { title: v } }])}
        />
        {isHiddenFromAi(n) && <Lock />}
        <button type="button" className="icon-btn" aria-label="Close node panel" onClick={() => clearSelection()}>
          ×
        </button>
      </div>
      <div className="np-meta">
        <label>
          Kind
          <InlineInput
            label="Kind"
            list="kind-options"
            value={n.kind}
            onCommit={(v) => run(`Changed kind of ${q} to "${v.toLowerCase()}"`, [{ op: 'updateNode', id, patch: { kind: v.toLowerCase() } }])}
          />
        </label>
        <datalist id="kind-options">
          {(meta?.kinds ?? []).map((k) => (
            <option key={k.kind} value={k.kind} />
          ))}
        </datalist>
        <label>
          Status
          <select
            value={n.status ?? ''}
            disabled={busy}
            onChange={(e) => {
              const v = (e.target.value || null) as Status | null;
              void run(`Set status of ${q} to ${v ?? 'none'}`, [{ op: 'updateNode', id, patch: { status: v } }]);
            }}
          >
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s || 'none'}
              </option>
            ))}
          </select>
        </label>
      </div>
      {takesDue(n) && <DueField node={n} run={run} busy={busy} />}
      <AudienceSwitch audience="ai" node={n} areaTitle={areaTitle} run={run} busy={busy} />
      <OrganiseCard detail={d} />
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      {busy && (
        <div className="muted small-text" role="status">
          Saving…
        </div>
      )}

      <Notes key={n.updatedAt} value={n.notes} onSave={(v) => run(`Edited notes of ${q}`, [{ op: 'updateNode', id, patch: { notes: v } }])} />

      <Section title="Links" aside={plural(d.links.length, 'link')}>
        {d.links.length === 0 && <p className="muted">No links yet. Use the box below to connect this to another node.</p>}
        {loaded < d.links.length && (
          <div className="load-note" data-testid="links-note">
            <span>
              Showing {loaded} of {d.links.length} links on the map.
            </span>
            <button type="button" className="linklike" onClick={() => void showMoreLinks(id)}>
              Show more
            </button>
          </div>
        )}
        <LinkGroups
          links={d.links}
          onOpen={(oid) => void selectNode(oid)}
          onDelete={(l) => void run(`Removed link ${l.direction === 'out' ? `${q} —${l.type}→ "${l.other.title}"` : `"${l.other.title}" —${l.type}→ ${q}`}`, [{ op: 'deleteLink', id: l.id }])}
        />
        <AddLink node={n} types={linkTypes} run={run} busy={busy} />
      </Section>

      {series.data && series.data.length > 0 && (
        <Section title="Numbers over time">
          {series.data.map((s, i) => (
            <SeriesChart key={(s.unit ?? '') + i} series={s} />
          ))}
        </Section>
      )}
      {series.error && <ErrorBox message={`Could not load the charts. ${series.error}`} onRetry={series.reload} />}

      <Section title="Log" aside={plural(d.entries.length, 'entry', 'entries')}>
        <AddEntry node={n} units={Array.from(new Set((series.data ?? []).map((s) => s.unit).filter((u): u is string => !!u)))} run={run} busy={busy} />
        {d.entries.length === 0 && <p className="muted">Nothing logged yet.</p>}
        <ul className="rows log">
          {d.entries.map((e) => (
            <EntryRow key={e.id} e={e} onDelete={() => run(`Deleted a log entry of ${q}`, [{ op: 'deleteEntry', id: e.id }])} />
          ))}
        </ul>
      </Section>

      <Section title="Sources">
        {d.citations.length === 0 && <p className="muted">This node was not created from a pasted text.</p>}
        <ul className="rows">
          {d.citations.map((c, i) => (
            <li key={i} className="cite">
              <blockquote>{c.quote}</blockquote>
              <button type="button" className="linklike" onClick={() => openSource(c.sourceId)}>
                {c.sourceTitle || 'Source'}
              </button>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="More">
        <PathFinder fromId={id} />
        {(n.kind === 'area' || n.kind === 'group') && <ExportBox node={n} />}
        <div className="row">
          <button type="button" className="btn" onClick={() => setState({ dialog: { kind: 'merge', nodeId: id, title: n.title } })}>
            Merge into another node…
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() =>
              setState({
                dialog: {
                  kind: 'confirm',
                  title: `Delete ${q}?`,
                  body: `This removes the node, its ${plural(d.links.length, 'link')} and its ${plural(d.entries.length, 'log entry', 'log entries')}. You can undo it from History or with Ctrl+Z.`,
                  confirmLabel: 'Delete node',
                  danger: true,
                  onConfirm: async () => {
                    await commit(`Deleted node ${q}`, [{ op: 'deleteNode', id }]);
                    clearSelection();
                  },
                },
              })
            }
          >
            Delete…
          </button>
        </div>
        <p className="muted small-text">
          Created {new Date(n.createdAt).toLocaleDateString()}, updated {new Date(n.updatedAt).toLocaleDateString()} · <code>{n.id}</code>
        </p>
      </Section>
    </aside>
  );
}

function Notes({ value, onSave }: { value: string; onSave: (v: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(value);
  const dirty = draft !== value;
  return (
    <Section title="Notes">
      <textarea
        aria-label="Notes"
        rows={Math.min(12, Math.max(4, draft.split('\n').length + 1))}
        value={draft}
        placeholder="Nothing written yet."
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (dirty) void onSave(draft);
        }}
      />
      {dirty && (
        <div className="row end">
          <button type="button" className="btn small" onClick={() => setDraft(value)}>
            Revert
          </button>
          <button type="button" className="btn small primary" onClick={() => void onSave(draft)}>
            Save notes
          </button>
        </div>
      )}
    </Section>
  );
}

function AddLink({ node, types, run, busy }: { node: GraphNode; types: string[]; run: (s: string, o: Op[]) => Promise<boolean>; busy: boolean }) {
  const linkRequest = useApp((s) => s.linkRequest);
  const input = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [other, setOther] = useState<GraphNode | null>(null);
  const [dir, setDir] = useState<'out' | 'in'>('out');
  const [type, setType] = useState('RELATES_TO');
  const [note, setNote] = useState('');
  const [pickerKey, setPickerKey] = useState(0);

  useEffect(() => {
    if (linkRequest > 0) {
      wrap.current?.scrollIntoView({ block: 'center' });
      input.current?.focus();
    }
  }, [linkRequest]);

  const submit = async () => {
    if (!other) return;
    const t = toLinkType(type);
    if (!t) return;
    const from = dir === 'out' ? node : other;
    const to = dir === 'out' ? other : node;
    const ok = await run(`Linked "${from.title}" —${t}→ "${to.title}"`, [{ op: 'createLink', from: from.id, to: to.id, type: t, note: note.trim() || undefined }]);
    if (ok) {
      setOther(null);
      setNote('');
      setPickerKey((k) => k + 1);
    }
  };

  return (
    <div className="add-box" ref={wrap}>
      <div className="add-title">Add a link</div>
      <NodePicker key={pickerKey} inputRef={input} label="Find the node to link to" placeholder="Find the other node…" exclude={[node.id]} onPick={setOther} />
      {other && (
        <>
          <div className="row">
            <select aria-label="Direction" value={dir} onChange={(e) => setDir(e.target.value as 'out' | 'in')}>
              <option value="out">This node → {other.title}</option>
              <option value="in">{other.title} → this node</option>
            </select>
          </div>
          <div className="row">
            <input aria-label="Link type" list="link-types" value={type} onChange={(e) => setType(e.target.value)} placeholder="Type, e.g. SUPPORTS" />
            <datalist id="link-types">
              {types.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <input aria-label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" />
          </div>
          <div className="row end">
            <button type="button" className="btn primary" disabled={busy || !toLinkType(type)} onClick={() => void submit()}>
              Add link
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function EntryRow({ e, onDelete }: { e: LogEntry; onDelete: () => void }) {
  return (
    <li className="entry-row">
      <span className="date">{shortDate(e.date)}</span>
      <span className="text">{e.text}</span>
      {e.value !== null && (
        <span className="num">
          {fmtNumber(e.value)} {e.unit ?? ''}
        </span>
      )}
      <button type="button" className="icon-btn small" aria-label={`Delete the entry from ${e.date}`} onClick={onDelete}>
        ×
      </button>
    </li>
  );
}

export function AddEntry({ node, units, run, busy }: { node: GraphNode; units: string[]; run: (s: string, o: Op[]) => Promise<boolean>; busy: boolean }) {
  const [date, setDate] = useState(today());
  const [text, setText] = useState('');
  const [value, setValue] = useState('');
  const [unit, setUnit] = useState('');
  const num = value.trim() === '' ? null : Number(value);
  const bad = num !== null && Number.isNaN(num);
  const submit = async () => {
    if (!text.trim() || bad) return;
    const ok = await run(`Logged on "${node.title}": ${text.trim().slice(0, 60)}`, [
      { op: 'addEntry', nodeId: node.id, date, text: text.trim(), value: num, unit: num === null ? null : unit.trim() || null },
    ]);
    if (ok) {
      setText('');
      setValue('');
    }
  };
  return (
    <form
      className="add-box"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="add-title">Add an entry</div>
      <div className="row">
        <input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} />
        <input aria-label="Number (optional)" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Number" className="short" aria-invalid={bad} />
        <input aria-label="Unit (optional)" list="unit-options" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="Unit" className="short" />
        <datalist id="unit-options">
          {units.map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>
      </div>
      <div className="row">
        <input aria-label="What happened" value={text} onChange={(e) => setText(e.target.value)} placeholder="What happened?" />
        <button type="submit" className="btn primary" disabled={busy || !text.trim() || bad || !date}>
          Add
        </button>
      </div>
      {bad && <div className="muted small-text">The number is not valid.</div>}
    </form>
  );
}

function PathFinder({ fromId }: { fromId: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  return (
    <div className="add-box">
      <div className="add-title">Find a path to another node</div>
      <NodePicker
        key={key}
        label="Find a path to this node"
        placeholder="Other node…"
        exclude={[fromId]}
        onPick={async (n) => {
          setMsg('Looking…');
          try {
            const p = await api.path(fromId, n.id);
            if (!p) setMsg(`No chain of links connects these two nodes.`);
            else {
              setMsg(`${p.nodes.length - 1} ${p.nodes.length === 2 ? 'link' : 'links'} apart. Shown on the map.`);
              showSubgraphPath({ nodes: p.nodes, links: p.links }, p.nodes.map((x) => x.id), `path:${fromId}`);
            }
          } catch (e) {
            setMsg(`Could not find a path. ${errorMessage(e)}`);
          }
          setKey((k) => k + 1);
        }}
      />
      {msg && (
        <div className="muted small-text" role="status">
          {msg}{' '}
          <button type="button" className="linklike" onClick={() => clearPath()}>
            clear
          </button>
        </div>
      )}
    </div>
  );
}
