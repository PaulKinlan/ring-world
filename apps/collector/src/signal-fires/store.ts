// D1 storage, per-identity limits, proximity checks, scheduled cleanup, and 10k-fire size
// estimate for G2 shared signal fires (`apps/collector/src/signal-fires/store.ts`, #4927).
import { deltaPosS, type RingPos } from '@arcward/core';
import { checkDualRateLimit, HourlyQuotaLimiter, hourlyQuota } from '../lib/rate-limit.ts';
import {
  checkSignalFirePostInput,
  SIGNAL_FIRES_BURN_S,
  SIGNAL_FIRES_FEED_S,
  SIGNAL_FIRES_HOURLY_LIMIT_AGENT,
  SIGNAL_FIRES_HOURLY_LIMIT_HUMAN,
  SIGNAL_FIRES_MAX_LEFT_S,
  SIGNAL_FIRES_MAX_PER_AUTHOR,
  SIGNAL_FIRES_MAX_PER_RING,
  SIGNAL_FIRES_MIN_SPACING_M,
  type SignalFireRingBounds,
} from './validate.ts';

/** Per-author sliding 1-hour signal-fire write quota (`24/hr` human, `8/hr` agent). */
export class HourlyFireRateLimiter extends HourlyQuotaLimiter {
  constructor(
    humanLimit = SIGNAL_FIRES_HOURLY_LIMIT_HUMAN,
    agentLimit = SIGNAL_FIRES_HOURLY_LIMIT_AGENT,
    maxKeys = 10_000,
  ) {
    super(
      typeof humanLimit === 'number' && Number.isFinite(humanLimit)
        ? Math.max(1, Math.floor(humanLimit))
        : SIGNAL_FIRES_HOURLY_LIMIT_HUMAN,
      typeof agentLimit === 'number' && Number.isFinite(agentLimit)
        ? Math.max(1, Math.floor(agentLimit))
        : SIGNAL_FIRES_HOURLY_LIMIT_AGENT,
      maxKeys,
    );
  }
}

/** Public representation of one fire. Never includes player/author identity. */
export interface PublicSignalFire {
  readonly id: string;
  readonly pos: RingPos;
  readonly litAtS: number;
  readonly burnsOutAtS: number;
}

export interface SignalFireAuthor {
  readonly id: string;
  readonly kind: 'human' | 'agent';
}

export interface SignalFireMutationOptions {
  readonly ring: SignalFireRingBounds;
  readonly limiter?: HourlyFireRateLimiter;
  readonly ipLimiter?: HourlyFireRateLimiter;
  readonly identityBinding?: RateLimit;
  readonly ipBinding?: RateLimit;
  readonly ipKey?: string;
  readonly nowMs?: () => number;
  readonly generateId?: () => string;
}

export type SignalFireRejectCode =
  | 'invalid_input'
  | 'out-of-bounds'
  | 'limit'
  | 'too-close'
  | 'ring-full'
  | 'unknown-fire'
  | 'burnt-out'
  | 'rate_limited';

export type LightSignalFireResult =
  | { readonly ok: true; readonly status: 201; readonly fire: PublicSignalFire }
  | {
      readonly ok: false;
      readonly status: 400 | 409 | 429;
      readonly code: SignalFireRejectCode;
      readonly error: string;
    };

export type FeedSignalFireResult =
  | { readonly ok: true; readonly status: 200; readonly fire: PublicSignalFire }
  | {
      readonly ok: false;
      readonly status: 404 | 409 | 429;
      readonly code: SignalFireRejectCode;
      readonly error: string;
    };

export interface SignalFiresSizeEstimate {
  readonly fireCount: number;
  readonly avgJsonBytesPerFire: number;
  readonly totalJsonBytes: number;
  readonly totalJsonKiB: number;
  readonly estimatedGzipBytes: number;
  readonly avgD1BytesPerRowWithIndexes: number;
  readonly estimatedD1Bytes: number;
  readonly estimatedD1MiB: number;
}

interface FireDbRow {
  fire_id: string;
  author_id?: string;
  pos_ts0: number;
  pos_s: number;
  pos_u: number;
  pos_h: number;
  lit_at_s: number;
  burns_out_at_s: number;
}

function rowToPublicFire(row: FireDbRow): PublicSignalFire {
  return {
    id: String(row.fire_id),
    pos: {
      ts0: Number(row.pos_ts0),
      s: Number(row.pos_s),
      u: Number(row.pos_u),
      h: Number(row.pos_h),
    },
    litAtS: Number(row.lit_at_s),
    burnsOutAtS: Number(row.burns_out_at_s),
  };
}

function defaultFireId(): string {
  return `sf-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

async function enforceFireWriteQuota(
  author: SignalFireAuthor,
  opts: Pick<
    SignalFireMutationOptions,
    'limiter' | 'ipLimiter' | 'identityBinding' | 'ipBinding' | 'ipKey' | 'nowMs'
  >,
): Promise<boolean> {
  const nowMs = Math.floor((opts.nowMs ?? Date.now)());
  const ipKey = opts.ipKey ?? 'ip:anonymous';
  const rl = await checkDualRateLimit({
    identityMemory: opts.limiter
      ? hourlyQuota(opts.limiter, author.id, author.kind, nowMs)
      : undefined,
    ipMemory: opts.ipLimiter ? hourlyQuota(opts.ipLimiter, ipKey, author.kind, nowMs) : undefined,
    identityBinding: { binding: opts.identityBinding, key: `fires:id:${author.id}` },
    ipBinding: { binding: opts.ipBinding, key: `fires:ip:${ipKey}` },
  });
  return rl.allowed;
}

function fireDistanceM(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  return Math.hypot(ds, b.u - a.u, b.h - a.h);
}

/** Lights a position-only shared fire after validating S2 quotas, per-author limit (3), and 50 m spacing. */
export async function lightSharedSignalFire(
  db: D1Database,
  ringKey: string,
  author: SignalFireAuthor,
  rawBody: unknown,
  opts: SignalFireMutationOptions,
): Promise<LightSignalFireResult> {
  if (!(await enforceFireWriteQuota(author, opts))) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      error: 'hourly signal-fire write limit exceeded',
    };
  }

  const parsed = checkSignalFirePostInput(rawBody, opts.ring);
  if (!parsed.ok) {
    const outOfBounds = parsed.error.startsWith('out-of-bounds:');
    return {
      ok: false,
      status: 400,
      code: outOfBounds ? 'out-of-bounds' : 'invalid_input',
      error: parsed.error,
    };
  }

  const nowS = Math.floor((opts.nowMs ?? Date.now)() / 1000);
  const { pos } = parsed.value;

  const activeRows = await db
    .prepare(
      `SELECT fire_id, author_id, pos_ts0, pos_s, pos_u, pos_h, lit_at_s, burns_out_at_s
       FROM signal_fires
       WHERE ring_key = ?1 AND lit_at_s <= ?2 AND burns_out_at_s > ?2
       ORDER BY seq ASC`,
    )
    .bind(ringKey, nowS)
    .all<FireDbRow>();

  const rows = activeRows.results ?? [];
  let authorCount = 0;
  for (const row of rows) {
    if (row.author_id === author.id) authorCount += 1;
    const existingPos: RingPos = {
      ts0: Number(row.pos_ts0),
      s: Number(row.pos_s),
      u: Number(row.pos_u),
      h: Number(row.pos_h),
    };
    if (fireDistanceM(pos, existingPos, opts.ring.circumferenceM) < SIGNAL_FIRES_MIN_SPACING_M) {
      return {
        ok: false,
        status: 409,
        code: 'too-close',
        error: `another fire is already alight within ${SIGNAL_FIRES_MIN_SPACING_M} m`,
      };
    }
  }
  if (authorCount >= SIGNAL_FIRES_MAX_PER_AUTHOR) {
    return {
      ok: false,
      status: 409,
      code: 'limit',
      error: `identity already has ${SIGNAL_FIRES_MAX_PER_AUTHOR} alight fires on this ring`,
    };
  }
  if (rows.length >= SIGNAL_FIRES_MAX_PER_RING) {
    return {
      ok: false,
      status: 409,
      code: 'ring-full',
      error: `ring already has ${SIGNAL_FIRES_MAX_PER_RING} alight fires`,
    };
  }

  const fireId = (opts.generateId ?? defaultFireId)();
  const burnsOutAtS = nowS + SIGNAL_FIRES_BURN_S;

  const insertRes = await db
    .prepare(
      `INSERT INTO signal_fires
        (ring_key, fire_id, author_id, pos_ts0, pos_s, pos_u, pos_h, lit_at_s, burns_out_at_s, fed_count, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10
       WHERE (
         SELECT COUNT(*)
         FROM signal_fires
         WHERE ring_key = ?1 AND author_id = ?3 AND lit_at_s <= ?8 AND burns_out_at_s > ?8
       ) < ?11
         AND (
         SELECT COUNT(*)
         FROM signal_fires
         WHERE ring_key = ?1 AND lit_at_s <= ?8 AND burns_out_at_s > ?8
       ) < ?12`,
    )
    .bind(
      ringKey,
      fireId,
      author.id,
      pos.ts0,
      pos.s,
      pos.u,
      pos.h,
      nowS,
      burnsOutAtS,
      nowS,
      SIGNAL_FIRES_MAX_PER_AUTHOR,
      SIGNAL_FIRES_MAX_PER_RING,
    )
    .run();

  if (Number(insertRes.meta?.changes ?? 0) === 0) {
    const authorRow = await db
      .prepare(
        `SELECT COUNT(*) AS n
         FROM signal_fires
         WHERE ring_key = ?1 AND author_id = ?2 AND lit_at_s <= ?3 AND burns_out_at_s > ?3`,
      )
      .bind(ringKey, author.id, nowS)
      .first<{ n: number }>();
    if (Number(authorRow?.n ?? 0) >= SIGNAL_FIRES_MAX_PER_AUTHOR) {
      return {
        ok: false,
        status: 409,
        code: 'limit',
        error: `identity already has ${SIGNAL_FIRES_MAX_PER_AUTHOR} alight fires on this ring`,
      };
    }
    return {
      ok: false,
      status: 409,
      code: 'ring-full',
      error: `ring already has ${SIGNAL_FIRES_MAX_PER_RING} alight fires`,
    };
  }

  return {
    ok: true,
    status: 201,
    fire: {
      id: fireId,
      pos,
      litAtS: nowS,
      burnsOutAtS,
    },
  };
}

/** Feeds an existing alight fire on the ring, extending its burn up to 24 hours past `nowS`. */
export async function feedSharedSignalFire(
  db: D1Database,
  ringKey: string,
  fireId: string,
  author: SignalFireAuthor,
  opts: Omit<SignalFireMutationOptions, 'ring' | 'generateId'>,
): Promise<FeedSignalFireResult> {
  if (!(await enforceFireWriteQuota(author, opts))) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      error: 'hourly signal-fire write limit exceeded',
    };
  }

  const nowS = Math.floor((opts.nowMs ?? Date.now)() / 1000);
  const row = await db
    .prepare(
      `SELECT fire_id, pos_ts0, pos_s, pos_u, pos_h, lit_at_s, burns_out_at_s
       FROM signal_fires
       WHERE ring_key = ?1 AND fire_id = ?2
       LIMIT 1`,
    )
    .bind(ringKey, fireId)
    .first<FireDbRow>();

  if (!row) {
    return { ok: false, status: 404, code: 'unknown-fire', error: 'fire not found on this ring' };
  }
  const litAtS = Number(row.lit_at_s);
  const currentBurnsOutAtS = Number(row.burns_out_at_s);
  if (!(nowS >= litAtS && nowS < currentBurnsOutAtS)) {
    return { ok: false, status: 409, code: 'burnt-out', error: 'that fire has already burnt out' };
  }

  const nextBurnsOutAtS = Math.min(
    currentBurnsOutAtS + SIGNAL_FIRES_FEED_S,
    nowS + SIGNAL_FIRES_MAX_LEFT_S,
  );
  const update = await db
    .prepare(
      `UPDATE signal_fires
       SET burns_out_at_s = ?1, fed_count = fed_count + 1
       WHERE ring_key = ?2 AND fire_id = ?3 AND burns_out_at_s > ?4`,
    )
    .bind(nextBurnsOutAtS, ringKey, fireId, nowS)
    .run();

  if (Number(update.meta?.changes ?? 1) === 0) {
    return { ok: false, status: 409, code: 'burnt-out', error: 'that fire has already burnt out' };
  }

  return {
    ok: true,
    status: 200,
    fire: {
      ...rowToPublicFire(row),
      burnsOutAtS: nextBurnsOutAtS,
    },
  };
}

/**
 * Lists currently alight fires on a ring (oldest first, capped at 4,096).
 * Deliberately omits `author_id` from both SQL selection and returned records.
 */
export async function listAlightSharedSignalFires(
  db: D1Database,
  ringKey: string,
  nowS = Math.floor(Date.now() / 1000),
): Promise<PublicSignalFire[]> {
  const res = await db
    .prepare(
      `SELECT fire_id, pos_ts0, pos_s, pos_u, pos_h, lit_at_s, burns_out_at_s
       FROM signal_fires
       WHERE ring_key = ?1 AND lit_at_s <= ?2 AND burns_out_at_s > ?2
       ORDER BY seq ASC
       LIMIT ?3`,
    )
    .bind(ringKey, Math.floor(nowS), SIGNAL_FIRES_MAX_PER_RING)
    .all<FireDbRow>();
  return (res.results ?? []).map(rowToPublicFire);
}

/** Removes all burnt-out fires (`burns_out_at_s <= nowS`); called by Worker `scheduled()`. */
export async function purgeExpiredSignalFires(
  db: D1Database,
  nowS = Math.floor(Date.now() / 1000),
): Promise<number> {
  const res = await db
    .prepare('DELETE FROM signal_fires WHERE burns_out_at_s <= ?1')
    .bind(Math.floor(nowS))
    .run();
  return Number(res.meta?.changes ?? 0);
}

/**
 * Estimates wire JSON and D1 SQLite storage footprint for `fireCount` fires (default `10,000`)
 * from actual serialized public fire bytes and D1 B-tree row + 3-index overhead.
 */
export function estimateSignalFiresSize(fireCount = 10_000): SignalFiresSizeEstimate {
  const count = Math.max(0, Math.floor(fireCount));
  const sample: PublicSignalFire = {
    id: 'sf-1234567890abcdef',
    pos: { ts0: 12345, s: 42.125, u: -185.5, h: 124.25 },
    litAtS: 1_797_000_000,
    burnsOutAtS: 1_797_043_200,
  };
  const avgJsonBytesPerFire = new TextEncoder().encode(JSON.stringify(sample)).byteLength + 1;
  const envelopeBytes = 64;
  const totalJsonBytes = count * avgJsonBytesPerFire + (count > 0 ? envelopeBytes : 0);
  // Compact repeating JSON keys (`id`, `pos`, `ts0`, `litAtS`, `burnsOutAtS`) compress ~3x under gzip/brotli.
  const estimatedGzipBytes = Math.ceil(totalJsonBytes / 3);
  // Table row (~140 B incl. author_id + numeric columns) + PK + 3 secondary indexes (~180 B) ≈ 320 B/row.
  const avgD1BytesPerRowWithIndexes = 320;
  const estimatedD1Bytes = count * avgD1BytesPerRowWithIndexes;
  return {
    fireCount: count,
    avgJsonBytesPerFire,
    totalJsonBytes,
    totalJsonKiB: Number((totalJsonBytes / 1024).toFixed(1)),
    estimatedGzipBytes,
    avgD1BytesPerRowWithIndexes,
    estimatedD1Bytes,
    estimatedD1MiB: Number((estimatedD1Bytes / (1024 * 1024)).toFixed(2)),
  };
}
