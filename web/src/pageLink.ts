// Spotting a lone web address in the Add box, and putting the text of that page in its place.
import type { ExtractedPage } from '../../shared/types.ts';

/** Text longer than this is something to read in itself, not a link with a few words around it. */
const MAX_AROUND = 500;

/** The one web address in a short text (a pasted or shared link), or null when there is none or several. */
export function findPageUrl(text: string): string | null {
  const found = [...new Set(text.match(/https?:\/\/[^\s<>"]+/gi) ?? [])];
  if (found.length !== 1 || text.trim().length - found[0].length > MAX_AROUND) return null;
  // Punctuation that ends the sentence is not part of the address; a closing bracket is only if it was opened.
  let url = found[0].replace(/[.,;:!?'\]]+$/, '');
  if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
  return URL.canParse(url) ? url : null;
}

/** The page's text under its title and address, below any words the person wrote around the link. */
export function withPage(text: string, url: string, page: ExtractedPage): string {
  const own = text.replaceAll(url, '').split('\n').map((l) => l.trim()).filter((l) => l && l !== page.title).join('\n');
  return `${own ? `${own}\n\n` : ''}${page.title}\n${page.url}\n\n${page.text}`;
}
