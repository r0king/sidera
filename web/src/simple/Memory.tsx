// The memory section in the Graph tab: standing notes the AI keeps in mind in every talk.
import { useState } from 'react';
import type { MemoryNote } from '../../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { notify } from '../store.ts';
import { useAsync } from '../ui.tsx';
import { Icon, PATHS } from './parts.tsx';

export function MemorySection() {
  const [open, setOpen] = useState(false);
  const q = useAsync(() => api.memory(), []);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const notes: MemoryNote[] = q.data ?? [];

  const add = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      await api.addMemory(text);
      setDraft('');
      q.reload();
    } catch (e) {
      notify('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api.deleteMemory(id);
      q.reload();
    } catch (e) {
      notify('error', errorMessage(e));
    }
  };

  return (
    <section className={`graph-memory ${open ? 'open' : ''}`} data-testid="memory-section">
      <button type="button" className="gm-head" aria-expanded={open} data-testid="memory-toggle" onClick={() => setOpen((v) => !v)}>
        <span className="gm-title">
          <Icon d={PATHS.memory} size={20} />
          Memory
        </span>
        {notes.length > 0 && <span className="gm-count" data-testid="memory-count">{notes.length}</span>}
        <span className="gm-chev" aria-hidden="true">
          <Icon d={PATHS.chevron} size={16} />
        </span>
      </button>
      {open && (
        <div className="gm-body">
          <p className="muted small-text">Standing notes Sidera keeps in mind in every talk. Ask it to remember something and it is added here.</p>
          <form
            className="gm-form"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <input
              aria-label="New memory note"
              data-testid="memory-input"
              placeholder="Something to remember, e.g. do not ask about work on weekends"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={280}
            />
            <button type="submit" className="btn primary" data-testid="memory-add" disabled={!draft.trim() || busy}>
              {busy ? 'Adding…' : 'Add'}
            </button>
          </form>
          {q.error && <div className="state error">{q.error}</div>}
          {q.loading && !q.data && <p className="muted small-text">Loading…</p>}
          {q.data && notes.length === 0 && <p className="muted small-text">Nothing yet. Sidera will remember what you ask it to.</p>}
          <ul className="gm-list">
            {notes.map((n) => (
              <li key={n.id} className="gm-note" data-testid="memory-note">
                <p>{n.text}</p>
                <button type="button" className="icon-btn gm-del" aria-label={`Forget ${n.text}`} data-testid="memory-delete" onClick={() => void remove(n.id)}>
                  <Icon d={PATHS.close} size={18} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
