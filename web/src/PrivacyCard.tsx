// "Claude sees everything": one switch that lifts every private mark for the AI, without removing the marks.
import { useEffect, useState } from 'react';
import { api, errorMessage } from './api.ts';
import { notify } from './store.ts';
import { Switch } from './simple/parts.tsx';

export function PrivacyCard() {
  const [state, setState] = useState<{ aiSeesAll: boolean; hiddenFromAi: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.privacy().then(setState, () => setState(null));
  }, []);
  if (!state) return null;
  const set = async (v: boolean) => {
    setBusy(true);
    try {
      setState(await api.setPrivacy(v));
      notify('ok', v ? 'Claude now sees everything, private marks included.' : 'Private marks are back in force.');
    } catch (e) {
      notify('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const n = state.hiddenFromAi;
  return (
    <section className={`s-card privacy-card ${state.aiSeesAll ? 'open' : ''}`} data-testid="privacy-card">
      <div className="aud-row">
        <div className="aud-text">
          <span className="aud-label">Claude sees everything</span>
          <span className="aud-hint">
            {n === 0 ? 'Nothing is marked private yet.' : `${n} ${n === 1 ? 'node is' : 'nodes are'} marked private.`}
          </span>
        </div>
        <Switch checked={state.aiSeesAll} disabled={busy} label="Claude sees everything" onChange={(v) => void set(v)} />
      </div>
      <p className="aud-line">
        {state.aiSeesAll
          ? 'On: private marks are ignored and Claude reads every node in full. The marks are kept, so turning this off restores them.'
          : 'Off: nodes you marked private stay hidden from Claude. Turn on to send everything.'}
      </p>
    </section>
  );
}
