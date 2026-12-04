// web-push ships no type declarations; this covers the part Sidera uses.
declare module 'web-push' {
  export interface PushSubscriptionLike { endpoint: string; keys: { p256dh: string; auth: string } }
  export interface SendOptions {
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
    TTL?: number;
    timeout?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    topic?: string;
  }
  export class WebPushError extends Error {
    statusCode: number;
    headers: Record<string, string>;
    body: string;
    endpoint: string;
  }
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(subscription: PushSubscriptionLike, payload?: string | Buffer | null, options?: SendOptions): Promise<{ statusCode: number; body: string; headers: Record<string, string> }>;
}
