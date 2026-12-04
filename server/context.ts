import type { PushSender } from './push/push.ts';
import type { Storage } from './storage/types.ts';

/** Handed to every route module and to the AI module. */
export interface AppContext {
  storage: Storage;
  /** How notifications are sent. Tests give a fake; when missing, the real web-push sender is used. */
  push?: PushSender;
}
