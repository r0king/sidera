// Notifications: devices that asked for them, and sending to all of them. The push endpoint and its
// keys stay in the 'push' collection; routes only ever see PushDevice. Sending goes through PushSender,
// so tests use a fake one and never touch the network.
import { createHash } from 'node:crypto';
import { sendNotification } from 'web-push';
import type { PushPayload } from '../../shared/api.ts';
import type { PushDevice } from '../../shared/types.ts';
import { invalid } from '../ai/errors.ts';
import type { Storage } from '../storage/types.ts';
import { vapidKeys, VAPID_SUBJECT } from './vapid.ts';

export const PUSH = 'push';
const MAX_DEVICES = 20;

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }

/** Sends one message. Rejects with an error that has `statusCode` when the push service refuses it. */
export interface PushSender {
  send(target: PushTarget, payload: string): Promise<void>;
}

export const webPushSender: PushSender = {
  async send(target, payload) {
    const { publicKey, privateKey } = vapidKeys();
    await sendNotification(target, payload, { vapidDetails: { subject: VAPID_SUBJECT, publicKey, privateKey }, TTL: 6 * 3600, timeout: 15_000 });
  },
};

interface StoredDevice extends PushDevice, PushTarget {}

const toDevice = ({ id, label, createdAt }: StoredDevice): PushDevice => ({ id, label, createdAt });
const deviceId = (endpoint: string) => 'd_' + createHash('sha256').update(endpoint).digest('hex').slice(0, 8);

export async function listDevices(storage: Storage): Promise<PushDevice[]> {
  const all = await storage.listDocs<StoredDevice>(PUSH, { limit: 100 });
  return all.map(toDevice).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}

/** A readable name from the browser's User-Agent. */
export function labelFromUserAgent(ua: string | undefined): string {
  const s = ua ?? '';
  if (/Android/i.test(s)) return /Mobile/i.test(s) ? 'Android phone' : 'Android tablet';
  if (/iPhone/i.test(s)) return 'iPhone';
  if (/iPad/i.test(s)) return 'iPad';
  if (/CrOS/i.test(s)) return 'Chromebook';
  if (/Windows/i.test(s)) return 'Windows PC';
  if (/Macintosh|Mac OS X/i.test(s)) return 'Mac';
  if (/Linux|X11/i.test(s)) return 'Linux PC';
  return 'This browser';
}

function text(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export async function subscribe(storage: Storage, input: unknown, label: unknown, userAgent: string | undefined): Promise<PushDevice> {
  const sub = (input ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  if (!/^https:\/\//i.test(endpoint) || endpoint.length > 2048) throw invalid('That is not a valid notification subscription: it needs an https endpoint.');
  const p256dh = text(sub.keys?.p256dh, 256);
  const auth = text(sub.keys?.auth, 256);
  if (!p256dh || !auth) throw invalid('That is not a valid notification subscription: its keys are missing.');
  const id = deviceId(endpoint);
  const existing = await storage.getDoc<StoredDevice>(PUSH, id);
  if (!existing && (await storage.listDocs<StoredDevice>(PUSH, { limit: 100 })).length >= MAX_DEVICES) {
    throw invalid(`There are already ${MAX_DEVICES} devices. Remove one first.`);
  }
  const stored: StoredDevice = {
    id, endpoint, keys: { p256dh, auth },
    label: text(label, 60) || existing?.label || labelFromUserAgent(userAgent),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };
  await storage.putDoc(PUSH, id, stored);
  return toDevice(stored);
}

export async function unsubscribe(storage: Storage, input: { id?: unknown; endpoint?: unknown }): Promise<void> {
  const id = typeof input.id === 'string' && input.id ? input.id : typeof input.endpoint === 'string' && input.endpoint ? deviceId(input.endpoint.trim()) : '';
  if (!id) throw invalid('Say which device: send its id or its endpoint.');
  await storage.deleteDoc(PUSH, id);
}

/** Sends to every device. A device the push service reports gone (404 or 410) is removed. */
export async function notifyAll(storage: Storage, sender: PushSender, payload: PushPayload): Promise<{ sent: number; failed: number }> {
  const body = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  for (const d of await storage.listDocs<StoredDevice>(PUSH, { limit: 100 })) {
    try {
      await sender.send({ endpoint: d.endpoint, keys: d.keys }, body);
      sent++;
    } catch (e) {
      failed++;
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await storage.deleteDoc(PUSH, d.id);
    }
  }
  return { sent, failed };
}
