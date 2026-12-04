// Ask: chat with the graph. Answers stream in over fetch; citations become chips. The thread lives in chat.ts so Simple mode shows the same answers.
import { useEffect, useRef, useState } from 'react';
import type { ChatMessage, StarterQuestions } from '../../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { clearPath, goView, openReview, showPath } from '../actions.ts';
import { chatHooks, deleteThreadLocal, newChat, openThread, sendQuestion, useChat, type Step } from '../chat.ts';
import { Markdown } from '../markdown.tsx';
import { useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, timeAgo, useAsync } from '../ui.tsx';

export function Ask() {
  const threads = useAsync(() => api.threads('ask'), []);
  const { threadId, messages, stepsByMsg, live, err: chatErr, noProvider } = useChat();
  const [question, setQuestion] = useState('');
  const [localErr, setLocalErr] = useState<string | null>(null);
  const [showThreads, setShowThreads] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const starters = useAsync<StarterQuestions>(() => api.talkStarters(), []);
  const scroller = useRef<HTMLDivElement>(null);
  const pathOwner = useApp((s) => s.pathOwner);
  const err = localErr ?? chatErr;

  useEffect(() => {
    chatHooks.onThreadsChanged = () => threads.reload();
    return () => {
      chatHooks.onThreadsChanged = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, live]);

  const send = () => {
    const q = question.trim();
    if (!q || live) return;
    setQuestion('');
    setLocalErr(null);
    void sendQuestion(q);
  };

  const open = async (id: string) => {
    setOpening(id);
    setLocalErr(null);
    try {
      await openThread(id);
      setShowThreads(false);
    } catch {
      /* the chat store reports it */
    } finally {
      setOpening(null);
    }
  };

  const removeThread = async (id: string) => {
    try {
      await api.deleteThread(id);
      deleteThreadLocal(id);
      threads.reload();
    } catch (e) {
      setLocalErr(`Could not delete that chat. ${errorMessage(e)}`);
    }
  };

  return (
    <div className="view ask">
      <PanelHeader title="Ask">
        <button type="button" className="btn small quiet" aria-expanded={showThreads} onClick={() => setShowThreads((v) => !v)}>
          Chats{threads.data ? ` (${threads.data.length})` : ''}
        </button>
        <button type="button" className="btn small quiet" onClick={() => { setLocalErr(null); newChat(); }}>
          New chat
        </button>
      </PanelHeader>
      {showThreads && (
        <div className="thread-list">
          {threads.loading && !threads.data && <Loading what="Loading chats" />}
          {threads.error && <ErrorBox message={threads.error} onRetry={threads.reload} />}
          {threads.data && threads.data.length === 0 && <Empty>No earlier chats.</Empty>}
          <ul className="rows">
            {(threads.data ?? []).map((t) => (
              <li key={t.id} className="thread-row">
                <button type="button" className={`linklike grow ${t.id === threadId ? 'current' : ''}`} onClick={() => void open(t.id)} disabled={opening === t.id}>
                  {t.title || 'Untitled chat'}
                  <span className="muted"> · {timeAgo(t.updatedAt)}</span>
                </button>
                <button type="button" className="icon-btn small" aria-label={`Delete chat ${t.title}`} onClick={() => void removeThread(t.id)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="chat" ref={scroller} role="log" aria-live="polite" aria-label="Conversation" data-testid="chat">
        {messages.length === 0 && !live && (
          <Empty>
            Ask a question about your life graph. Sidera searches and walks the links, then answers with the nodes it used.
            {starters.data?.ask.length ? (
              <div className="chips talk-chips ask-starters">
                {starters.data.ask.map((q) => (
                  <button key={q} type="button" className="chip big" onClick={() => { setLocalErr(null); void sendQuestion(q); }}>
                    {q}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <br />
                <span className="muted">For example: "What fixes have I already rejected?"</span>
              </>
            )}
          </Empty>
        )}
        {messages.map((m) => (
          <Message key={m.id} m={m} steps={stepsByMsg[m.id]} pathOn={pathOwner === m.id} />
        ))}
        {live && (
          <div className="msg assistant live" data-testid="live-answer">
            {live.steps.length > 0 && <StepList steps={live.steps} />}
            {live.text ? <Markdown text={live.text} citations={[]} /> : <span className="muted"><span className="spinner" aria-hidden="true" /> Thinking…</span>}
            {live.proposalIds.map((id) => (
              <ProposalLink key={id} id={id} />
            ))}
          </div>
        )}
      </div>

      {noProvider && (
        <div className="state warn" role="status">
          <span>
            No AI provider is set up for answering questions yet. Choose one in{' '}
            <button type="button" className="linklike" onClick={() => goView('settings')}>
              Settings
            </button>
            .
          </span>
        </div>
      )}
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          aria-label="Your question"
          rows={2}
          value={question}
          placeholder="Ask about your graph…"
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button type="submit" className="btn primary" disabled={!!live || !question.trim()}>
          {live ? 'Answering…' : 'Ask'}
        </button>
      </form>
    </div>
  );
}

export function StepList({ steps }: { steps: Step[] }) {
  return (
    <ul className="steps" aria-label="What the AI looked at">
      {steps.map((s, i) => (
        <li key={i}>
          <span className="name">{s.name}</span> {s.summary}
        </li>
      ))}
    </ul>
  );
}

function ProposalLink({ id }: { id: string }) {
  return (
    <div className="proposal-link">
      The AI suggests a change.{' '}
      <button type="button" className="linklike" onClick={() => openReview(id)}>
        Review the proposal
      </button>
    </div>
  );
}

function Message({ m, steps, pathOn }: { m: ChatMessage; steps?: Step[]; pathOn: boolean }) {
  if (m.role === 'user') {
    return (
      <div className="msg user">
        <p>{m.text}</p>
      </div>
    );
  }
  return (
    <div className="msg assistant">
      {steps && steps.length > 0 && (
        <details className="steps-box">
          <summary>
            {steps.length} {steps.length === 1 ? 'step' : 'steps'} taken
          </summary>
          <StepList steps={steps} />
        </details>
      )}
      <Markdown text={m.text} citations={m.citations} />
      <div className="msg-foot">
        {m.visited.length > 0 && (
          <button
            type="button"
            className="btn small"
            aria-pressed={pathOn}
            onClick={() => {
              if (pathOn) clearPath();
              else void showPath(m.visited, m.id);
            }}
            title="Light up the nodes the AI read, and the links between them, on the map"
          >
            {pathOn ? 'Hide path' : 'Show path'} ({m.visited.length})
          </button>
        )}
        {m.proposalIds.map((id) => (
          <ProposalLink key={id} id={id} />
        ))}
      </div>
    </div>
  );
}
