// "Get the text of this page": shown under a text box while it holds a single web address.
import { useState } from 'react';
import { api, errorMessage } from './api.ts';
import { findPageUrl, withPage } from './pageLink.ts';

export function PageLink({ text, disabled, onBusy, onPage, onError }: {
  text: string;
  disabled: boolean;
  /** The box should not be edited while the page is on its way. */
  onBusy: (busy: boolean) => void;
  onPage: (text: string, title: string) => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const url = findPageUrl(text);
  if (!url) return null;
  const read = async () => {
    setBusy(true);
    onBusy(true);
    onError(null);
    try {
      const page = await api.extractPage(url);
      onPage(withPage(text, url, page), page.title);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  return (
    <div className="stack page-link" data-testid="page-link">
      <button type="button" className="btn wide" data-testid="read-page" disabled={disabled || busy} onClick={(e) => {
        // This button goes away once the page is in, so focus moves to the sheet, where Esc still closes it.
        e.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
        void read();
      }}>
        {busy ? 'Getting the page…' : 'Get the text of this page'}
      </button>
      <p className="hint muted small-text">Sidera opens the link and puts its text in the box, so you can check it before adding. Otherwise only the link itself is added.</p>
    </div>
  );
}
