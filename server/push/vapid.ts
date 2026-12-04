// The server's VAPID key pair, made on first use and kept in .env. Only the public key is ever returned.
import { generateVAPIDKeys } from 'web-push';
import { getKey, setKey } from '../config.ts';

const PUBLIC = 'VAPID_PUBLIC_KEY';
const PRIVATE = 'VAPID_PRIVATE_KEY';

/** Not a real address: push services only need something well-formed, and the person's own is never used. */
export const VAPID_SUBJECT = 'mailto:sidera@localhost.invalid';

export function vapidKeys(): { publicKey: string; privateKey: string } {
  let publicKey = getKey(PUBLIC);
  let privateKey = getKey(PRIVATE);
  if (!publicKey || !privateKey) {
    ({ publicKey, privateKey } = generateVAPIDKeys());
    setKey(PUBLIC, publicKey);
    setKey(PRIVATE, privateKey);
  }
  return { publicKey, privateKey };
}
