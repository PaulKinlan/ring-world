// D1 persistence for shared ring fault repairs (#4937, design 55 / idea G5).
// Strictly parameterized SQL, per-ring salted SHA-256 identity hashes (zero raw player IDs,
// zero contributor rankings/rewards), rolling hourly work caps, and atomic single-completion
// guarantees via `WHERE completed = 0` + `UNIQUE (ring_key, fault_id)` notice constraint.
import type { RingFault, RingFaultId, RingFaultKind, RingKey } from '@arcward/core';
import type { RingRepairCompletionNotice } from './notices.ts';
import type { ResolvedRingFaultCatalog } from './ring.ts';
import { MAX_WORK_PER_IDENTITY_PER_HOUR, WORK_CAP_WINDOW_MS } from './validate.ts';

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Computes a per-ring salted SHA-256 digest of a server-issued `playerId` for rolling
 * hourly work-cap accounting without storing raw identities or enabling contributor rankings.
 */
export async function hashRepairIdentity(ringKey: RingKey, playerId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`ring-repair-v1:${ringKey}:${playerId}`),
  );
  return toHex(digest);
}

export interface SharedFaultProgress {
  readonly id: RingFaultId;
  readonly kind: RingFaultKind;
  readonly workNeeded: number;
  readonly workDone: number;
  readonly completed: boolean;
  readonly completedAt: number | null;
}

export interface RingRepairsDocument {
  readonly version: 1;
  readonly ring: {
    readonly name: string;
    readonly ringKey: RingKey;
    readonly condition: string;
    readonly light: string;
  };
  /** Canonical sorted list of permanently repaired fault ids (compact `RepairSet` payload). */
  readonly repaired: readonly RingFaultId[];
  readonly faults: readonly SharedFaultProgress[];
  readonly latestSeq: number;
  readonly notices: readonly RingRepairCompletionNotice[];
}

export type RecordRepairWorkResult =
  | {
      readonly ok: true;
      readonly faultId: RingFaultId;
      readonly workAdded: number;
      readonly workDone: number;
      readonly workNeeded: number;
      readonly completed: boolean;
      readonly justCompleted: boolean;
      readonly completedAt: number | null;
      readonly remainingInHour: number;
      readonly capPerHour: number;
      readonly repaired: readonly RingFaultId[];
      readonly notice: RingRepairCompletionNotice | null;
    }
  | {
      readonly ok: false;
      readonly status: 409 | 429;
      readonly code: 'already_repaired' | 'work_cap_exceeded';
      readonly error: string;
      readonly faultId: RingFaultId;
      readonly completed?: boolean;
      readonly completedAt?: number | null;
      readonly repaired?: readonly RingFaultId[];
      readonly remainingInHour?: number;
      readonly capPerHour?: number;
      readonly retryAfterS?: number;
    };

interface FaultRow {
  readonly fault_id: string;
  readonly work_done: number;
  readonly completed: number;
  readonly completed_at: number | null;
}

interface NoticeRow {
  readonly seq: number;
  readonly fault_id: string;
  readonly fault_kind: string;
  readonly completed_at: number;
}

interface CapRow {
  readonly used: number | null;
  readonly oldest: number | null;
}

function sortFaultIds(ids: Iterable<RingFaultId>): RingFaultId[] {
  return Array.from(ids).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function readCompletedFaultIds(db: D1Database, ringKey: RingKey): Promise<RingFaultId[]> {
  const res = await db
    .prepare(
      'SELECT fault_id FROM ring_repair_faults WHERE ring_key = ?1 AND completed = 1 ORDER BY fault_id ASC',
    )
    .bind(ringKey)
    .all<{ readonly fault_id: string }>();
  const rows = res.results ?? [];
  const ids: RingFaultId[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r?.fault_id) ids.push(r.fault_id);
  }
  return sortFaultIds(ids);
}

/** Reads completion notices strictly newer than `sinceSeq` for `ringKey`. */
export async function readRepairNoticesSince(
  db: D1Database,
  ringKey: RingKey,
  sinceSeq: number,
  repairedCache?: readonly RingFaultId[],
): Promise<{
  readonly latestSeq: number;
  readonly repaired: readonly RingFaultId[];
  readonly notices: readonly RingRepairCompletionNotice[];
}> {
  const repaired = repairedCache ?? (await readCompletedFaultIds(db, ringKey));
  const latestRow = await db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM ring_repair_notices WHERE ring_key = ?1')
    .bind(ringKey)
    .first<{ readonly max_seq: number }>();
  const latestSeq = Number(latestRow?.max_seq ?? 0);

  const res = await db
    .prepare(
      'SELECT seq, fault_id, fault_kind, completed_at FROM ring_repair_notices WHERE ring_key = ?1 AND seq > ?2 ORDER BY seq ASC LIMIT 64',
    )
    .bind(ringKey, sinceSeq)
    .all<NoticeRow>();
  const rows = res.results ?? [];
  const notices: RingRepairCompletionNotice[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    notices.push({
      seq: Number(row.seq),
      ringKey,
      faultId: row.fault_id,
      faultKind: row.fault_kind as RingFaultKind,
      completedAt: Number(row.completed_at),
      repaired,
    });
  }
  return { latestSeq, repaired, notices };
}

/** The serializable catalog subset needed by the stream; no seed, map or second worldgen. */
export type SnapshotCatalog = Pick<ResolvedRingFaultCatalog, 'name' | 'ringKey' | 'faults'> & {
  spec: { condition: string; light: { kind: string } };
};

/** Reads the complete public repair document for `catalog` (zero contributor identities). */
export async function readRingRepairs(
  db: D1Database,
  catalog: SnapshotCatalog,
  sinceSeq = 0,
): Promise<RingRepairsDocument> {
  const res = await db
    .prepare(
      'SELECT fault_id, work_done, completed, completed_at FROM ring_repair_faults WHERE ring_key = ?1',
    )
    .bind(catalog.ringKey)
    .all<FaultRow>();

  const rowByFault = new Map<string, FaultRow>();
  for (const row of res.results ?? []) {
    rowByFault.set(row.fault_id, row);
  }

  const repairedSet = new Set<RingFaultId>();
  const faults: SharedFaultProgress[] = [];
  for (let i = 0; i < catalog.faults.length; i++) {
    const f = catalog.faults[i];
    if (!f) continue;
    const row = rowByFault.get(f.id);
    const completed = row ? Number(row.completed) === 1 : false;
    const workDone = completed
      ? f.workNeeded
      : Math.min(f.workNeeded, Math.max(0, Number(row?.work_done ?? 0)));
    const completedAt = completed && row?.completed_at !== null ? Number(row?.completed_at) : null;
    if (completed) repairedSet.add(f.id);
    faults.push({
      id: f.id,
      kind: f.kind,
      workNeeded: f.workNeeded,
      workDone,
      completed,
      completedAt,
    });
  }

  const repaired = sortFaultIds(repairedSet);
  const { latestSeq, notices } = await readRepairNoticesSince(
    db,
    catalog.ringKey,
    sinceSeq,
    repaired,
  );

  return {
    version: 1,
    ring: {
      name: catalog.name,
      ringKey: catalog.ringKey,
      condition: catalog.spec.condition,
      light: catalog.spec.light.kind,
    },
    repaired,
    faults,
    latestSeq,
    notices,
  };
}

/**
 * Atomically records `amount` work units toward `fault` on `ringKey`:
 * - Refuses already-repaired faults (`409 already_repaired`).
 * - Enforces the per-identity rolling 1-hour work cap (`429 work_cap_exceeded`).
 * - Guarantees strictly ONE completion record & notice even under simultaneous completion races.
 */
export async function recordRingRepairWork(
  db: D1Database,
  ringKey: RingKey,
  fault: RingFault,
  identityHash: string,
  amount: number,
  nowMs: number,
  capPerHour = MAX_WORK_PER_IDENTITY_PER_HOUR,
): Promise<RecordRepairWorkResult> {
  // 1. Fast permanent-completion guard (no quota spent if already repaired).
  const existing = await db
    .prepare(
      'SELECT work_done, completed, completed_at FROM ring_repair_faults WHERE ring_key = ?1 AND fault_id = ?2',
    )
    .bind(ringKey, fault.id)
    .first<FaultRow>();

  if (existing && Number(existing.completed) === 1) {
    const repaired = await readCompletedFaultIds(db, ringKey);
    return {
      ok: false,
      status: 409,
      code: 'already_repaired',
      error: `fault ${fault.id} is already permanently repaired`,
      faultId: fault.id,
      completed: true,
      completedAt: existing.completed_at !== null ? Number(existing.completed_at) : null,
      repaired,
    };
  }

  // 2. Atomically reserve rolling 1-hour work cap per identity before mutating fault work (#5277).
  const windowStart = nowMs - WORK_CAP_WINDOW_MS;
  const reserved = await db
    .prepare(
      `INSERT INTO ring_repair_work_log (ring_key, fault_id, identity_hash, amount, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE (
         SELECT COALESCE(SUM(amount), 0)
         FROM ring_repair_work_log
         WHERE identity_hash = ?3 AND created_at > ?6
       ) + ?4 <= ?7
       RETURNING id`,
    )
    .bind(ringKey, fault.id, identityHash, amount, nowMs, windowStart, capPerHour)
    .first<{ readonly id: number }>();

  if (!reserved) {
    const capRow = await db
      .prepare(
        'SELECT COALESCE(SUM(amount), 0) AS used, MIN(created_at) AS oldest FROM ring_repair_work_log WHERE identity_hash = ?1 AND created_at > ?2',
      )
      .bind(identityHash, windowStart)
      .first<CapRow>();
    const usedInHour = Number(capRow?.used ?? 0);
    const oldest =
      capRow?.oldest !== null && capRow?.oldest !== undefined ? Number(capRow.oldest) : nowMs;
    const retryAfterS = Math.max(1, Math.ceil((oldest + WORK_CAP_WINDOW_MS - nowMs) / 1000));
    return {
      ok: false,
      status: 429,
      code: 'work_cap_exceeded',
      error: `hourly repair work cap (${capPerHour}/hr) reached for this identity`,
      faultId: fault.id,
      remainingInHour: Math.max(0, capPerHour - usedInHour),
      capPerHour,
      retryAfterS,
    };
  }

  // 3. Upsert fault row, then atomically increment work_done and flip completed = 1 in a single
  //    SQL statement (`WHERE completed = 0 RETURNING ...`). Under simultaneous completion races,
  //    SQLite serializes the write so strictly ONE request observes `completed = 1` and the loser
  //    receives `null` -> release reserved quota row and return `409 already_repaired`.
  let updatedRow: FaultRow | null;
  try {
    await db
      .prepare(
        'INSERT OR IGNORE INTO ring_repair_faults (ring_key, fault_id, work_needed, work_done, completed, updated_at) VALUES (?1, ?2, ?3, 0, 0, ?4)',
      )
      .bind(ringKey, fault.id, fault.workNeeded, nowMs)
      .run();

    updatedRow = await db
      .prepare(
        'UPDATE ring_repair_faults SET work_done = MIN(work_needed, work_done + ?1), completed = CASE WHEN work_done + ?1 >= work_needed THEN 1 ELSE 0 END, completed_at = CASE WHEN work_done + ?1 >= work_needed THEN COALESCE(completed_at, ?2) ELSE completed_at END, updated_at = ?2 WHERE ring_key = ?3 AND fault_id = ?4 AND completed = 0 RETURNING work_done, completed, completed_at',
      )
      .bind(amount, nowMs, ringKey, fault.id)
      .first<FaultRow>();
  } catch (err) {
    await db
      .prepare('DELETE FROM ring_repair_work_log WHERE id = ?1')
      .bind(reserved.id)
      .run()
      .catch(() => {});
    throw err;
  }

  if (!updatedRow) {
    // Lost a race to a concurrent completion before our update ran; refund reserved work log row.
    await db.prepare('DELETE FROM ring_repair_work_log WHERE id = ?1').bind(reserved.id).run();
    const latest = await db
      .prepare('SELECT completed_at FROM ring_repair_faults WHERE ring_key = ?1 AND fault_id = ?2')
      .bind(ringKey, fault.id)
      .first<{ readonly completed_at: number | null }>();
    const repaired = await readCompletedFaultIds(db, ringKey);
    return {
      ok: false,
      status: 409,
      code: 'already_repaired',
      error: `fault ${fault.id} is already permanently repaired`,
      faultId: fault.id,
      completed: true,
      completedAt:
        latest?.completed_at !== null && latest?.completed_at !== undefined
          ? Number(latest.completed_at)
          : null,
      repaired,
    };
  }

  const capRow = await db
    .prepare(
      'SELECT COALESCE(SUM(amount), 0) AS used FROM ring_repair_work_log WHERE identity_hash = ?1 AND created_at > ?2',
    )
    .bind(identityHash, windowStart)
    .first<{ readonly used: number }>();
  const usedAfter = Number(capRow?.used ?? amount);

  // 4. If this atomic UPDATE transitioned completed 0 -> 1, record strictly ONE completion notice
  //    (`UNIQUE (ring_key, fault_id)` provides defense-in-depth).
  const completed = Number(updatedRow.completed) === 1;
  let justCompleted = false;
  let notice: RingRepairCompletionNotice | null = null;
  if (completed) {
    const insNotice = await db
      .prepare(
        'INSERT OR IGNORE INTO ring_repair_notices (ring_key, fault_id, fault_kind, completed_at) VALUES (?1, ?2, ?3, ?4)',
      )
      .bind(ringKey, fault.id, fault.kind, nowMs)
      .run();
    if (Number(insNotice.meta?.changes ?? 0) === 1) {
      justCompleted = true;
      const noticeRow = await db
        .prepare(
          'SELECT seq, fault_id, fault_kind, completed_at FROM ring_repair_notices WHERE ring_key = ?1 AND fault_id = ?2',
        )
        .bind(ringKey, fault.id)
        .first<NoticeRow>();
      if (noticeRow) {
        await db
          .prepare(
            'UPDATE ring_repair_faults SET completion_seq = ?1 WHERE ring_key = ?2 AND fault_id = ?3',
          )
          .bind(Number(noticeRow.seq), ringKey, fault.id)
          .run();
        const repaired = await readCompletedFaultIds(db, ringKey);
        notice = {
          seq: Number(noticeRow.seq),
          ringKey,
          faultId: fault.id,
          faultKind: fault.kind,
          completedAt: Number(noticeRow.completed_at),
          repaired,
        };
      }
    }
  }

  const repaired = notice ? notice.repaired : await readCompletedFaultIds(db, ringKey);

  return {
    ok: true,
    faultId: fault.id,
    workAdded: amount,
    workDone: completed ? fault.workNeeded : Number(updatedRow.work_done),
    workNeeded: fault.workNeeded,
    completed,
    justCompleted,
    completedAt:
      completed && updatedRow.completed_at !== null && updatedRow.completed_at !== undefined
        ? Number(updatedRow.completed_at)
        : null,
    remainingInHour: Math.max(0, capPerHour - usedAfter),
    capPerHour,
    repaired,
    notice,
  };
}
