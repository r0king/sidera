// Import this FIRST in every test file. It points Sidera's data, settings and key file at a temporary
// folder before config.ts is loaded, so no test can touch the real data/, settings.json or .env.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TMP = mkdtempSync(join(tmpdir(), 'sidera-ai-test-'));
process.env.SIDERA_DATA = join(TMP, 'data');
process.env.SIDERA_SETTINGS = join(TMP, 'settings.json');
process.env.SIDERA_ENV = join(TMP, '.env');
process.env.SIDERA_MODELS = join(TMP, 'models');
process.env.SIDERA_EMBED = 'hash';
// A stray key in the developer's shell must never reach a test.
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[k];
