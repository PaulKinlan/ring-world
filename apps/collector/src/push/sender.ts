// The 5-minute push schedule (task collector-push-schedule, #4906, #5419): send what is due,
// delete it, and forget subscriptions the browser has dropped.
import type { Env } from '../env.ts';
import { worldDb } from '../lib/d1.ts';
import {
  claimAlert,
  deleteSubscription,
  dueAlerts,
  sweepIdleSubscriptions,
  takeDailySend,
} from './store.ts';
import { buildPushLine } from './templates.ts';
import { base64UrlDecode, importVapidKeys, sendPush, type VapidKeys } from './webpush.ts';

/** The schedule that runs `runDuePush` (wrangler.jsonc `triggers.crons`). */
export const PUSH_CRON = '*/5 * * * *';

/** Alerts handled in one run; the rest wait a minute. Keeps a run well inside request limits. */
export const MAX_SENDS_PER_RUN = 20;
/** An alert this late is dropped unsent: "eclipse soon" an hour after it is not worth a buzz. */
export const STALE_AFTER_MS = 30 * 60_000;
/** How long a push service may hold a message for a device that is offline. */
export const PUSH_TTL_S = 15 * 60;
/** What push services are told about who sends: a URL, never a person's address. */
export const DEFAULT_VAPID_SUBJECT = 'https://arcward.app';

export interface PushRunResult {
  readonly due: number;
  readonly sent: number;
  /** Dropped unsent: too late, over the daily limit, or no longer a valid line. */
  readonly dropped: number;
  readonly failed: number;
  /** Subscriptions removed because the browser unsubscribed. */
  readonly gone: number;
  readonly configured: boolean;
}

export interface PushRunOptions {
  readonly fetcher?: typeof fetch;
  /** For tests: skip reading the secret. */
  readonly vapid?: VapidKeys | null;
}

let cachedKeys: { secret: string; keys: VapidKeys | null } | undefined;

/** The signing keys from the Worker secret, imported once per isolate. */
export async function vapidKeysFor(env: Env): Promise<VapidKeys | null> {
  const secret = env.PUSH_VAPID_PRIVATE_KEY;
  if (typeof secret !== 'string' || secret.length === 0) return null;
  if (cachedKeys?.secret === secret) return cachedKeys.keys;
  const keys = await importVapidKeys(secret);
  cachedKeys = { secret, keys };
  return keys;
}

function vapidSubject(env: Env): string {
  const s = env.PUSH_VAPID_SUBJECT;
  return typeof s === 'string' && /^https:\/\/[a-z0-9.-]+\/?$/.test(s) ? s : DEFAULT_VAPID_SUBJECT;
}

/** Sends every alert that is due at `nowMs`. Each is deleted before it is sent: at most once. */
export async function runDuePush(
  env: Env,
  nowMs: number,
  opts: PushRunOptions = {},
): Promise<PushRunResult> {
  const db = worldDb(env);
  const vapid = opts.vapid !== undefined ? opts.vapid : await vapidKeysFor(env);
  const due = await dueAlerts(db, nowMs, MAX_SENDS_PER_RUN);
  let sent = 0;
  let dropped = 0;
  let failed = 0;
  let gone = 0;
  const goneSubs = new Set<string>();
  for (const alert of due) {
    if (!(await claimAlert(db, alert.id))) continue;
    if (goneSubs.has(alert.subscriptionId)) {
      dropped += 1;
      continue;
    }
    const line = buildPushLine(alert.parts);
    const p256dh = base64UrlDecode(alert.p256dh);
    const auth = base64UrlDecode(alert.auth);
    if (!vapid || !line || !alert.endpoint || !p256dh || !auth) {
      dropped += 1;
      continue;
    }
    if (nowMs - alert.atMs > STALE_AFTER_MS) {
      dropped += 1;
      continue;
    }
    if (!(await takeDailySend(db, alert.subscriptionId, nowMs))) {
      dropped += 1;
      continue;
    }
    const result = await sendPush(
      {
        endpoint: alert.endpoint,
        keys: { p256dh, auth },
        payload: { v: 1, title: line.title, body: line.body, path: line.path, tag: line.tag },
        ttlS: PUSH_TTL_S,
      },
      vapid,
      vapidSubject(env),
      nowMs,
      opts.fetcher,
    );
    if (result.ok) {
      sent += 1;
    } else if (result.gone) {
      gone += 1;
      goneSubs.add(alert.subscriptionId);
      await deleteSubscription(db, alert.subscriptionId);
    } else {
      failed += 1;
    }
  }
  // Once an hour is plenty for the sweep.
  if (Math.floor(nowMs / 60_000) % 60 === 0) await sweepIdleSubscriptions(db, nowMs);
  const out = { due: due.length, sent, dropped, failed, gone, configured: vapid !== null };
  if (due.length > 0) console.log(JSON.stringify({ arcward: 'push-run', ...out }));
  return out;
}
