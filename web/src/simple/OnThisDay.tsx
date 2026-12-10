// "On this day" on the empty Talk screen: what was logged and added on the same date in earlier weeks, months and years.
import { useState } from 'react';
import type { OnThisDayGroup } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { openNode, today } from '../actions.ts';
import { talkChat } from '../chat.ts';
import { KindIcon } from '../KindIcon.tsx';
import { useApp } from '../store.ts';
import { shortDate, useAsync } from '../ui.tsx';

/** Days shown before "Show more". */
const FIRST = 2;

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The opening question for "Talk about it", built from what was there that day. */
function otdQuestion(g: OnThisDayGroup): string {
  const when = `${g.label}, on ${shortDate(g.date)}`;
  if (g.entries.length > 0) {
    const items = g.entries.slice(0, 3).map((e) => `"${clip(e.text)}" (${e.nodeTitle})`);
    const extra = g.entries.length > 3 ? ' and more' : '';
    return g.entries.length === 1
      ? `${when}, you logged ${items[0]}. How has it gone since?`
      : `${when}, you logged ${items.join(', ')}${extra}. How have things moved since?`;
  }
  const names = g.nodes.slice(0, 3).map((n) => `"${clip(n.title, 60)}"`);
  const extra = g.nodes.length > 3 ? ' and more' : '';
  return `${when}, you added ${names.join(', ')}${extra}. Where ${g.nodes.length === 1 ? 'does that' : 'do those'} stand now?`;
}

export function OnThisDay({ disabled }: { disabled?: boolean }) {
  const dataVersion = useApp((s) => s.dataVersion);
  const q = useAsync(() => api.onThisDay(today()), [dataVersion]);
  const [all, setAll] = useState(false);
  const groups = q.data?.groups ?? [];
  // Nothing to look back on (or the server could not answer): say nothing, the screen has enough else.
  if (groups.length === 0) return null;
  const shown = all ? groups : groups.slice(0, FIRST);

  return (
    <section className="otd" data-testid="on-this-day" aria-label="On this day">
      <div className="starters-head">
        <span className="lbl">On this day</span>
      </div>
      {shown.map((g) => (
        <div key={g.date} className="otd-day" data-testid="otd-day" data-date={g.date}>
          <div className="otd-head">
            <span className="otd-when">
              <strong>{g.label}</strong> <span className="muted">· {shortDate(g.date)}</span>
            </span>
            <button
              type="button"
              className="btn small quiet"
              data-testid="otd-talk"
              disabled={disabled}
              onClick={() => void talkChat.openWithQuestion(otdQuestion(g))}
            >
              Talk about it
            </button>
          </div>
          <ul className="otd-rows">
            {g.entries.map((e) => (
              <li key={e.id}>
                <button type="button" className="otd-row" data-testid="otd-entry" onClick={() => openNode(e.nodeId)}>
                  <KindIcon kind={e.nodeKind} size={15} className="otd-icon" />
                  <span className="otd-text">
                    <span className="otd-title">{e.nodeTitle}</span>
                    <span className="otd-sub">{e.text}</span>
                  </span>
                </button>
              </li>
            ))}
            {g.nodes.map((n) => (
              <li key={n.id}>
                <button type="button" className="otd-row" data-testid="otd-node" onClick={() => openNode(n.id)}>
                  <KindIcon kind={n.kind} size={15} className="otd-icon" />
                  <span className="otd-text">
                    <span className="otd-title">{n.title}</span>
                    <span className="otd-sub">Added as {n.kind}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {g.more && <p className="muted small-text otd-more">There was more that day than fits here.</p>}
        </div>
      ))}
      {groups.length > FIRST && (
        <button type="button" className="btn small quiet otd-all" data-testid="otd-all" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show ${groups.length - FIRST} more ${groups.length - FIRST === 1 ? 'day' : 'days'}`}
        </button>
      )}
    </section>
  );
}
