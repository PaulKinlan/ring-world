// The server side of notifications, as the page sees it (task web-ring-alerts, #4907):
// the routes of apps/collector/src/push. A caller proves a subscription is its own with the
// endpoint and its secret; nothing else identifies the player.
import type { PlannedAlert } from './model.ts';

/** What `PushSubscription.toJSON()` gives. */
export interface SubscriptionJson {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

export type ScheduleResult =
  | { readonly ok: true; readonly id: string }
  /** `full`: six are pending already. `gone`: the server does not know this subscription. */
  | { readonly ok: false; readonly reason: 'full' | 'gone' | 'refused' | 'offline' };

export interface PushApi {
  /** The server's public signing key, or null when notifications are not set up. */
  publicKey(): Promise<string | null>;
  subscribe(sub: SubscriptionJson): Promise<boolean>;
  schedule(sub: SubscriptionJson, alert: PlannedAlert): Promise<ScheduleResult>;
  cancel(sub: SubscriptionJson, id: string): Promise<boolean>;
  /** Deletes the subscription and every alert it holds. */
  unsubscribe(sub: SubscriptionJson): Promise<boolean>;
}

export function createPushApi(fetcher: typeof fetch = (...args) => fetch(...args)): PushApi {
  const send = async (method: string, path: string, body?: unknown): Promise<Response | null> => {
    try {
      return await fetcher(path, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
    } catch {
      return null;
    }
  };
  const owner = (sub: SubscriptionJson) => ({ endpoint: sub.endpoint, auth: sub.keys.auth });
  return {
    async publicKey() {
      const res = await send('GET', '/_/push/key');
      if (!res?.ok) return null;
      try {
        const body = (await res.json()) as { publicKey?: unknown };
        return typeof body.publicKey === 'string' && /^[\w-]{80,100}$/.test(body.publicKey)
          ? body.publicKey
          : null;
      } catch {
        return null;
      }
    },
    async subscribe(sub) {
      const res = await send('POST', '/_/push/subscribe', {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      });
      return res?.ok === true;
    },
    async schedule(sub, alert) {
      const res = await send('POST', '/_/push/schedule', {
        ...owner(sub),
        atMs: alert.atMs,
        template: alert.template,
        ring: alert.ring,
        place: alert.place,
      });
      if (!res) return { ok: false, reason: 'offline' };
      if (res.status === 409) return { ok: false, reason: 'full' };
      if (res.status === 403) return { ok: false, reason: 'gone' };
      if (!res.ok) return { ok: false, reason: 'refused' };
      try {
        const body = (await res.json()) as { id?: unknown };
        return typeof body.id === 'string'
          ? { ok: true, id: body.id }
          : { ok: false, reason: 'refused' };
      } catch {
        return { ok: false, reason: 'refused' };
      }
    },
    async cancel(sub, id) {
      const res = await send('DELETE', `/_/push/schedule/${encodeURIComponent(id)}`, owner(sub));
      return res?.ok === true;
    },
    async unsubscribe(sub) {
      const res = await send('DELETE', '/_/push/subscription', owner(sub));
      return res?.ok === true;
    },
  };
}
