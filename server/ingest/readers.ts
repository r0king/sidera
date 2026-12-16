// The ingest-format plug point: one reader per file type, each turning a file into clean text.
// Add a format by calling registerReader. Pasted text has no filename and uses the plain reader.
//
// A text format gives `read` (text in, text out). A document format gives `readBytes` (the file's
// bytes in, text out); the page uploads such a file to POST /api/extract first, shows the text it
// got back, and then ingests that text like any other.
import { extname } from 'node:path';
import { AiError } from '../ai/errors.ts';

export interface Reader {
  name: string;
  /** Lower case, with the dot, for example ".md". */
  extensions: string[];
  /** For text formats. */
  read?(text: string, filename: string | null): string;
  /** For document formats, which cannot be read as text directly. */
  readBytes?(bytes: Uint8Array, filename: string): Promise<string>;
}

/** Strips a byte-order mark and NUL characters, and normalises line endings to \n. */
export function cleanText(text: string): string {
  return text.replace(/^﻿/, '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
}

const readers: Reader[] = [];

export function registerReader(reader: Reader): void {
  for (const ext of reader.extensions) {
    const i = readers.findIndex((r) => r.extensions.includes(ext));
    if (i >= 0) readers[i] = { ...readers[i], extensions: readers[i].extensions.filter((e) => e !== ext) };
  }
  readers.push(reader);
}

export function supportedExtensions(): string[] {
  return readers.flatMap((r) => r.extensions).sort();
}

registerReader({ name: 'Plain text', extensions: ['.txt'], read: (t) => cleanText(t) });
// Markdown is kept as it is: headings, lists and tables are useful structure for the model.
registerReader({ name: 'Markdown', extensions: ['.md', '.markdown'], read: (t) => cleanText(t) });
// Document formats. Their libraries load only when such a file arrives.
registerReader({ name: 'PDF', extensions: ['.pdf'], readBytes: async (b) => (await import('./documents.ts')).readPdf(b) });
registerReader({ name: 'Word', extensions: ['.docx'], readBytes: async (b) => (await import('./documents.ts')).readDocx(b) });
registerReader({ name: 'Word 97-2003', extensions: ['.doc'], readBytes: async (b) => (await import('./documents.ts')).readDoc(b) });
registerReader({
  name: 'Web page', extensions: ['.html', '.htm'],
  readBytes: async (b) => (await import('./documents.ts')).htmlToText(new TextDecoder('utf-8').decode(b)),
});
registerReader({ name: 'CSV table', extensions: ['.csv'], readBytes: async (b) => (await import('./formats.ts')).readCsv(b) });
registerReader({ name: 'TSV table', extensions: ['.tsv'], readBytes: async (b) => (await import('./formats.ts')).readTsv(b) });
registerReader({ name: 'JSON notes', extensions: ['.json'], readBytes: async (b) => (await import('./formats.ts')).readJson(b) });
registerReader({ name: 'JSONL notes', extensions: ['.jsonl'], readBytes: async (b) => (await import('./formats.ts')).readJsonl(b) });
registerReader({ name: 'Email', extensions: ['.eml'], readBytes: async (b) => (await import('./formats.ts')).readEml(b) });

function findReader(name: string): { reader: Reader; ext: string } {
  const ext = extname(name).toLowerCase();
  const reader = readers.find((r) => r.extensions.includes(ext));
  if (!reader) {
    throw new AiError('invalid', 400, `Sidera cannot read ${ext ? `"${ext}" files` : `"${name}" (no file type)`} yet. Supported: ${supportedExtensions().join(', ')}, or pasted text.`);
  }
  return { reader, ext };
}

/**
 * Turns the text of a file (or pasted text, when filename is empty) into clean text for ingest.
 * For a document format the text was already extracted by extractFile, so it is only cleaned.
 */
export function readSource(text: string, filename?: string | null): string {
  const name = filename?.trim() || null;
  if (!name) return cleanText(text);
  const { reader } = findReader(name);
  return reader.read ? reader.read(text, name) : cleanText(text);
}

/** Turns an uploaded file into text, whatever its format. */
export async function extractFile(bytes: Uint8Array, filename: string): Promise<{ text: string; reader: string }> {
  const name = filename.trim();
  const { reader } = findReader(name);
  if (reader.readBytes) return { text: cleanText(await reader.readBytes(bytes, name)), reader: reader.name };
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new AiError('invalid', 400, `"${name}" is not text Sidera can read. Save it as UTF-8 text and try again.`);
  }
  return { text: reader.read!(decoded, name), reader: reader.name };
}
