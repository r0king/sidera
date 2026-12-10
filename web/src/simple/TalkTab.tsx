// Talk: one full-height conversation. The AI can open it, ask, and write what you tell it into the graph.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessage, Checkin, CheckinRun, StarterQuestions } from '../../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { goView } from '../actions.ts';
import { talkChat } from '../chat.ts';
import { Markdown } from '../markdown.tsx';
import { skipRun, useDueRuns, useScheduleVersion } from '../runs.ts';
import { notify, useApp } from '../store.ts';
import { timeAgo, useAsync } from '../ui.tsx';
import { IngestSheet } from './IngestSheet.tsx';
import { startRun } from './nav.ts';
import { OnThisDay } from './OnThisDay.tsx';
import { Icon, PATHS, TabHeader } from './parts.tsx';
import { Sheet } from './Sheet.tsx';
import { AppliedLine, InlineProposal } from './TalkParts.tsx';

export function TalkTab() {
  const chat = talkChat.use();
  const due = useDueRuns();
  const dueTalk = due.find((r) => r.kind === 'talk') ?? null;
  const [text, setText] = useState('');
  const [plus, setPlus] = useState(false);
  const [past, setPast] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const empty = chat.messages.length === 0 && !chat.live;

  // The newest message stays in view, also when the keyboard changes the height.
  const stick = useRef(true);
  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(() => {
    if (stick.current) toBottom();
  }, [chat.messages, chat.live, chat.err]);
  useEffect(() => {
    const vv = window.visualViewport;
    const f = () => stick.current && toBottom();
    vv?.addEventListener('resize', f);
    window.addEventListener('resize', f);
    return () => {
      vv?.removeEventListener('resize', f);
      window.removeEventListener('resize', f);
    };
  }, []);

  // Autogrow the box up to about five lines.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [text]);

  const send = () => {
    const q = text.trim();
    if (!q || chat.live) return;
    setText('');
    stick.current = true;
    if (chat.mode === 'ask') void talkChat.sendAsk(q);
    else void talkChat.sendTalk(q);
  };
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  return (
    <section className="tab talk" data-testid="talk">
      <TabHeader
        title="Talk"
        actions={
          <>
            <button type="button" className="icon-btn" aria-label="Past talks" data-testid="past-talks" onClick={() => setPast(true)}>
              <Icon d={PATHS.clock} />
            </button>
            <button type="button" className="icon-btn" aria-label="New talk" data-testid="new-talk" disabled={empty && !chat.err} onClick={() => talkChat.reset('talk')}>
              <Icon d={PATHS.newTalk} />
            </button>
          </>
        }
      />
      {dueTalk && !chat.live && <DueBanner run={dueTalk} />}
      <div
        className="talk-scroll"
        ref={scroller}
        role="log"
        aria-live="polite"
        aria-label="Conversation"
        data-testid="chat"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {empty && <TalkEmpty mode={chat.mode} onFocusInput={() => input.current?.focus()} />}
        <div className="bubbles">
          {chat.messages.map((m) => (
            <Bubble key={m.id} m={m} undone={chat.undone} />
          ))}
          {chat.live && (
            <div className="bubble assistant live" data-testid="live-answer">
              {chat.live.text ? (
                <Markdown text={chat.live.text} citations={[]} />
              ) : (
                <span className="thinking">
                  <span className="dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>{' '}
                  Thinking…
                </span>
              )}
              {chat.live.steps.length > 0 && (
                <div className="looking" role="status" data-testid="looking">
                  Looking at {chat.live.steps[chat.live.steps.length - 1].summary.replace(/^(Searched for|Read|Looked at)\s+/i, '')}…
                </div>
              )}
              {chat.live.applied.map((a) => (
                <AppliedLine key={a.changeId} a={a} undone={!!chat.undone[a.changeId]} />
              ))}
              {chat.live.proposalIds.map((id) => (
                <InlineProposal key={id} id={id} />
              ))}
            </div>
          )}
          {chat.noProvider && (
            <div className="state warn" role="status">
              <span>No AI provider is set up for talking yet.</span>
              <button type="button" className="btn small" onClick={() => goView('settings')}>
                Open AI settings
              </button>
            </div>
          )}
          {chat.err && (
            <div className="state error" role="alert">
              {chat.err}
            </div>
          )}
        </div>
      </div>

      <form
        className="talk-composer"
        data-testid="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="tc-top">
          <button type="button" className="icon-btn tc-plus" aria-label="Add text or a file" data-testid="open-ingest" onClick={() => setPlus(true)}>
            <Icon d={PATHS.plus} />
          </button>
          <div className="seg tc-seg" role="group" aria-label="Send as" data-testid="mode-switch">
            <button type="button" data-testid="mode-talk" aria-pressed={chat.mode === 'talk'} disabled={!!chat.live} onClick={() => talkChat.setMode('talk')}>
              Talk
            </button>
            <button type="button" data-testid="mode-ask" aria-pressed={chat.mode === 'ask'} disabled={!!chat.live} onClick={() => talkChat.setMode('ask')}>
              Ask
            </button>
          </div>
          <span className="tc-hint muted small-text">{chat.mode === 'talk' ? 'Tell me things' : 'Question only'}</span>
        </div>
        <div className="tc-row">
          <textarea
            ref={input}
            id="talk-input"
            data-testid="talk-input"
            rows={1}
            aria-label={chat.mode === 'talk' ? 'Your message' : 'Your question'}
            placeholder={chat.mode === 'talk' ? 'Say what is on your mind…' : 'Ask about your graph…'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => setTimeout(toBottom, 250)}
            enterKeyHint="send"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !coarse) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button type="submit" className="send-btn" aria-label="Send" data-testid="send" disabled={!text.trim() || !!chat.live}>
            <Icon d={PATHS.send} size={22} />
          </button>
        </div>
      </form>

      {plus && <IngestSheet onClose={() => setPlus(false)} />}
      {past && <PastTalks onClose={() => setPast(false)} />}
    </section>
  );
}

function DueBanner({ run }: { run: CheckinRun }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="due-banner" role="status" data-testid="due-banner">
      <span className="due-dot" aria-hidden="true" />
      <span className="due-text">
        <strong>{run.name}</strong> is ready
      </span>
      <button
        type="button"
        className="btn quiet"
        data-testid="due-skip"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await skipRun(run.id);
          setBusy(false);
        }}
      >
        Skip
      </button>
      <button type="button" className="btn primary" data-testid="due-start" disabled={busy} onClick={() => startRun(run.id)}>
        Start
      </button>
    </div>
  );
}

const STARTER_CACHE_KEY = 'sidera.starters.v1';

function readCachedStarters(): StarterQuestions | null {
  try {
    const raw = localStorage.getItem(STARTER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StarterQuestions;
    return parsed && Array.isArray(parsed.talk) && Array.isArray(parsed.ask) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedStarters(s: StarterQuestions) {
  try {
    localStorage.setItem(STARTER_CACHE_KEY, JSON.stringify(s));
  } catch {
    /* ignore quota errors */
  }
}

function TalkEmpty({ mode, onFocusInput }: { mode: 'ask' | 'talk'; onFocusInput: () => void }) {
  const v = useScheduleVersion();
  const dataVersion = useApp((s) => s.dataVersion);
  const sched = useAsync(() => api.schedule(), [v]);
  const [busy, setBusy] = useState<string | null>(null);
  const [starters, setStarters] = useState<StarterQuestions | null>(() => readCachedStarters());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let alive = true;
    api.talkStarters().then(
      (res) => {
        if (!alive) return;
        setStarters(res);
        writeCachedStarters(res);
      },
      () => { /* keep whatever cached starters we have */ },
    );
    return () => { alive = false; };
  }, [dataVersion]);

  const checkins: Checkin[] = (sched.data?.checkins ?? []).filter((c) => c.kind === 'talk' && c.enabled);
  const begin = async (c: Checkin) => {
    setBusy(c.id);
    try {
      const run = await api.runCheckin(c.id);
      startRun(run.id);
    } catch (e) {
      notify('error', `Could not start ${c.name}. ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };
  const pickStarter = async (question: string) => {
    await talkChat.openWithQuestion(question);
    onFocusInput();
  };
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await api.refreshTalkStarters();
      setStarters(res);
      writeCachedStarters(res);
    } catch (e) {
      notify('error', errorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };
  const talkStarters = starters?.talk ?? [];
  const askStarters = starters?.ask ?? [];

  return (
    <div className="talk-empty" data-testid="talk-empty">
      <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true" className="talk-mark">
        <path d="M12 46 28 18l22 22" fill="none" stroke="#8d97b0" strokeWidth="2" strokeLinecap="round" />
        <circle cx="12" cy="46" r="6" fill="#78b7ff" />
        <circle cx="28" cy="18" r="5.5" fill="#f2cf72" />
        <circle cx="50" cy="40" r="4.5" fill="#63d2c6" />
      </svg>
      {mode === 'talk' ? (
        <>
          <h2>Talk it through</h2>
          <p className="muted">Tell Sidera how things are going. It asks back, and writes what matters into your graph.</p>
          <div className="chips talk-chips">
            <button type="button" className="chip big" data-testid="chip-whatsnew" disabled={busy !== null} onClick={() => void talkChat.openingTalk()}>
              What's new?
            </button>
            {checkins.map((c) => (
              <button key={c.id} type="button" className="chip big" data-testid="chip-checkin" disabled={busy !== null} onClick={() => void begin(c)}>
                {busy === c.id ? 'Starting…' : c.name}
              </button>
            ))}
          </div>
          {talkStarters.length > 0 && (
            <div className="starters" data-testid="talk-starters">
              <div className="starters-head">
                <span className="lbl">Pick a question</span>
                <button type="button" className="btn small quiet starters-refresh" data-testid="starters-refresh" disabled={refreshing} onClick={() => void refresh()}>
                  {refreshing ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>
              <div className="starter-list">
                {talkStarters.map((s) => (
                  <button key={s.id} type="button" className="starter-btn" data-testid="starter-question" disabled={busy !== null} onClick={() => void pickStarter(s.question)}>
                    <span className="starter-q">{s.question}</span>
                    <span className="starter-tag">{s.reason}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <OnThisDay disabled={busy !== null} />
        </>
      ) : (
        <>
          <h2>Ask your graph</h2>
          <p className="muted">Sidera searches and walks the links, then answers with the nodes it used. It will not change anything.</p>
          {askStarters.length > 0 && (
            <div className="chips talk-chips ask-starters" data-testid="ask-starters">
              {askStarters.map((q) => (
                <button key={q} type="button" className="chip big" data-testid="ask-starter" onClick={() => void talkChat.sendAsk(q)}>
                  {q}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Bubble({ m, undone }: { m: ChatMessage; undone: Record<string, true> }) {
  if (m.role === 'user') {
    return (
      <div className="bubble user">
        <p>{m.text}</p>
      </div>
    );
  }
  return (
    <div className="bubble assistant">
      <Markdown text={m.text} citations={m.citations} />
      {(m.applied ?? []).map((a) => (
        <AppliedLine key={a.changeId} a={a} undone={!!undone[a.changeId]} />
      ))}
      {m.proposalIds.map((id) => (
        <InlineProposal key={id} id={id} />
      ))}
    </div>
  );
}

function PastTalks({ onClose }: { onClose: () => void }) {
  const q = useAsync(() => api.threads('talk'), []);
  const [opening, setOpening] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Sheet title="Past talks" onClose={onClose} testid="past-sheet">
      {q.loading && !q.data && <p className="muted">Loading…</p>}
      {q.error && <div className="state error">{q.error}</div>}
      {err && <div className="state error">{err}</div>}
      {q.data && q.data.length === 0 && <p className="muted">No earlier talks yet.</p>}
      <ul className="rows past-list">
        {(q.data ?? []).map((t) => (
          <li key={t.id}>
            <button
              type="button"
              className="past-row"
              data-testid="past-row"
              disabled={opening !== null}
              onClick={async () => {
                setOpening(t.id);
                try {
                  await talkChat.open(t.id);
                  onClose();
                } catch (e) {
                  setErr(errorMessage(e));
                  setOpening(null);
                }
              }}
            >
              <span className="past-title">{t.title || 'Untitled talk'}</span>
              <span className="muted small-text">{timeAgo(t.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
