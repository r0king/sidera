// The worker thread behind readPage (webpage.ts): one download in, its title and text out.
import { parentPort, workerData } from 'node:worker_threads';
import { AiError } from '../ai/errors.ts';
import { htmlPage } from './html-page.ts';
import { extractFile } from './readers.ts';
import { decodePage } from './webpage.ts';
import type { PageJob, PageJobResult } from './webpage.ts';

async function run({ bytes, contentType, ext }: PageJob): Promise<PageJobResult> {
  if (ext === '.pdf') return { title: '', ...(await extractFile(bytes, 'page.pdf')) };
  const decoded = decodePage(bytes, contentType);
  const page = ext.startsWith('.htm') ? htmlPage(decoded) : { title: '', source: decoded };
  return { title: page.title, ...(await extractFile(new TextEncoder().encode(page.source), `page${ext}`)) };
}

try {
  parentPort!.postMessage({ ok: await run(workerData as PageJob) });
} catch (e) {
  if (!(e instanceof AiError)) throw e;
  parentPort!.postMessage({ error: e.message });
}
