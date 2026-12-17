// Meaning search (embeddings) settings: pick the local model or an OpenAI-compatible endpoint.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { EmbedSettings, EmbedSettingsView } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { notify } from './store.ts';
import { ErrorBox, Loading, useAsync } from './ui.tsx';

interface Draft extends EmbedSettings {
  _options: string;
}

function toDraft(v: EmbedSettingsView): Draft {
  return {
    provider: v.provider,
    model: v.model,
    dims: v.dims,
    baseURL: v.baseURL ?? '',
    keyEnv: v.keyEnv ?? '',
    options: v.options,
    _options: v.options ? JSON.stringify(v.options, null, 2) : '',
  };
}

function toDraftFromConfig(c: EmbedSettings): Draft {
  return {
    provider: c.provider,
    model: c.model,
    dims: c.dims,
    baseURL: c.baseURL ?? '',
    keyEnv: c.keyEnv ?? '',
    options: c.options,
    _options: c.options ? JSON.stringify(c.options, null, 2) : '',
  };
}

function snapshot(d: Draft): string {
  return JSON.stringify({
    provider: d.provider,
    model: d.model,
    dims: d.dims,
    baseURL: d.baseURL ?? '',
    keyEnv: d.keyEnv ?? '',
    _options: d._options,
  });
}

export function EmbedBox() {
  const q = useAsync(() => api.embedSettings(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [key, setKey] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);
  const [keyState, setKeyState] = useState<Record<string, boolean>>({});

  const dirtyRef = useRef(false);
  const dirty = draft !== null && snapshot(draft) !== base;
  dirtyRef.current = dirty;

  useEffect(() => {
    if (q.data && !dirtyRef.current) {
      const d = toDraft(q.data);
      setDraft(d);
      setBase(snapshot(d));
    }
  }, [q.data]);

  const optionsBad = useMemo(() => {
    if (!draft?._options.trim()) return false;
    try {
      const v: unknown = JSON.parse(draft._options);
      return !v || typeof v !== 'object' || Array.isArray(v);
    } catch {
      return true;
    }
  }, [draft?._options]);

  const view = q.data;
  const info = view?.providers.find((p) => p.name === draft?.provider);
  const showEndpoint = Boolean(info?.needsBaseURL || draft?.baseURL?.trim() || draft?.keyEnv?.trim());
  const hasKey = draft?.keyEnv?.trim()
    ? keyState[draft.keyEnv.trim()] ?? (draft.keyEnv.trim() === view?.keyEnv ? view.hasKey : false)
    : false;
  const vectorChanged =
    view && draft && (draft.provider !== view.provider || draft.model.trim() !== view.model || draft.dims !== view.dims);

  const parseBody = (): EmbedSettings | null => {
    if (!draft) return null;
    setErr(null);
    let options: Record<string, unknown> | undefined;
    if (draft._options.trim()) {
      try {
        const parsed: unknown = JSON.parse(draft._options);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('must be a JSON object');
        options = parsed as Record<string, unknown>;
      } catch (e) {
        setErr(`Search options are not valid JSON: ${errorMessage(e)}`);
        return null;
      }
    }
    return {
      provider: draft.provider,
      model: draft.model.trim(),
      dims: Number(draft.dims),
      ...(draft.baseURL?.trim() ? { baseURL: draft.baseURL.trim() } : {}),
      ...(draft.keyEnv?.trim() ? { keyEnv: draft.keyEnv.trim() } : {}),
      ...(options && Object.keys(options).length ? { options } : {}),
    };
  };

  const save = async () => {
    const body = parseBody();
    if (!body) return;
    setSaving(true);
    try {
      const next = await api.saveEmbedSettings(body);
      const d = toDraft(next);
      setDraft(d);
      setBase(snapshot(d));
      q.setData(next);
      setTest(null);
      notify('ok', 'Meaning search settings saved.');
    } catch (e) {
      setErr(`Not saved. ${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    const body = parseBody();
    if (!body) return;
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testEmbedder(body));
    } catch (e) {
      setTest({ ok: false, message: errorMessage(e) });
    } finally {
      setTesting(false);
    }
  };

  const saveKey = async (value: string) => {
    const envName = draft?.keyEnv?.trim();
    if (!envName) return;
    setKeyBusy(true);
    setKeyMsg(null);
    try {
      await api.saveKey(envName, value);
      setKey('');
      setKeyState((k) => ({ ...k, [envName]: value !== '' }));
      setKeyMsg(value ? 'Key saved.' : 'Key removed.');
    } catch (e) {
      setKeyMsg(`Not saved. ${errorMessage(e)}`);
    } finally {
      setKeyBusy(false);
    }
  };

  return (
    <div className="stack" data-testid="embed-section">
      <h3 className="sub">Meaning search</h3>
      <p className="muted small-text">
        Turns titles, notes and log entries into vectors for meaning search and duplicate-note matching. By default a small model runs privately on this machine.
      </p>
      {q.loading && !draft && <Loading what="Loading search settings" />}
      {q.error && <ErrorBox message={q.error} onRetry={q.reload} />}
      {draft && view && (
        <fieldset className="profile" data-testid="embed-settings">
          <legend>Search embeddings</legend>
          <div className="row">
            <select
              aria-label="Search preset"
              data-testid="embed-preset"
              defaultValue=""
              onChange={(e) => {
                const preset = view.presets.find((p) => p.name === e.target.value);
                if (!preset) return;
                setDraft(toDraftFromConfig(preset.config));
                setTest(null);
                setErr(null);
                e.target.value = '';
              }}
            >
              <option value="">Choose a preset…</option>
              {view.presets.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid2">
            <label>
              Provider
              <select
                data-testid="embed-provider"
                value={draft.provider}
                onChange={(e) => {
                  const next = e.target.value;
                  setDraft((d) => (d ? { ...d, provider: next } : d));
                  setTest(null);
                }}
              >
                {view.providers.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Vector size
              <input
                type="number"
                min={1}
                max={16384}
                data-testid="embed-dims"
                value={draft.dims}
                onChange={(e) => setDraft({ ...draft, dims: Number(e.target.value) })}
              />
            </label>
            <label className="span2">
              Model
              <input
                data-testid="embed-model"
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                placeholder={draft.provider === 'local' ? 'Xenova/all-MiniLM-L6-v2' : 'text-embedding-3-small'}
                disabled={info ? !info.needsModel : false}
              />
            </label>
            {showEndpoint && (
              <>
                <label className="span2">
                  Base URL <small className="muted">(for example http://localhost:11434/v1 or https://api.openai.com/v1)</small>
                  <input
                    data-testid="embed-baseurl"
                    value={draft.baseURL ?? ''}
                    onChange={(e) => setDraft({ ...draft, baseURL: e.target.value })}
                    placeholder="http://localhost:11434/v1"
                  />
                </label>
                <label className="span2">
                  Key variable name <small className="muted">(optional; name in .env, not the key)</small>
                  <input
                    data-testid="embed-keyenv"
                    value={draft.keyEnv ?? ''}
                    onChange={(e) => setDraft({ ...draft, keyEnv: e.target.value })}
                    placeholder="OPENAI_API_KEY"
                  />
                </label>
              </>
            )}
          </div>

          {info?.hint && <div className="muted small-text">{info.hint}</div>}

          {showEndpoint && draft.keyEnv?.trim() && (
            <div className="keybox">
              <label htmlFor="embed-api-key">
                API key <span className={`badge ${hasKey ? 'accepted' : 'discarded'}`}>{hasKey ? 'Key saved' : 'No key saved'}</span>
              </label>
              <div className="row">
                <input
                  id="embed-api-key"
                  type="password"
                  autoComplete="new-password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={hasKey ? 'Paste a new key to replace it' : 'Paste the key'}
                />
                <button type="button" className="btn" disabled={!key || keyBusy} onClick={() => void saveKey(key)}>
                  Save key
                </button>
                {hasKey && (
                  <button type="button" className="btn" disabled={keyBusy} onClick={() => void saveKey('')}>
                    Remove
                  </button>
                )}
              </div>
              <div className="muted small-text" role="status">
                {keyMsg ?? 'The key is written to .env and is never shown again.'}
              </div>
            </div>
          )}

          <details>
            <summary className="muted small-text">Advanced options (JSON)</summary>
            <label className="stack" style={{ marginTop: 8 }}>
              <span className="muted small-text">Passed to the provider, for example {"{\"dimensions\": 384}"}.</span>
              <textarea
                rows={2}
                value={draft._options}
                onChange={(e) => setDraft({ ...draft, _options: e.target.value })}
                aria-invalid={optionsBad}
                spellCheck={false}
              />
              {optionsBad && <span className="error-text">This is not a valid JSON object.</span>}
            </label>
          </details>

          {vectorChanged && (
            <div className="muted small-text">
              Saving a new model or vector size clears old meaning vectors; edited notes get new ones right away.
            </div>
          )}

          {err && (
            <div className="state error" role="alert">
              {err}
            </div>
          )}

          {test && (
            <div className={`state ${test.ok ? 'ok' : 'error'}`} data-testid="embed-test-result" role="status">
              {test.ok ? 'Works. ' : 'Failed. '}
              {test.message}
            </div>
          )}

          <div className="row">
            <button type="button" className="btn" data-testid="embed-test" disabled={testing || optionsBad} onClick={() => void runTest()}>
              {testing ? 'Testing…' : 'Test'}
            </button>
            <span className="grow" />
            {dirty && (
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => {
                  setDraft(toDraft(view));
                  setErr(null);
                  setTest(null);
                }}
              >
                Revert
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              data-testid="embed-save"
              disabled={!dirty || saving || optionsBad}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save search'}
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
