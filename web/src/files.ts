// Picking a file to read in. Plain text is read here in the browser; structured files (PDF,
// Word, web pages, tables, JSON, emails) are uploaded to the server, which hands their text back.
// Either way the caller gets text it can show, trim and then ingest.
import { api } from './api.ts';

/** What the file picker offers. The server decides what it can really read. */
export const FILE_ACCEPT = [
  '.txt', '.md', '.markdown', '.pdf', '.docx', '.doc', '.html', '.htm',
  '.csv', '.tsv', '.json', '.jsonl', '.eml',
  'text/plain', 'text/markdown', 'text/html', 'text/csv', 'text/tab-separated-values',
  'application/json', 'message/rfc822', 'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
].join(',');

export const FILE_KINDS = 'PDF, Word, text, CSV, JSON or email';

const PLAIN = /\.(txt|md|markdown)$/i;

export interface PickedFile {
  filename: string;
  text: string;
}

export async function readPickedFile(f: File): Promise<PickedFile> {
  if (PLAIN.test(f.name)) return { filename: f.name, text: await f.text() };
  const r = await api.extract(f);
  return { filename: r.filename, text: r.text };
}
