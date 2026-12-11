import type { Embedder } from './embed/index.ts';
import type { PushSender } from './push/push.ts';
import type { Storage } from './storage/types.ts';

/** Handed to every route module and to the AI module. */
export interface AppContext {
  storage: Storage;
  /** How notifications are sent. Tests give a fake; when missing, the real web-push sender is used. */
  push?: PushSender;
  /** Reads text for the "maybe the same" meaning check. Tests give the hash one; when missing, the one from settings is used. */
  embedder?: Embedder;
}
