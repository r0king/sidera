// The due date on a task or issue: pick a day and save it, or remove it. Both are ordinary changes, so History can undo them.
import { useEffect, useState } from 'react';
import type { GraphNode, Op } from '../../shared/types.ts';
import { today } from './actions.ts';
import { DUE_KINDS, dueDay, dueWords } from './dueText.ts';

/** Shown on tasks and issues, and on anything that already has a date. */
export const takesDue = (n: GraphNode) => DUE_KINDS.includes(n.kind) || !!n.due;

export function DueField({ node, run, busy }: { node: GraphNode; run: (s: string, o: Op[]) => Promise<boolean>; busy: boolean }) {
  const saved = node.due ?? '';
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const open = node.status === null || node.status === 'active';
  // A half-typed year reads as year 2 or 20, so nothing is offered until it looks like a real one.
  const changed = draft !== saved && draft >= '1900';

  const save = (due: string | null) =>
    void run(due ? `Set "${node.title}" to be due ${dueDay(due, today())}` : `Removed the due date of "${node.title}"`, [
      { op: 'updateNode', id: node.id, patch: { due } },
    ]);

  return (
    <div className="due-field" data-testid="due-field">
      <label>
        Due date
        <input
          type="date"
          data-testid="due-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && changed && !busy) save(draft);
          }}
        />
      </label>
      {changed ? (
        <button type="button" className="btn small primary" data-testid="due-save" disabled={busy} onClick={() => save(draft)}>
          Save date
        </button>
      ) : (
        saved && (
          <>
            {open && <span className={`due-words small-text${saved < today() ? ' late' : ''}`}>{dueWords(saved, today())}</span>}
            <button type="button" className="btn small quiet" data-testid="due-remove" disabled={busy} onClick={() => save(null)}>
              Remove
            </button>
          </>
        )
      )}
    </div>
  );
}
