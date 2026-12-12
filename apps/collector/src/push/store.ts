// The two tables behind timed notifications (task collector-push-schedule, #4906):
// subscriptions and pending alerts, in D1.
import type { PushLineParts, PushPlaceKind, PushTemplateId } from './templates.ts';
import {
  MAX_PENDING_PER_SUBSCRIPTION,
  MAX_SENDS_PER_DAY,
  type ParsedOwner,
  type ParsedSubscription,
} from './validate.ts';

const encoder = new TextEncoder();

/** A subscription's id: SHA-256 of its endpoint, hex. */
export async function subscriptionId(endpoint: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(endpoint)));
  let hex = '';
  for (const b of digest) hex += b.toString(16).padStart(2, '0');
  return hex;
}

function sameText(a: string, b: string): boolean {
  // Compares every character whatever the result, so timing does not leak a prefix.
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type SubscribeOutcome = 'created' | 'refreshed' | 'forbidden';

/**
 * Stores a subscription, or marks it seen again. An endpoint that is already stored with
 * a different secret is refused: only the browser that subscribed knows the real one.
 */
export async function saveSubscription(
  db: D1Database,
  sub: ParsedSubscription,
  nowMs: number,
): Promise<{ outcome: SubscribeOutcome; id: string }> {
  const id = await subscriptionId(sub.endpoint);
  const existing = await db
    .prepare('SELECT auth FROM push_subscriptions WHERE id = ?')
    .bind(id)
    .first<{ auth: string }>();
  if (existing) {
    if (!sameText(existing.auth, sub.auth)) return { outcome: 'forbidden', id };
    await db
      .prepare('UPDATE push_subscriptions SET seen_at = ?, p256dh = ? WHERE id = ?')
      .bind(nowMs, sub.p256dh, id)
      .run();
    return { outcome: 'refreshed', id };
  }
  const inserted = await db
    .prepare(
      'INSERT OR IGNORE INTO push_subscriptions (id, endpoint, p256dh, auth, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(id, sub.endpoint, sub.p256dh, sub.auth, nowMs, nowMs)
    .run();
  if (Number(inserted.meta?.changes ?? 0) === 1) {
    return { outcome: 'created', id };
  }

  // Lost an INSERT race against a concurrent subscribe for the same endpoint.
  const raced = await db
    .prepare('SELECT auth FROM push_subscriptions WHERE id = ?')
    .bind(id)
    .first<{ auth: string }>();
  if (!raced || !sameText(raced.auth, sub.auth)) {
    return { outcome: 'forbidden', id };
  }
  await db
    .prepare('UPDATE push_subscriptions SET seen_at = ?, p256dh = ? WHERE id = ?')
    .bind(nowMs, sub.p256dh, id)
    .run();
  return { outcome: 'refreshed', id };
}

/** The subscription's id when the endpoint is stored and the secret matches, else null. */
export async function findOwnedSubscription(
  db: D1Database,
  owner: ParsedOwner,
): Promise<string | null> {
  const id = await subscriptionId(owner.endpoint);
  const row = await db
    .prepare('SELECT auth FROM push_subscriptions WHERE id = ?')
    .bind(id)
    .first<{ auth: string }>();
  return row && sameText(row.auth, owner.auth) ? id : null;
}

export type ScheduleOutcome =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: 'pending-limit' };

/** Adds one pending alert unless the subscription already holds six. */
export async function addAlert(
  db: D1Database,
  subId: string,
  atMs: number,
  parts: PushLineParts,
  nowMs: number,
  newId: () => string = () => crypto.randomUUID(),
): Promise<ScheduleOutcome> {
  const id = newId();
  // One statement, so two requests at once cannot both slip under the limit.
  const res = await db
    .prepare(
      `INSERT INTO push_alerts (id, subscription_id, at_ms, template, ring, place_kind, place_name, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM push_alerts WHERE subscription_id = ?) < ?`,
    )
    .bind(
      id,
      subId,
      atMs,
      parts.template,
      parts.ring,
      parts.placeKind,
      parts.placeName,
      nowMs,
      subId,
      MAX_PENDING_PER_SUBSCRIPTION,
    )
    .run();
  return (res.meta.changes ?? 0) > 0 ? { ok: true, id } : { ok: false, reason: 'pending-limit' };
}

/** Cancels one alert of this subscription. False when there was none. */
export async function deleteAlert(db: D1Database, subId: string, id: string): Promise<boolean> {
  const res = await db
    .prepare('DELETE FROM push_alerts WHERE id = ? AND subscription_id = ?')
    .bind(id, subId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

/** Removes a subscription and every alert it holds. */
export async function deleteSubscription(db: D1Database, subId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM push_alerts WHERE subscription_id = ?').bind(subId),
    db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(subId),
  ]);
}

export interface DueAlert {
  readonly id: string;
  readonly subscriptionId: string;
  readonly atMs: number;
  readonly parts: PushLineParts;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

interface DueRow {
  id: string;
  subscription_id: string;
  at_ms: number;
  template: string;
  ring: string;
  place_kind: string;
  place_name: string | null;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
}

/** Alerts whose time has come, earliest first. */
export async function dueAlerts(db: D1Database, nowMs: number, limit: number): Promise<DueAlert[]> {
  const res = await db
    .prepare(
      `SELECT a.id, a.subscription_id, a.at_ms, a.template, a.ring, a.place_kind, a.place_name,
              s.endpoint, s.p256dh, s.auth
       FROM push_alerts a LEFT JOIN push_subscriptions s ON s.id = a.subscription_id
       WHERE a.at_ms <= ? ORDER BY a.at_ms LIMIT ?`,
    )
    .bind(nowMs, limit)
    .all<DueRow>();
  return res.results.map((r) => ({
    id: r.id,
    subscriptionId: r.subscription_id,
    atMs: r.at_ms,
    parts: {
      template: r.template as PushTemplateId,
      ring: r.ring,
      placeKind: r.place_kind as PushPlaceKind,
      placeName: r.place_name,
    },
    endpoint: r.endpoint ?? '',
    p256dh: r.p256dh ?? '',
    auth: r.auth ?? '',
  }));
}

/**
 * Takes an alert out of the table. True for exactly one caller, so an alert is sent at
 * most once even if two scheduled runs overlap.
 */
export async function claimAlert(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM push_alerts WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

/** Counts one send against today's limit. False when today's three are used up. */
export async function takeDailySend(
  db: D1Database,
  subId: string,
  nowMs: number,
): Promise<boolean> {
  const day = Math.floor(nowMs / 86_400_000);
  const res = await db
    .prepare(
      `UPDATE push_subscriptions
       SET sent_count = CASE WHEN sent_day = ? THEN sent_count + 1 ELSE 1 END, sent_day = ?
       WHERE id = ? AND (sent_day <> ? OR sent_count < ?)`,
    )
    .bind(day, day, subId, day, MAX_SENDS_PER_DAY)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

/** Subscriptions not seen for this long, and holding no alerts, are forgotten. */
export const SUBSCRIPTION_IDLE_MS = 60 * 86_400_000;

export async function sweepIdleSubscriptions(db: D1Database, nowMs: number): Promise<number> {
  const res = await db
    .prepare(
      `DELETE FROM push_subscriptions
       WHERE seen_at < ? AND id NOT IN (SELECT subscription_id FROM push_alerts)`,
    )
    .bind(nowMs - SUBSCRIPTION_IDLE_MS)
    .run();
  return res.meta.changes ?? 0;
}
