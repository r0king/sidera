// The schedule: check-ins, talk options and notifications. Used in More (Simple) and in Settings (Full).
import { useEffect, useRef, useState } from 'react';
import type { Checkin, ScheduleSettings, ScheduleView } from '../../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { bumpSchedule, refreshRuns } from '../runs.ts';
import { notify } from '../store.ts';
import { disableNotifications, enableNotifications, pushSupported, thisDeviceId } from '../pwa.ts';
import { ErrorBox, Loading, useAsync } from '../ui.tsx';
import { Switch } from './parts.tsx';

type Row = Checkin & { _key: string };
interface Draft {
  paused: boolean;
  talk: ScheduleSettings['talk'];
  checkins: Row[];
}

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
let keySeed = 1;

function toDraft(v: ScheduleSettings): Draft {
  return { paused: v.paused, talk: { ...v.talk }, checkins: v.checkins.map((c) => ({ ...c, days: [...c.days], _key: c.id || `new${keySeed++}` })) };
}
function toBody(d: Draft): ScheduleSettings {
  return {
    paused: d.paused,
    talk: d.talk,
    checkins: d.checkins.map(({ _key, ...c }) => {
      const out: Partial<Checkin> & Omit<Checkin, 'id'> = { ...c };
      if (!c.id) delete out.id;
      return out as Checkin;
    }),
  };
}

export function ScheduleEditor({ sticky, onRan }: { sticky?: boolean; onRan?: (c: Checkin) => void }) {
  const q = useAsync(() => api.schedule(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirtyRef = useRef(false);
  const dirty = draft !== null && JSON.stringify(draft) !== base;
  dirtyRef.current = dirty;

  useEffect(() => {
    if (q.data && !dirtyRef.current) {
      const d = toDraft(q.data);
      setDraft(d);
      setBase(JSON.stringify(d));
    }
  }, [q.data]);

  const view: ScheduleView | null = q.data;
  const patch = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const patchRow = (key: string, p: Partial<Row>) => setDraft((d) => (d ? { ...d, checkins: d.checkins.map((c) => (c._key === key ? { ...c, ...p } : c)) } : d));

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setMsg(null);
    try {
      const next = await api.saveSchedule(toBody(draft));
      q.setData(next);
      const d = toDraft(next);
      setDraft(d);
      setBase(JSON.stringify(d));
      setMsg({ ok: true, text: 'Saved.' });
      bumpSchedule();
      void refreshRuns();
    } catch (e) {
      // The edits stay on screen so nothing is lost.
      setMsg({ ok: false, text: `Not saved. Your changes are still here. ${errorMessage(e)}` });
    } finally {
      setSaving(false);
    }
  };

  const addCheckin = () => {
    const c: Row = { _key: `new${keySeed++}`, id: '', name: 'New check-in', kind: 'talk', enabled: true, time: '20:00', days: [0, 1, 2, 3, 4, 5, 6], focus: '', notify: true };
    setDraft((d) => (d ? { ...d, checkins: [...d.checkins, c] } : d));
  };

  const runNow = async (c: Row) => {
    try {
      await api.runCheckin(c.id);
      await refreshRuns();
      notify('ok', `${c.name} is ready now.`);
      onRan?.(c);
    } catch (e) {
      notify('error', `Could not start ${c.name}. ${errorMessage(e)}`);
    }
  };

  if (q.loading && !draft) return <Loading what="Loading the schedule" />;
  if (q.error && !draft) return <ErrorBox message={q.error} onRetry={q.reload} />;
  if (!draft || !view) return null;

  return (
    <div className="schedule" data-testid="schedule">
      <section className="s-card">
        <div className="s-row">
          <div className="s-text">
            <strong>Pause everything</strong>
            <span className="muted small-text">While on, nothing comes due and nothing is sent.</span>
          </div>
          <Switch checked={draft.paused} onChange={(v) => patch({ paused: v })} label="Pause everything" />
        </div>
        <p className="muted small-text clock-note" data-testid="clock-note">
          Times use the clock of the computer Sidera runs on ({view.timezone}). It is {view.now} there now.
        </p>
      </section>

      <h3 className="sub">Check-ins</h3>
      {draft.checkins.length === 0 && <p className="muted">No check-ins yet.</p>}
      {draft.checkins.map((c) => (
        <CheckinCard key={c._key} c={c} paused={draft.paused} onChange={(p) => patchRow(c._key, p)} onDelete={() => patch({ checkins: draft.checkins.filter((x) => x._key !== c._key) })} onRun={() => void runNow(c)} />
      ))}
      <button type="button" className="btn wide" data-testid="add-checkin" onClick={addCheckin}>
        Add check-in
      </button>

      <h3 className="sub">Talking</h3>
      <section className="s-card">
        <div className="s-row">
          <div className="s-text">
            <strong>Write changes straight away (each can be undone)</strong>
            <span className="muted small-text">{draft.talk.autoApply ? 'The AI writes what you tell it into the graph as you talk, and each change has an Undo.' : 'When this is off, changes wait for your review before anything is written.'}</span>
          </div>
          <Switch checked={draft.talk.autoApply} onChange={(v) => patch({ talk: { ...draft.talk, autoApply: v } })} label="Write changes straight away" />
        </div>
        <label className="s-field">
          <span className="lbl">Things to keep in mind when we talk</span>
          <textarea rows={3} value={draft.talk.about} placeholder="For example: I am training for a 10k. Do not ask about work on weekends." onChange={(e) => patch({ talk: { ...draft.talk, about: e.target.value } })} />
        </label>
      </section>

      <Notifications view={view} reload={q.reload} />

      <div className={`s-save ${sticky ? 'sticky' : ''}`} data-testid="schedule-save-bar">
        <span className={`s-status ${msg ? (msg.ok ? 'ok' : 'bad') : ''}`} role="status" data-testid="schedule-status">
          {msg ? msg.text : dirty ? 'Unsaved changes' : 'All changes saved'}
        </span>
        <button type="button" className="btn" disabled={!dirty || saving} onClick={() => { const d = toDraft(JSON.parse(base) as ScheduleSettings); setDraft(d); setMsg(null); }}>
          Revert
        </button>
        <button type="button" className="btn primary" data-testid="schedule-save" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

function CheckinCard({ c, paused, onChange, onDelete, onRun }: { c: Row; paused: boolean; onChange: (p: Partial<Row>) => void; onDelete: () => void; onRun: () => void }) {
  const toggleDay = (d: number) => onChange({ days: c.days.includes(d) ? c.days.filter((x) => x !== d) : [...c.days, d].sort() });
  return (
    <section className={`s-card checkin ${c.enabled && !paused ? '' : 'off'}`} data-testid="checkin">
      <div className="s-row">
        <input className="checkin-name" aria-label="Check-in name" value={c.name} onChange={(e) => onChange({ name: e.target.value })} />
        <Switch checked={c.enabled} onChange={(v) => onChange({ enabled: v })} label={`${c.name} on or off`} />
      </div>
      <div className="s-grid">
        <label className="s-field">
          <span className="lbl">Time</span>
          <input type="time" aria-label={`${c.name} time`} value={c.time} onChange={(e) => onChange({ time: e.target.value })} />
        </label>
        <div className="s-field">
          <span className="lbl">Kind</span>
          <div className="seg stretch" role="group" aria-label="Kind">
            <button type="button" aria-pressed={c.kind === 'talk'} onClick={() => onChange({ kind: 'talk' })}>
              Talk
            </button>
            <button type="button" aria-pressed={c.kind === 'digest'} onClick={() => onChange({ kind: 'digest' })}>
              Digest
            </button>
          </div>
        </div>
      </div>
      <div className="s-field">
        <span className="lbl">Days</span>
        <div className="days" role="group" aria-label="Days">
          {DAYS.map((l, d) => (
            <button key={d} type="button" className={`day ${c.days.includes(d) ? 'on' : ''}`} aria-pressed={c.days.includes(d)} aria-label={DAY_NAMES[d]} onClick={() => toggleDay(d)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {c.kind === 'talk' && (
        <label className="s-field">
          <span className="lbl">What to talk about</span>
          <textarea rows={2} value={c.focus} placeholder="For example: how the day went, and what is planned for tomorrow" onChange={(e) => onChange({ focus: e.target.value })} />
        </label>
      )}
      <div className="s-row">
        <div className="s-text">
          <strong>Notify me</strong>
        </div>
        <Switch checked={c.notify} onChange={(v) => onChange({ notify: v })} label={`${c.name} notify me`} />
      </div>
      <div className="card-actions">
        <button type="button" className="btn danger" onClick={onDelete}>
          Delete
        </button>
        <span className="grow" />
        <button type="button" className="btn" disabled={!c.id} title={!c.id ? 'Save first' : undefined} onClick={onRun}>
          Run now
        </button>
      </div>
    </section>
  );
}

function Notifications({ view, reload }: { view: ScheduleView; reload: () => void }) {
  const supported = pushSupported();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mine = thisDeviceId();
  const enabledHere = !!mine && view.devices.some((d) => d.id === mine);

  const turnOn = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await enableNotifications();
      setMsg({ ok: true, text: 'Notifications are on for this device.' });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.pushTest();
      setMsg({ ok: r.failed === 0 && r.sent > 0, text: `Sent to ${r.sent} ${r.sent === 1 ? 'device' : 'devices'}${r.failed ? `, ${r.failed} failed` : ''}.` });
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 className="sub">Notifications</h3>
      <section className="s-card" data-testid="notifications">
        {!supported ? (
          <p data-testid="push-unsupported">Notifications and installing the app need the https address of Sidera, not the plain http one. Open Sidera from its https name, in a browser that supports notifications.</p>
        ) : (
          <>
            {!enabledHere && (
              <button type="button" className="btn primary wide" data-testid="push-enable" disabled={busy} onClick={() => void turnOn()}>
                Turn on notifications on this device
              </button>
            )}
            {enabledHere && <p className="muted">This device gets a notification when a check-in is ready.</p>}
            {view.devices.length > 0 && (
              <button type="button" className="btn wide" data-testid="push-test" disabled={busy} onClick={() => void test()}>
                Send a test
              </button>
            )}
          </>
        )}
        {msg && (
          <div className={`state ${msg.ok ? 'ok' : 'error'}`} role="status" data-testid="push-msg">
            {msg.text}
          </div>
        )}
        {view.devices.length > 0 && (
          <ul className="rows devices" data-testid="devices">
            {view.devices.map((d) => (
              <li key={d.id} className="device">
                <span className="device-name">
                  {d.label}
                  {d.id === mine && <span className="badge accepted">this device</span>}
                </span>
                <button
                  type="button"
                  className="btn small"
                  aria-label={`Remove ${d.label}`}
                  onClick={async () => {
                    try {
                      await disableNotifications(d);
                      reload();
                    } catch (e) {
                      setMsg({ ok: false, text: `Could not remove it. ${errorMessage(e)}` });
                    }
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
