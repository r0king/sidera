// "Waiting to send" in the Inbox: text added while the server could not be reached, kept on this device until sent.
import { flushOutbox, removeQueuedAdd, useOutbox } from '../outbox.ts';
import { previewText } from '../outboxStore.ts';
import { plural, timeAgo } from '../ui.tsx';
import { Card } from './cards.tsx';

export function OutboxCard() {
  const { items, sendingId, flushing } = useOutbox();
  if (items.length === 0) return null;
  const anyError = items.some((i) => !!i.error);

  return (
    <Card
      kind="outbox"
      label="Waiting to send"
      tone={anyError ? 'bad' : 'ask'}
      aside={<span className="muted small-text">{plural(items.length, 'item')}</span>}
    >
      <div data-testid="outbox-card" className="stale">
        <p className="muted stale-lead">
          {sendingId
            ? 'Sending your saved text to Sidera…'
            : anyError
              ? 'Sidera answered, but could not accept one of these.'
              : "Saved on this device while Sidera couldn't be reached. It will send automatically when it's back."}
        </p>
        <ul className="stale-rows">
          {items.map((item) => {
            const busy = sendingId === item.id;
            const kindLabel =
              item.route === 'capture'
                ? 'Quick capture'
                : item.filename
                  ? `File: ${item.filename}`
                  : `${item.text.trim().length.toLocaleString()} characters`;
            return (
              <li key={item.id} className="stale-row outbox-row" data-testid="outbox-row" data-id={item.id}>
                <div className="outbox-info">
                  <span className="otd-title">{previewText(item)}</span>
                  <span className="otd-sub">
                    {kindLabel} · {timeAgo(item.createdAt)}
                  </span>
                  {item.error && <span className="error-text">{item.error}</span>}
                </div>
                <div className="stale-actions">
                  <button
                    type="button"
                    className="btn small"
                    data-testid="outbox-send"
                    disabled={flushing}
                    onClick={() => void flushOutbox({ manual: true, id: item.id })}
                  >
                    {busy ? 'Sending…' : 'Send now'}
                  </button>
                  <button
                    type="button"
                    className="btn small quiet"
                    data-testid="outbox-remove"
                    disabled={busy}
                    onClick={() => removeQueuedAdd(item.id)}
                  >
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
