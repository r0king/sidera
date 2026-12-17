// Settings: AI profiles, keys (write-only), which profile does which job, limits, backup.
import { useEffect, useMemo, useState } from 'react';
import type { AiApiStyle, AiProfile, AiProfileView, AiSettings, AiSettingsView } from '../../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { notify } from '../store.ts';
import { EmbedBox } from '../EmbedBox.tsx';
import { ExportBox } from '../ExportBox.tsx';
import { ScheduleEditor } from '../simple/Schedule.tsx';
import { ErrorBox, Loading, PanelHeader, useAsync } from '../ui.tsx';

type JobKey = keyof AiSettings['use'];
const JOBS: { key: JobKey; label: string }[] = [
  { key: 'ingest', label: 'Reading pasted text (ingest)' },
  { key: 'ask', label: 'Answering questions (ask)' },
  { key: 'capture', label: 'Quick capture' },
  { key: 'digest', label: 'Weekly summary (digest)' },
];
const LIMITS: { key: keyof AiSettings['limits']; label: string; hint: string }[] = [
  { key: 'maxSteps', label: 'Steps per request', hint: 'How many times the AI may use its tools for one request.' },
  { key: 'maxOutputTokens', label: 'Output tokens', hint: 'The most it may write back in one step.' },
  { key: 'chunkChars', label: 'Characters per piece', hint: 'Long texts are read in pieces of this size. Smaller pieces are read more closely and cost more.' },
  { key: 'secondLooks', label: 'Second looks', hint: 'How many times the AI re-checks each piece for things it missed. 0 turns it off.' },
  { key: 'queryTimeoutMs', label: 'Query timeout (ms)', hint: 'A graph query stops after this long.' },
  { key: 'queryMaxRows', label: 'Query rows', hint: 'A graph query returns at most this many rows.' },
];
const API_STYLES: { value: AiApiStyle; label: string }[] = [
  { value: 'messages', label: 'Anthropic Messages' },
  { value: 'responses', label: 'OpenAI Responses' },
  { value: 'chat-completions', label: 'OpenAI Chat Completions (also local servers)' },
];

interface DraftProfile extends AiProfile {
  _options: string;
  _hadName: string | null;
}
interface Draft {
  profiles: DraftProfile[];
  use: AiSettings['use'];
  limits: AiSettings['limits'];
}

function toDraft(v: AiSettingsView): Draft {
  return {
    profiles: v.profiles.map((p) => ({ ...strip(p), _options: p.options ? JSON.stringify(p.options, null, 2) : '', _hadName: p.name })),
    use: { ...v.use },
    limits: { ...v.limits },
  };
}
function strip(p: AiProfileView | AiProfile): AiProfile {
  const { name, provider, api, model, baseURL, keyEnv, options } = p;
  return { name, provider, api, model, baseURL, keyEnv, options };
}
function snapshot(d: Draft): string {
  return JSON.stringify(d);
}

export function Settings({ schedule = true }: { schedule?: boolean }) {
  const q = useAsync(() => api.aiSettings(), []);
  const presets = useAsync(() => api.presets(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [keyState, setKeyState] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (q.data) {
      const d = toDraft(q.data);
      setDraft(d);
      setBase(snapshot(d));
      setKeyState({});
    }
  }, [q.data]);

  const dirty = draft !== null && snapshot(draft) !== base;
  const saved = q.data;

  const save = async () => {
    if (!draft) return;
    setErr(null);
    const profiles: AiProfile[] = [];
    for (const p of draft.profiles) {
      let options: Record<string, unknown> | undefined;
      if (p._options.trim()) {
        try {
          const parsed: unknown = JSON.parse(p._options);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('must be a JSON object');
          options = parsed as Record<string, unknown>;
        } catch (e) {
          setErr(`The options of profile "${p.name || '(unnamed)'}" are not valid JSON: ${errorMessage(e)}`);
          return;
        }
      }
      if (!p.name.trim()) {
        setErr('Every profile needs a name.');
        return;
      }
      profiles.push({ name: p.name.trim(), provider: p.provider.trim(), api: p.api, model: p.model.trim(), baseURL: p.baseURL?.trim() || undefined, keyEnv: p.keyEnv?.trim() || undefined, options });
    }
    if (new Set(profiles.map((p) => p.name)).size !== profiles.length) {
      setErr('Two profiles have the same name. Names must be unique.');
      return;
    }
    setSaving(true);
    try {
      const next = await api.saveAiSettings({ profiles, use: draft.use, limits: draft.limits });
      q.setData(next);
      notify('ok', 'Settings saved.');
    } catch (e) {
      setErr(`Not saved. ${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const update = (i: number, patch: Partial<DraftProfile>) =>
    setDraft((d) => {
      if (!d) return d;
      const profiles = d.profiles.map((p, j) => (j === i ? { ...p, ...patch } : p));
      let use = d.use;
      if (patch.name !== undefined) {
        const old = d.profiles[i].name;
        use = Object.fromEntries(Object.entries(d.use).map(([k, v]) => [k, v === old ? patch.name! : v])) as Draft['use'];
      }
      return { ...d, profiles, use };
    });

  const addProfile = (preset?: AiProfile) =>
    setDraft((d) => {
      if (!d) return d;
      let name = preset?.name ?? 'new-profile';
      let n = 2;
      while (d.profiles.some((p) => p.name === name)) name = `${preset?.name ?? 'new-profile'}-${n++}`;
      const p: DraftProfile = { ...(preset ? strip(preset) : { name, provider: 'openai-compatible', api: 'chat-completions' as AiApiStyle, model: '' }), name, _options: preset?.options ? JSON.stringify(preset.options, null, 2) : '', _hadName: null };
      return { ...d, profiles: [...d.profiles, p] };
    });

  const removeProfile = (i: number) =>
    setDraft((d) => {
      if (!d) return d;
      const gone = d.profiles[i].name;
      return {
        ...d,
        profiles: d.profiles.filter((_, j) => j !== i),
        use: Object.fromEntries(Object.entries(d.use).map(([k, v]) => [k, v === gone ? '' : v])) as Draft['use'],
      };
    });

  const names = useMemo(() => draft?.profiles.map((p) => p.name).filter(Boolean) ?? [], [draft]);

  return (
    <div className="view settings">
      <PanelHeader title="Settings" />
      <p className="privacy">
        Only the text needed for a request goes to the AI provider you choose, under your own key. With a local model server, nothing leaves this machine. Searching the graph happens locally.
      </p>
      {q.loading && !draft && <Loading what="Loading settings" />}
      {q.error && <ErrorBox message={q.error} onRetry={q.reload} />}
      {draft && (
        <>
          <h3 className="sub">Which profile does which job</h3>
          <div className="jobs-grid">
            {JOBS.map((j) => (
              <label key={j.key} className="inline-field">
                <span>{j.label}</span>
                <select value={draft.use[j.key]} onChange={(e) => setDraft({ ...draft, use: { ...draft.use, [j.key]: e.target.value } })}>
                  <option value="">Not set up</option>
                  {names.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          <h3 className="sub">AI profiles</h3>
          {draft.profiles.length === 0 && <p className="muted">No profiles yet. Add one from a preset below, then give it a key.</p>}
          <div className="profile-grid">{draft.profiles.map((p, i) => (
            <ProfileCard
              key={i}
              p={p}
              view={saved?.profiles.find((s) => s.name === p._hadName) ?? null}
              dirty={dirty}
              hasKey={p.keyEnv ? keyState[p.keyEnv] ?? saved?.profiles.find((s) => s.name === p._hadName)?.hasKey ?? false : false}
              onChange={(patch) => update(i, patch)}
              onRemove={() => removeProfile(i)}
              onKey={(has) => p.keyEnv && setKeyState((k) => ({ ...k, [p.keyEnv!]: has }))}
            />
          ))}</div>
          <div className="row">
            <select aria-label="Preset" id="preset" defaultValue="">
              <option value="">Add from a preset…</option>
              {(presets.data ?? []).map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} ({p.model || p.provider})
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const sel = document.getElementById('preset') as HTMLSelectElement | null;
                const preset = presets.data?.find((p) => p.name === sel?.value);
                addProfile(preset);
                if (sel) sel.value = '';
              }}
            >
              Add profile
            </button>
          </div>
          {presets.error && <div className="muted small-text">Presets could not be loaded: {presets.error}</div>}

          <h3 className="sub">Limits</h3>
          <div className="limits-grid">
            {LIMITS.map((l) => (
              <label key={l.key} className="inline-field" title={l.hint}>
                <span>
                  {l.label}
                  <small className="muted"> {l.hint}</small>
                </span>
                <input
                  type="number"
                  min={l.key === 'secondLooks' ? 0 : 1}
                  value={draft.limits[l.key] ?? 0}
                  onChange={(e) => setDraft({ ...draft, limits: { ...draft.limits, [l.key]: Number(e.target.value) } })}
                />
              </label>
            ))}
          </div>

          {schedule && <h3 className="sub">Schedule</h3>}
          {schedule && <ScheduleEditor />}

          <EmbedBox />
          <Backup />
          <ExportBox node={null} />
          {err && (
            <div className="state error" role="alert">
              {err}
            </div>
          )}
          <div className="sticky-actions">
            <span className="muted small-text">{dirty ? 'Unsaved changes' : 'All changes saved'}</span>
            <button type="button" className="btn" disabled={!dirty || saving} onClick={() => saved && setDraft(toDraft(saved))}>
              Revert
            </button>
            <button type="button" className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ProfileCard(props: {
  p: DraftProfile;
  view: AiProfileView | null;
  hasKey: boolean;
  dirty: boolean;
  onChange: (patch: Partial<DraftProfile>) => void;
  onRemove: () => void;
  onKey: (has: boolean) => void;
}) {
  const { p } = props;
  const [key, setKey] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const optionsBad = useMemo(() => {
    if (!p._options.trim()) return false;
    try {
      const v: unknown = JSON.parse(p._options);
      return !v || typeof v !== 'object' || Array.isArray(v);
    } catch {
      return true;
    }
  }, [p._options]);

  const saveKey = async (value: string) => {
    if (!p.keyEnv) return;
    setKeyBusy(true);
    setKeyMsg(null);
    try {
      await api.saveKey(p.keyEnv, value);
      setKey('');
      props.onKey(value !== '');
      setKeyMsg(value ? 'Key saved.' : 'Key removed.');
    } catch (e) {
      setKeyMsg(`Not saved. ${errorMessage(e)}`);
    } finally {
      setKeyBusy(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testProfile(p.name));
    } catch (e) {
      setTest({ ok: false, message: errorMessage(e) });
    } finally {
      setTesting(false);
    }
  };

  const last = test ?? (props.view?.lastTest ? { ok: props.view.lastTest.ok, message: props.view.lastTest.message } : null);
  const saved = props.view !== null;
  const id = `prof-${p._hadName ?? p.name}`;

  return (
    <fieldset className="profile" data-testid="profile">
      <legend>{p.name || 'New profile'}</legend>
      <div className="grid2">
        <label>
          Name
          <input value={p.name} onChange={(e) => props.onChange({ name: e.target.value })} />
        </label>
        <label>
          Provider
          <input list="providers" value={p.provider} onChange={(e) => props.onChange({ provider: e.target.value })} />
          <datalist id="providers">
            <option value="anthropic" />
            <option value="openai" />
            <option value="openai-compatible" />
          </datalist>
        </label>
        <label>
          API style
          <select value={p.api} onChange={(e) => props.onChange({ api: e.target.value as AiApiStyle })}>
            {API_STYLES.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Model
          <input value={p.model} onChange={(e) => props.onChange({ model: e.target.value })} />
        </label>
        <label className="span2">
          Base URL <small className="muted">(local servers and gateways only)</small>
          <input value={p.baseURL ?? ''} onChange={(e) => props.onChange({ baseURL: e.target.value })} placeholder="http://localhost:11434/v1" />
        </label>
        <label className="span2">
          Key variable name <small className="muted">(the name in .env, not the key)</small>
          <input value={p.keyEnv ?? ''} onChange={(e) => props.onChange({ keyEnv: e.target.value })} placeholder="ANTHROPIC_API_KEY" />
        </label>
        <label className="span2">
          Options <small className="muted">(JSON, passed to the provider)</small>
          <textarea rows={3} value={p._options} onChange={(e) => props.onChange({ _options: e.target.value })} aria-invalid={optionsBad} spellCheck={false} />
          {optionsBad && <span className="error-text">This is not a valid JSON object.</span>}
        </label>
      </div>

      <div className="keybox">
        <label htmlFor={id + '-key'}>
          API key <span className={`badge ${props.hasKey ? 'accepted' : 'discarded'}`}>{props.hasKey ? 'Key saved' : 'No key saved'}</span>
        </label>
        <div className="row">
          <input
            id={id + '-key'}
            type="password"
            autoComplete="new-password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={props.hasKey ? 'Paste a new key to replace it' : 'Paste the key'}
            disabled={!p.keyEnv}
          />
          <button type="button" className="btn" disabled={!key || keyBusy || !p.keyEnv} onClick={() => void saveKey(key)}>
            Save key
          </button>
          {props.hasKey && (
            <button type="button" className="btn" disabled={keyBusy} onClick={() => void saveKey('')}>
              Remove
            </button>
          )}
        </div>
        <div className="muted small-text" role="status">
          {!p.keyEnv ? 'Give the profile a key variable name first. Local servers often need no key.' : keyMsg ?? 'The key is written to .env and is never shown again.'}
        </div>
      </div>

      <div className="row">
        <button type="button" className="btn" disabled={testing || !saved || props.dirty} onClick={() => void runTest()} title={!saved || props.dirty ? 'Save the settings first' : undefined}>
          {testing ? 'Testing…' : 'Test'}
        </button>
        <span className="grow" />
        <button type="button" className="btn danger small" onClick={props.onRemove}>
          Delete profile
        </button>
      </div>
      {(!saved || props.dirty) && <div className="muted small-text">Save the settings to test this profile.</div>}
      {last && (
        <div className={`state ${last.ok ? 'ok' : 'error'}`} role="status">
          {last.ok ? 'Works. ' : 'Failed. '}
          {last.message}
        </div>
      )}
    </fieldset>
  );
}

function Backup() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="stack backup">
      <h3 className="sub">Backup</h3>
      <div className="row">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMsg(null);
            try {
              const r = await api.backup();
              setMsg({ ok: true, text: `Backed up to ${r.dir} (${r.files.length} ${r.files.length === 1 ? 'file' : 'files'}).` });
            } catch (e) {
              setMsg({ ok: false, text: `Backup failed. ${errorMessage(e)}` });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
      {msg && (
        <div className={`state ${msg.ok ? 'ok' : 'error'}`} role="status">
          {msg.text}
        </div>
      )}
    </div>
  );
}
