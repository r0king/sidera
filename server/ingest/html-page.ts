// Finding the part of a web page worth reading: its title and its main content, without menus and footers.
import { htmlToText } from './documents.ts';

/** Less text than this in the page's main part means the markup is misleading, so the whole page is used. */
const MIN_MAIN = 200;

const drop = (html: string, tags: string) => html.replace(new RegExp(`<(${tags})\\b[^>]*>[\\s\\S]*?</\\1\\s*>`, 'gi'), ' ');

/** The page's title, and the HTML to hand to the web page reader. */
export function htmlPage(html: string): { title: string; source: string } {
  const clean = drop(html.replace(/<!--[\s\S]*?-->/g, ''), 'script|style|noscript|svg|template|iframe');
  const title = htmlToText(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(clean)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const body = drop(clean, 'head|title|nav|button|select');
  const articles = body.match(/<article\b[^>]*>[\s\S]*?<\/article\s*>/gi) ?? [];
  // Several articles are usually a list of posts, or a post followed by teasers, so only a lone one is trusted.
  const main = (articles.length === 1 ? articles[0] : null) ?? /<main\b[^>]*>[\s\S]*<\/main\s*>/i.exec(body)?.[0];
  if (main && htmlToText(main).length >= MIN_MAIN) return { title, source: main };
  const rest = drop(body, 'footer|aside');
  return { title, source: htmlToText(rest) ? rest : body };
}
