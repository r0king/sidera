// Sits above the whole app. With a password set it shows a sign-in screen instead of the app, and brings
// it back if the server later says the session ended. When the server cannot be reached it lets the app
// through, so its own "can't reach Sidera" banner shows.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { AuthStatus } from '../../shared/types.ts';
import { api, errorMessage, onLocked } from './api.ts';

type State = { kind: 'checking' } | { kind: 'open' } | { kind: 'locked'; minPassword: number };

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'checking' });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let live = true;
    api.authStatus().then(
      (s: AuthStatus) => live && setState(s.enabled && !s.authed ? { kind: 'locked', minPassword: s.minPassword } : { kind: 'open' }),
      () => live && setState({ kind: 'open' }),
    );
    return () => {
      live = false;
    };
  }, [generation]);

  useEffect(() => onLocked(() => setState((s) => (s.kind === 'open' ? { kind: 'locked', minPassword: 10 } : s))), []);

  if (state.kind === 'checking') return <div className="login-wait" aria-busy="true" />;
  if (state.kind === 'locked') return <LoginScreen onDone={() => { setState({ kind: 'checking' }); setGeneration((g) => g + 1); }} />;
  // A new key after each sign-in starts the app afresh, so nothing from before the lock lingers.
  return <div key={generation} className="auth-root">{children}</div>;
}

function LoginScreen({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.login(password);
      onDone();
    } catch (x) {
      setErr(errorMessage(x));
      setBusy(false);
      setPassword('');
    }
  };

  return (
    <main className="login" data-testid="login">
      <form className="login-card" onSubmit={(e) => void submit(e)}>
        <svg viewBox="0 0 32 32" width="44" height="44" aria-hidden="true">
          <path d="M6 23 14 9l11 11" fill="none" stroke="#8d97b0" strokeWidth="1.3" />
          <circle cx="6" cy="23" r="3" fill="#78b7ff" />
          <circle cx="14" cy="9" r="2.8" fill="#f2cf72" />
          <circle cx="25" cy="20" r="2.3" fill="#63d2c6" />
        </svg>
        <h1>Sidera</h1>
        <p className="muted">Enter your password to open your graph.</p>
        <label className="sr-only" htmlFor="login-password">
          Password
        </label>
        <input
          id="login-password"
          type="password"
          autoComplete="current-password"
          autoFocus
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          data-testid="login-password"
        />
        {err && (
          <div className="error-text" role="alert" data-testid="login-error">
            {err}
          </div>
        )}
        <button type="submit" className="btn primary wide" disabled={busy || !password} data-testid="login-submit">
          {busy ? 'Checking…' : 'Unlock'}
        </button>
      </form>
    </main>
  );
}
