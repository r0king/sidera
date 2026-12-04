// Readers for document files: PDF, Word (.docx and the old .doc) and HTML. Each turns the file into
// plain text with light Markdown structure (headings, list items, table rows), which is what the
// ingest step reads best. The libraries are loaded only when a file of that kind arrives.
import { AiError } from '../ai/errors.ts';

const invalid = (message: string) => new AiError('invalid', 400, message);

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- PDF

export async function readPdf(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  let pages: string[];
  try {
    // PDF.js takes ownership of the bytes it is given, so hand it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const out = await extractText(pdf, { mergePages: false });
    pages = out.text;
  } catch (e) {
    const m = e instanceof Error ? `${e.name} ${e.message}` : String(e);
    if (/password/i.test(m)) throw invalid('This PDF is password-protected. Remove the password and try again.');
    throw invalid('Sidera could not open this PDF. It may be damaged, or not really a PDF.');
  }
  const text = tidy(pages.map((p) => p.trim()).filter(Boolean).join('\n\n'));
  // A scan is pictures of pages: PDF.js finds no text, or only a few stray marks.
  if (text.replace(/\s/g, '').length < Math.max(20, pages.length * 5)) {
    throw invalid(`This PDF has no text in it (${pages.length} ${pages.length === 1 ? 'page' : 'pages'}). It is probably a scan, and Sidera cannot read pictures of text yet.`);
  }
  return text;
}

// ---------------------------------------------------------------- Word

export async function readDocx(bytes: Uint8Array): Promise<string> {
  const mammoth = (await import('mammoth')).default;
  let html: string;
  try {
    html = (await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })).value;
  } catch {
    throw invalid('Sidera could not open this Word file. It may be damaged, or not really a .docx file.');
  }
  const text = htmlToText(html);
  if (!text) throw invalid('This Word file has no text in it.');
  return text;
}

export async function readDoc(bytes: Uint8Array): Promise<string> {
  const WordExtractor = (await import('word-extractor')).default;
  let text: string;
  try {
    const doc = await new WordExtractor().extract(Buffer.from(bytes));
    const notes = [doc.getFootnotes(), doc.getEndnotes()].map((s) => (s ?? '').trim()).filter(Boolean);
    text = tidy([doc.getBody(), ...notes].join('\n\n'));
  } catch {
    throw invalid('Sidera could not open this Word file. It may be damaged. Saving it as .docx or PDF usually works.');
  }
  if (!text) throw invalid('This Word file has no text in it.');
  return text;
}

// ---------------------------------------------------------------- HTML

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** HTML to plain text, keeping headings, list items and table rows as Markdown. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|noscript|svg)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\s*\n\s*/g, ' ');
  // A table cell becomes one piece of text, whatever paragraphs or breaks it holds inside.
  s = s.replace(/<(t[dh])\b[^>]*>([\s\S]*?)<\/\1>/gi, (_w, _tag: string, inner: string) => `${inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()} | `);
  s = s
    .replace(/<h([1-6])\b[^>]*>/gi, (_w, n: string) => `\n\n${'#'.repeat(Number(n))} `)
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<tr\b[^>]*>/gi, '\n| ')
    .replace(/<\/tr>/gi, '')
    .replace(/<\/(p|div|section|article|ul|ol|table|blockquote|pre)>/gi, '\n\n')
    .replace(/<(p|div|section|article|ul|ol|table|blockquote|pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\| \n/g, '|\n');
  return tidy(s);
}
