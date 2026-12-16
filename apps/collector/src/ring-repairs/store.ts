// D1 persistence for shared ring fault repairs (#4937, design 55 / idea G5).
// Strictly parameterized SQL, per-ring salted SHA-256 identity hashes (zero raw player IDs,
// zero contributor rankings/rewards), rolling hourly work caps, and atomic single-completion
// guarantees via conditional work log insert + ring_repair_apply trigger.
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
      readonly code: 'already_repaired' | 'work_cap_exceeded' | 'op_conflict' | 'step_conflict';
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
  clientOpId: string | null = null,
  expectedWork: number | null = null,
): Promise<RecordRepairWorkResult> {
  // The conditional INSERT serializes work, quota and retry checks. Its AFTER trigger
  // applies the transition and records the notice, even if this Worker dies mid-response.
  const windowStart = nowMs - WORK_CAP_WINDOW_MS;
  const applied = await db
    .prepare(`
    INSERT INTO ring_repair_work_log (ring_key, fault_id, identity_hash, amount, created_at,
      client_op_id, expected_work, work_after, work_needed, fault_kind)
    SELECT ?1, ?2, ?3, ?4, ?5, ?8, ?9, MIN(?10, progress + ?4), ?10, ?11
    FROM (SELECT COALESCE(MAX(work_done), 0) AS progress, COALESCE(MAX(completed), 0) AS done
          FROM ring_repair_faults WHERE ring_key = ?1 AND fault_id = ?2)
    WHERE done = 0 AND (?9 IS NULL OR progress = ?9)
      AND (SELECT COALESCE(SUM(amount), 0) FROM ring_repair_work_log
           WHERE identity_hash = ?3 AND created_at > ?6) + ?4 <= ?7
    ON CONFLICT(identity_hash, client_op_id) WHERE client_op_id IS NOT NULL DO NOTHING
    RETURNING work_after`)
    .bind(
      ringKey,
      fault.id,
      identityHash,
      amount,
      nowMs,
      windowStart,
      capPerHour,
      clientOpId,
      expectedWork,
      fault.workNeeded,
      fault.kind,
    )
    .first<{ work_after: number }>();

  const capRow = await db
    .prepare(
      'SELECT COALESCE(SUM(amount), 0) AS used, MIN(created_at) AS oldest FROM ring_repair_work_log WHERE identity_hash = ?1 AND created_at > ?2',
    )
    .bind(identityHash, windowStart)
    .first<CapRow>();
  const usedInHour = Number(capRow?.used ?? 0);
  const remainingInHour = Math.max(0, capPerHour - usedInHour);
  if (!applied) {
    const prior =
      clientOpId === null
        ? null
        : await db
            .prepare(
              'SELECT fault_id, amount, expected_work FROM ring_repair_work_log WHERE identity_hash = ?1 AND client_op_id = ?2',
            )
            .bind(identityHash, clientOpId)
            .first<{ fault_id: string; amount: number; expected_work: number | null }>();
    const current = await db
      .prepare(
        'SELECT work_done, completed, completed_at FROM ring_repair_faults WHERE ring_key = ?1 AND fault_id = ?2',
      )
      .bind(ringKey, fault.id)
      .first<FaultRow>();
    const faultId = fault.id;
    if (prior) {
      if (
        prior.fault_id !== faultId ||
        prior.amount !== amount ||
        prior.expected_work !== expectedWork ||
        !current
      ) {
        return {
          ok: false,
          status: 409,
          code: 'op_conflict',
          error: 'clientOpId already used for different work',
          faultId,
        };
      }
      return {
        ok: true,
        faultId,
        workAdded: 0,
        workDone: current.work_done,
        workNeeded: fault.workNeeded,
        completed: current.completed === 1,
        justCompleted: false,
        completedAt: current.completed_at,
        remainingInHour,
        capPerHour,
        repaired: await readCompletedFaultIds(db, ringKey),
        notice: null,
      };
    }
    if (current?.completed)
      return {
        ok: false,
        status: 409,
        code: 'already_repaired',
        error: `fault ${faultId} is already permanently repaired`,
        faultId,
        completed: true,
        completedAt: current.completed_at,
        repaired: await readCompletedFaultIds(db, ringKey),
      };
    // Another request may have advanced the fault between the rejected INSERT
    // and this diagnostic read. Don't advise an hour-long wait with quota left.
    if (
      expectedWork !== null &&
      ((current?.work_done ?? 0) !== expectedWork || remainingInHour >= amount)
    )
      return {
        ok: false,
        status: 409,
        code: 'step_conflict',
        faultId,
        error: 'refresh repair progress before submitting the next step',
      };
    const oldest =
      capRow?.oldest !== null && capRow?.oldest !== undefined ? Number(capRow.oldest) : nowMs;
    const retryAfterS = Math.max(1, Math.ceil((oldest + WORK_CAP_WINDOW_MS - nowMs) / 1000));
    return {
      ok: false,
      status: 429,
      code: 'work_cap_exceeded',
      error: `hourly repair work cap (${capPerHour}/hr) reached for this identity`,
      faultId: fault.id,
      remainingInHour,
      capPerHour,
      retryAfterS,
    };
  }

  const completed = applied.work_after === fault.workNeeded;
  const repaired = await readCompletedFaultIds(db, ringKey);
  const row = completed
    ? await db
        .prepare('SELECT seq FROM ring_repair_notices WHERE ring_key = ?1 AND fault_id = ?2')
        .bind(ringKey, fault.id)
        .first<{ seq: number }>()
    : null;
  const notice = row
    ? {
        seq: row.seq,
        ringKey,
        faultId: fault.id,
        faultKind: fault.kind,
        completedAt: nowMs,
        repaired,
      }
    : null;

  return {
    ok: true,
    faultId: fault.id,
    workAdded: amount,
    workDone: applied.work_after,
    workNeeded: fault.workNeeded,
    completed,
    justCompleted: completed,
    completedAt: completed ? nowMs : null,
    remainingInHour,
    capPerHour,
    repaired,
    notice,
  };
}
