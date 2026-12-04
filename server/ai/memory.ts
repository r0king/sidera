// Chat memory: short standing notes the person wants the AI to keep in mind in every talk, such as
// "keep it short" or "do not ask about work on weekends". They live in settings.json rather than the
// graph, so a new conversation still starts with them. The AI adds them with the remember tool; the
// Graph tab shows the same list so the person can add or remove one.
import type { MemoryNote } from '../../shared/types.ts';
import { getSettings, saveSettings } from '../config.ts';
import { randomId } from './text.ts';

export const MAX_MEMORY_ITEMS = 50;
export const MAX_MEMORY_TEXT = 280;
const PROMPT_ITEMS = 25;
const PROMPT_CHARS = 3000;

/** Every note, newest first. */
export function listMemory(): MemoryNote[] {
  return [...(getSettings().memory ?? [])].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** Adds one note, or returns the existing one when the same line is already remembered. */
export function addMemory(raw: string): MemoryNote {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('Write something to remember.');
  if (text.length > MAX_MEMORY_TEXT) throw new Error(`Keep a memory note under ${MAX_MEMORY_TEXT} characters.`);
  const current = getSettings().memory ?? [];
  const same = current.find((m) => m.text.toLowerCase() === text.toLowerCase());
  if (same) return same;
  const note: MemoryNote = { id: randomId('mem_'), text, createdAt: new Date().toISOString() };
  saveSettings({ memory: [note, ...current].slice(0, MAX_MEMORY_ITEMS) });
  return note;
}

/** Removes one note by id. False when it was not there. */
export function removeMemory(id: string): boolean {
  const current = getSettings().memory ?? [];
  const next = current.filter((m) => m.id !== id);
  if (next.length === current.length) return false;
  saveSettings({ memory: next });
  return true;
}

/** The notes as prompt lines, newest first, kept small so they cannot crowd out the briefing. */
export function memoryForPrompt(): string {
  const lines: string[] = [];
  let used = 0;
  for (const n of listMemory()) {
    const line = `- ${n.text}`;
    if (lines.length >= PROMPT_ITEMS || used + line.length > PROMPT_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}
