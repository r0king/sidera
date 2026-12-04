// More > Security: the password, and the API tokens other programs (MCP clients, scripts) use.
import { useEffect, useState, type FormEvent } from 'react';
import type { AuthStatus, TokenScope, TokenView } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { notify } from './store.ts';
import { timeAgo } from './ui.tsx';

type Form = null | 'set' | 'change' | 'remove';

export function SecurityCard() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [tokens, setTokens] = useState<TokenView[]>([]);
  const [form, setForm] = useState<Form>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    try {
      const s = await api.authStatus();
      setStatus(s);
      setTokens(s.authed ? await api.tokens() : []);
    } catch {
      setStatus(null);
    }
  };
  useEffect(() => {
    void reload();
  }, []);
  if (!status) return null;

  const close = () => {
    setForm(null);
    setCurrent('');
    setNext('');
    setAgain('');
    setErr(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (form !== 'remove' && next !== again) return setErr('The two passwords do not match.');
    setBusy(true);
    try {
      if (form === 'remove') {
        await api.removePassword(current);
        notify('ok', 'Sign-in is off. Anyone who can reach Sidera can use it.');
      } else {
        await api.setPassword(next, form === 'change' ? current : undefined);
        notify('ok', form === 'set' ? 'Password set. Other devices must sign in now.' : 'Password changed. Other devices are signed out.');
      }
      close();
      await reload();
    } catch (x) {
      setErr(errorMessage(x));
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    await api.logout().catch(() => undefined);
    location.reload();
  };
  const everywhere = async () => {
    try {
      await api.signOutEverywhere();
      notify('ok', 'Every other device is signed out.');
    } catch (x) {
      notify('error', errorMessage(x));
    }
  };

  return (
    <>
      <section className={`s-card security-card ${status.enabled ? '' : 'warn'}`} data-testid="security-card">
        <div className="s-text">
          <strong>{status.enabled ? 'Password is on' : 'No password yet'}</strong>
          <span className="muted small-text">
            {status.enabled
              ? `This device stays signed in for ${status.sessionDays} days.`
              : 'Anyone who can reach Sidera on your Tailscale network can read and change your graph. Set a password to lock it.'}
          </span>
        </div>
        {form === null && (
          <div className="card-actions wrap">
            {!status.enabled && (
              <button type="button" className="btn primary" data-testid="sec-set" onClick={() => setForm('set')}>
                Set a password
              </button>
            )}
            {status.enabled && (
              <>
                <button type="button" className="btn" data-testid="sec-change" onClick={() => setForm('change')}>
                  Change password
                </button>
                <button type="button" className="btn quiet" data-testid="sec-everywhere" onClick={() => void everywhere()}>
                  Sign out other devices
                </button>
                <button type="button" className="btn quiet" data-testid="sec-signout" onClick={() => void leave()}>
                  Sign out
                </button>
                <button type="button" className="btn danger-quiet" data-testid="sec-remove" onClick={() => setForm('remove')}>
                  Turn off
                </button>
              </>
            )}
          </div>
        )}
        {form !== null && (
          <form className="sec-form" onSubmit={(e) => void submit(e)} data-testid="sec-form">
            {form !== 'set' && (
              <input type="password" autoComplete="current-password" placeholder="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} aria-label="Current password" data-testid="sec-current" />
            )}
            {form !== 'remove' && (
              <>
                <input type="password" autoComplete="new-password" placeholder={`New password (at least ${status.minPassword} characters)`} value={next} onChange={(e) => setNext(e.target.value)} aria-label="New password" data-testid="sec-new" />
                <input type="password" autoComplete="new-password" placeholder="New password again" value={again} onChange={(e) => setAgain(e.target.value)} aria-label="New password again" data-testid="sec-again" />
              </>
            )}
            {err && (
              <div className="error-text" role="alert">
                {err}
              </div>
            )}
            <div className="card-actions">
              <button type="button" className="btn quiet" onClick={close}>
                Cancel
              </button>
              <button type="submit" className={`btn ${form === 'remove' ? 'danger-quiet' : 'primary'}`} disabled={busy} data-testid="sec-save">
                {busy ? 'Saving…' : form === 'remove' ? 'Turn sign-in off' : 'Save password'}
              </button>
            </div>
          </form>
        )}
      </section>
      <TokensCard tokens={tokens} reload={reload} signedIn={status.authed} />
    </>
  );
}

function TokensCard({ tokens, reload, signedIn }: { tokens: TokenView[]; reload: () => Promise<void>; signedIn: boolean }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<TokenScope>('read');
  const [made, setMade] = useState<{ token: string; name: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!signedIn) return null;
  const url = `${location.origin}/mcp`;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createToken(name, scope);
      setMade({ token: r.token, name: r.view.name });
      setAdding(false);
      setName('');
      await reload();
    } catch (x) {
      setErr(errorMessage(x));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify('error', 'Could not copy. Select the text and copy it by hand.');
    }
  };

  return (
    <section className="s-card tokens-card" data-testid="tokens-card">
      <div className="s-text">
        <strong>Connect other tools</strong>
        <span className="muted small-text">
          Give Claude Code, Claude Desktop or a script its own key to read your graph over MCP. Each key can be removed here at any time.
        </span>
      </div>

      {made && (
        <div className="token-made" data-testid="token-made">
          <p>
            Key for <strong>{made.name}</strong>. Copy it now: it is not shown again.
          </p>
          <code className="token-value" data-testid="token-value">
            {made.token}
          </code>
          <div className="card-actions wrap">
            <button type="button" className="btn primary" onClick={() => void copy(made.token)}>
              {copied ? 'Copied' : 'Copy key'}
            </button>
            <button type="button" className="btn quiet" onClick={() => void copy(`claude mcp add --transport http sidera ${url} --header "Authorization: Bearer ${made.token}"`)}>
              Copy Claude Code command
            </button>
            <button type="button" className="btn quiet" onClick={() => setMade(null)}>
              Done
            </button>
          </div>
          <p className="muted small-text">
            Address: <code>{url}</code>
          </p>
        </div>
      )}

      {tokens.length > 0 && (
        <ul className="token-list">
          {tokens.map((t) => (
            <li key={t.id} data-testid="token-row">
              <div className="t-main">
                <strong>{t.name}</strong>
                <span className="muted small-text">
                  {t.scope === 'write' ? 'Read and propose' : 'Read only'} · {t.lastUsedAt ? `used ${timeAgo(t.lastUsedAt)}` : 'never used'}
                </span>
              </div>
              <button
                type="button"
                className="btn danger-quiet small"
                aria-label={`Remove ${t.name}`}
                onClick={async () => {
                  try {
                    await api.revokeToken(t.id);
                    await reload();
                  } catch (x) {
                    notify('error', errorMessage(x));
                  }
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <form className="sec-form" onSubmit={(e) => void create(e)}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, such as Claude Code on my laptop" aria-label="Name" maxLength={60} autoFocus data-testid="token-name" />
          <select value={scope} onChange={(e) => setScope(e.target.value as TokenScope)} aria-label="What it may do" data-testid="token-scope">
            <option value="read">Read only</option>
            <option value="write">Read, and send proposals to my Inbox</option>
          </select>
          <p className="muted small-text">Nothing is ever written without you accepting it in the Inbox, even with the second choice. Private nodes stay hidden from it, like from Claude.</p>
          {err && (
            <div className="error-text" role="alert">
              {err}
            </div>
          )}
          <div className="card-actions">
            <button type="button" className="btn quiet" onClick={() => { setAdding(false); setErr(null); }}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={busy || !name.trim()} data-testid="token-create">
              {busy ? 'Making…' : 'Make key'}
            </button>
          </div>
        </form>
      ) : (
        <div className="card-actions">
          <button type="button" className="btn" data-testid="token-add" onClick={() => { setAdding(true); setMade(null); }}>
            Make a key
          </button>
        </div>
      )}
    </section>
  );
}
