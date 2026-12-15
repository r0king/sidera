// Inbox: what needs attention, most pressing first, then what happened lately.
import { useEffect, useState, type ReactNode } from 'react';
import type { CheckinRun } from '../../../shared/types.ts';
import { refreshProposals } from '../actions.ts';
import { useOutbox } from '../outbox.ts';
import { skipRun, useDueRuns } from '../runs.ts';
import { useApp } from '../store.ts';
import { timeAgo } from '../ui.tsx';
import { ActivityCard, DoneCard, EmptyCard, FailedCard, QuestionsCard, ReadingCard, ReviewCard } from './cards.tsx';
import { goMore, startRun } from './nav.ts';
import { DuplicatesCard } from './DuplicatesCard.tsx';
import { DueSoonCard } from './DueSoonCard.tsx';
import { OutboxCard } from './OutboxCard.tsx';
import { StaleCard } from './StaleCard.tsx';
import { TabHeader } from './parts.tsx';

const DAY = 86400000;

/** How many things wait for the person: due check-ins, questions, reviews and unsent notes. Shown on the tab. */
export function useInboxCount(): number {
  const due = useDueRuns().length;
  const pending = useApp((s) => s.pendingCount);
  const queued = useOutbox().items.length;
  return due + pending + queued;
}

export function InboxTab() {
  const proposals = useApp((s) => s.proposals);
  const writes = useApp((s) => s.writes);
  const meta = useApp((s) => s.meta);
  const due = useDueRuns();
  const queued = useOutbox().items.length;
  const count = useInboxCount();

  const anyRunning = (proposals ?? []).some((p) => p.status === 'running');
  useEffect(() => {
    void refreshProposals();
    const t = setInterval(() => void refreshProposals(), anyRunning ? 1200 : 10000);
    return () => clearInterval(t);
  }, [anyRunning]);

  const now = Date.now();
  const groups: Record<'questions' | 'review' | 'reading' | 'failed', { t: number; key: string; node: ReactNode }[]> = { questions: [], review: [], reading: [], failed: [] };
  for (const p of proposals ?? []) {
    const t = new Date(p.createdAt).getTime();
    const w = writes[p.id];
    if (w) groups.review.push({ t, key: p.id, node: <DoneCard s={p} change={w.change} undone={w.undone} /> });
    else if (p.status === 'running') groups.reading.push({ t, key: p.id, node: <ReadingCard s={p} /> });
    else if (p.status === 'questions') groups.questions.push({ t, key: p.id, node: <QuestionsCard s={p} /> });
    else if (p.status === 'ready') groups.review.push({ t, key: p.id, node: <ReviewCard s={p} /> });
    else if (p.status === 'failed' && now - t < 3 * DAY) groups.failed.push({ t, key: p.id, node: <FailedCard s={p} /> });
  }
  for (const g of Object.values(groups)) g.sort((a, b) => b.t - a.t);
  const feed = [...groups.questions, ...groups.review, ...groups.reading, ...groups.failed];

  const brandNew = !!meta && meta.stats.sources === 0 && meta.stats.entries === 0 && meta.stats.changes <= 1;
  const nothing = due.length === 0 && feed.length === 0 && queued === 0;

  return (
    <section className="tab inbox" data-testid="inbox">
      <TabHeader title="Inbox" sub={count > 0 ? `${count} waiting for you` : 'Nothing waiting'} />
      <div className="tab-scroll feed" data-testid="feed" aria-label="What needs attention">
        <OutboxCard />
        {due.map((r) => (
          <DueCard key={r.id} run={r} />
        ))}
        {nothing && brandNew && <EmptyCard />}
        {nothing && !brandNew && proposals !== null && <p className="calm muted">You are all caught up.</p>}
        {feed.map((it) => (
          <div key={it.key} className="feed-item">
            {it.node}
          </div>
        ))}
        <DueSoonCard />
        <StaleCard />
        <DuplicatesCard />
        <ActivityCard />
      </div>
    </section>
  );
}

function DueCard({ run }: { run: CheckinRun }) {
  const [busy, setBusy] = useState(false);
  const talk = run.kind === 'talk';
  return (
    <article className="card feed-card due-card" data-card="due" data-testid="due-card">
      <header className="card-head">
        <span className="pill go">{talk ? 'Check-in' : 'Digest'}</span>
        <span className="grow" />
        <span className="muted small-text">{timeAgo(run.dueAt)}</span>
      </header>
      <h3 className="card-title">{run.name} is ready</h3>
      {run.focus && talk && <p className="muted">{run.focus}</p>}
      <div className="card-actions">
        <button
          type="button"
          className="btn quiet"
          disabled={busy}
          data-testid="due-card-skip"
          onClick={async () => {
            setBusy(true);
            await skipRun(run.id);
            setBusy(false);
          }}
        >
          Skip
        </button>
        <span className="grow" />
        {talk ? (
          <button type="button" className="btn primary" data-testid="due-card-start" disabled={busy} onClick={() => startRun(run.id)}>
            Start
          </button>
        ) : (
          <button type="button" className="btn primary" disabled={busy} onClick={() => goMore('digest')}>
            Open the digest
          </button>
        )}
      </div>
    </article>
  );
}
