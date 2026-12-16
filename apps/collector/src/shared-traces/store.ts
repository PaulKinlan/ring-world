// D1 store for shared-world expedition traces (#5986). Marker positions and visibility always
// come from the referenced `world_ops` cairns, so moderation of a cairn (hidden, removed, or an
// author rollback) reaches every trace that uses it on the next read.
import {
  TRACE_AUTHOR_ACTIVE_CAP,
  TRACE_HIDE_THRESHOLD,
  TRACE_MAX_LEG_M,
  TRACE_REGION_CAP,
  TRACE_RETENTION_MS,
  type TraceInput,
  type TraceObjectiveKind,
  type TracePos,
  type TraceReportReason,
} from './validate.ts';

const TILE_BASE_M = 64;
/** D1 allows 100 bound parameters per statement; marker lookups are chunked below that. */
const MARKER_CHUNK = 90;

interface TraceMarkerRecord {
  readonly entityId: string;
  readonly pos: TracePos;
  readonly cairnKind: 'trail' | 'beacon';
}

interface TraceRecord {
  readonly traceId: string;
  readonly ringKey: string;
  readonly rs: number;
  readonly ru: number;
  readonly authorKind: 'human' | 'agent';
  /** The viewer is the author (so they may remove it). The author id itself is never sent. */
  readonly mine: boolean;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** Live markers only, in walking order. */
  readonly markers: readonly TraceMarkerRecord[];
  /** Markers dropped because their cairn was removed or hidden by moderation. */
  readonly missingMarkers: number;
  readonly objective: { readonly kind: TraceObjectiveKind; readonly pos: TracePos };
  /** Walking length over live markers to the objective, metres. */
  readonly lengthM: number;
}

type TraceFailure = {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly error: string;
};

interface CairnState {
  readonly authorId: string;
  readonly visible: boolean;
  readonly pos: TracePos | null;
  readonly cairnKind: 'trail' | 'beacon';
  readonly rs: number;
  readonly ru: number;
}

interface TraceRow {
  trace_id: string;
  rs: number;
  ru: number;
  author_id: string;
  author_kind: 'human' | 'agent';
  markers_json: string;
  objective_kind: TraceObjectiveKind;
  objective_json: string;
  created_at: number;
  expires_at: number;
  removed: number;
  hidden: number;
}

const ACTIVE = 'removed = 0 AND hidden = 0 AND expires_at > ?';
const NEXT_REV = '(SELECT COALESCE(MAX(rev), 0) + 1 FROM shared_traces)';

function fail(status: number, code: string, error: string): TraceFailure {
  return { ok: false, status, code, error };
}

function absS(p: TracePos, C: number): number {
  const raw = p.ts0 * TILE_BASE_M + p.s;
  return ((raw % C) + C) % C;
}

/** Ground distance between two positions on a ring of circumference `C` (wraps the seam). */
export function traceDistanceM(a: TracePos, b: TracePos, C: number): number {
  let ds = absS(b, C) - absS(a, C);
  if (ds > C / 2) ds -= C;
  else if (ds < -C / 2) ds += C;
  const du = b.u - a.u;
  return Math.sqrt(ds * ds + du * du);
}

function parsePos(raw: unknown): TracePos | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const { ts0, s, u, h } = r;
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    ![ts0, s, u, h].every(Number.isFinite)
  ) {
    return null;
  }
  return { ts0, s, u, h };
}

/** The current state of each referenced cairn: its latest place or remove op decides. */
async function cairnStates(
  db: D1Database,
  ringKey: string,
  ids: readonly string[],
): Promise<Map<string, CairnState>> {
  const out = new Map<string, CairnState>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += MARKER_CHUNK) {
    const chunk = unique.slice(i, i + MARKER_CHUNK);
    const marks = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT entity_id, author_id, action, hidden, payload_json, rs, ru FROM world_ops
         WHERE ring_key = ? AND kind = 'cairn' AND action IN ('place', 'remove')
           AND entity_id IN (${marks})
         ORDER BY seq`,
      )
      .bind(ringKey, ...chunk)
      .all<{
        entity_id: string;
        author_id: string;
        action: string;
        hidden: number;
        payload_json: string;
        rs: number;
        ru: number;
      }>();
    for (const row of res.results ?? []) {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      const place = row.action === 'place';
      // A moderator-hidden removal does not count: the cairn it would have removed stands.
      if (!place && Number(row.hidden) !== 0) continue;
      out.set(row.entity_id, {
        authorId: row.author_id,
        visible: place && Number(row.hidden) === 0,
        pos: place ? parsePos(payload.pos) : null,
        cairnKind: payload.cairnKind === 'beacon' ? 'beacon' : 'trail',
        rs: Number(row.rs),
        ru: Number(row.ru),
      });
    }
  }
  return out;
}

function walkLength(points: readonly TracePos[], C: number): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += traceDistanceM(points[i - 1] as TracePos, points[i] as TracePos, C);
  }
  return Math.round(total);
}

function toRecord(
  row: TraceRow,
  ringKey: string,
  states: ReadonlyMap<string, CairnState>,
  viewerId: string | null,
  C: number,
): TraceRecord | null {
  let ids: string[] = [];
  let objectivePos: TracePos | null = null;
  try {
    ids = JSON.parse(row.markers_json) as string[];
    objectivePos = parsePos(JSON.parse(row.objective_json));
  } catch {
    return null;
  }
  if (!Array.isArray(ids) || !objectivePos) return null;
  const markers: TraceMarkerRecord[] = [];
  for (const id of ids) {
    const st = states.get(id);
    if (st?.visible && st.pos && st.authorId === row.author_id) {
      markers.push({ entityId: id, pos: st.pos, cairnKind: st.cairnKind });
    }
  }
  // With no live marker left there is nothing to follow: leave the trace out, never a dead end.
  if (markers.length === 0) return null;
  return {
    traceId: row.trace_id,
    ringKey,
    rs: Number(row.rs),
    ru: Number(row.ru),
    authorKind: row.author_kind,
    mine: viewerId !== null && viewerId === row.author_id,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    markers,
    missingMarkers: ids.length - markers.length,
    objective: { kind: row.objective_kind, pos: objectivePos },
    lengthM: walkLength([...markers.map((m) => m.pos), objectivePos], C),
  };
}

const ROW_COLUMNS =
  'trace_id, rs, ru, author_id, author_kind, markers_json, objective_kind, objective_json, created_at, expires_at, removed, hidden';

async function readRow(db: D1Database, ringKey: string, traceId: string): Promise<TraceRow | null> {
  return db
    .prepare(`SELECT ${ROW_COLUMNS} FROM shared_traces WHERE ring_key = ? AND trace_id = ?`)
    .bind(ringKey, traceId)
    .first<TraceRow>();
}

async function recordFor(
  db: D1Database,
  ringKey: string,
  row: TraceRow,
  viewerId: string,
  C: number,
): Promise<TraceRecord | null> {
  const ids = JSON.parse(row.markers_json) as string[];
  return toRecord(row, ringKey, await cairnStates(db, ringKey, ids), viewerId, C);
}

type PublishTraceResult =
  | { readonly ok: true; readonly duplicate: boolean; readonly trace: TraceRecord }
  | TraceFailure;

/**
 * Publishes a trace after checking every marker is a live cairn the author placed in this ring,
 * the walk stays within bounds, and the author and region caps hold. Replaying the same
 * `traceId`, or publishing identical content again, returns the existing trace.
 */
export async function publishTrace(
  db: D1Database,
  ringKey: string,
  input: TraceInput,
  opts: { readonly circumferenceM: number; readonly now: number },
): Promise<PublishTraceResult> {
  const C = opts.circumferenceM;
  const now = opts.now;
  const existing = await readRow(db, ringKey, input.traceId);
  if (existing) {
    if (existing.author_id !== input.authorId) return fail(409, 'conflict', 'traceId already used');
    const trace = await recordFor(db, ringKey, existing, input.authorId, C);
    if (!trace || existing.removed || existing.hidden) {
      return fail(409, 'conflict', 'trace was removed or hidden');
    }
    return { ok: true, duplicate: true, trace };
  }

  const states = await cairnStates(db, ringKey, input.markers);
  const points: TracePos[] = [];
  let first: CairnState | null = null;
  for (const id of input.markers) {
    const st = states.get(id);
    if (!st?.visible || !st.pos) return fail(404, 'marker_missing', `marker ${id} not found`);
    if (st.authorId !== input.authorId) {
      return fail(403, 'not_author', 'traces may only use cairns you placed');
    }
    first ??= st;
    points.push(st.pos);
  }
  for (let i = 1; i < points.length; i++) {
    if (traceDistanceM(points[i - 1] as TracePos, points[i] as TracePos, C) > TRACE_MAX_LEG_M) {
      return fail(400, 'invalid_input', `markers more than ${TRACE_MAX_LEG_M} m apart`);
    }
  }
  const last = points[points.length - 1] as TracePos;
  if (traceDistanceM(last, input.objective.pos, C) > TRACE_MAX_LEG_M) {
    return fail(
      400,
      'invalid_input',
      `objective more than ${TRACE_MAX_LEG_M} m from the last marker`,
    );
  }
  if (!first) return fail(400, 'invalid_input', 'no markers');

  const objectiveKey = `${Math.round(absS(input.objective.pos, C))}:${Math.round(input.objective.pos.u)}`;
  const contentKey = `${input.markers.join(',')}|${input.objective.kind}|${objectiveKey}`;
  const same = await db
    .prepare(
      `SELECT ${ROW_COLUMNS} FROM shared_traces
       WHERE ring_key = ? AND author_id = ? AND content_key = ? AND ${ACTIVE} LIMIT 1`,
    )
    .bind(ringKey, input.authorId, contentKey, now)
    .first<TraceRow>();
  if (same) {
    const trace = await recordFor(db, ringKey, same, input.authorId, C);
    if (trace) return { ok: true, duplicate: true, trace };
  }

  const authorActive = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM shared_traces WHERE ring_key = ? AND author_id = ? AND ${ACTIVE}`,
    )
    .bind(ringKey, input.authorId, now)
    .first<{ n: number }>();
  if (Number(authorActive?.n ?? 0) >= TRACE_AUTHOR_ACTIVE_CAP) {
    return fail(409, 'author_cap', `at most ${TRACE_AUTHOR_ACTIVE_CAP} active traces per ring`);
  }
  const regionActive = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM shared_traces WHERE ring_key = ? AND rs = ? AND ru = ? AND ${ACTIVE}`,
    )
    .bind(ringKey, first.rs, first.ru, now)
    .first<{ n: number }>();
  if (Number(regionActive?.n ?? 0) >= TRACE_REGION_CAP) {
    return fail(409, 'region_cap', `this region already holds ${TRACE_REGION_CAP} traces`);
  }

  const lengthM = walkLength([...points, input.objective.pos], C);
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO shared_traces
         (ring_key, trace_id, rs, ru, author_id, author_kind, markers_json, objective_kind,
          objective_json, content_key, length_m, created_at, expires_at, rev)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${NEXT_REV})`,
    )
    .bind(
      ringKey,
      input.traceId,
      first.rs,
      first.ru,
      input.authorId,
      input.authorKind,
      JSON.stringify(input.markers),
      input.objective.kind,
      JSON.stringify(input.objective.pos),
      contentKey,
      lengthM,
      now,
      now + TRACE_RETENTION_MS,
    )
    .run();
  const row = await readRow(db, ringKey, input.traceId);
  if (!row || row.author_id !== input.authorId)
    return fail(409, 'conflict', 'traceId already used');
  const trace = await recordFor(db, ringKey, row, input.authorId, C);
  if (!trace) return fail(404, 'marker_missing', 'markers no longer available');
  return { ok: true, duplicate: Number(res.meta?.changes ?? 0) === 0, trace };
}

/** The author removes their trace. Repeats are harmless. */
export async function removeTrace(
  db: D1Database,
  ringKey: string,
  traceId: string,
  actorId: string,
): Promise<{ readonly ok: true; readonly removed: boolean } | TraceFailure> {
  const row = await readRow(db, ringKey, traceId);
  if (!row) return fail(404, 'not_found', 'trace not found');
  if (row.author_id !== actorId)
    return fail(403, 'not_author', 'only the author may remove a trace');
  if (row.removed) return { ok: true, removed: false };
  await db
    .prepare(
      `UPDATE shared_traces SET removed = 1, rev = ${NEXT_REV} WHERE ring_key = ? AND trace_id = ?`,
    )
    .bind(ringKey, traceId)
    .run();
  return { ok: true, removed: true };
}

interface ReportTraceResult {
  readonly ok: true;
  readonly reported: boolean;
  readonly duplicate: boolean;
  readonly hiddenForReporter: true;
  readonly hiddenGlobally: boolean;
}

interface ReportTraceOptions {
  readonly networkHash?: string | null;
  readonly mirrorToQueue?: boolean;
}

/**
 * Records one report per reporter. The reporter no longer sees the trace; at
 * `TRACE_HIDE_THRESHOLD` distinct reporter networks it is hidden for everyone. Mirrors into
 * `player_reports` so `/admin/player-reports` can review every trace report too.
 */
export async function reportTrace(
  db: D1Database,
  ringKey: string,
  traceId: string,
  reporterId: string,
  reason: TraceReportReason,
  now: number,
  opts: ReportTraceOptions = {},
): Promise<ReportTraceResult | TraceFailure> {
  const row = await readRow(db, ringKey, traceId);
  if (!row || row.removed) return fail(404, 'not_found', 'trace not found');
  const ins = await db
    .prepare(
      `INSERT OR IGNORE INTO shared_trace_reports (ring_key, trace_id, reporter_id, reason, created_at, network_hash)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(ringKey, traceId, reporterId, reason, now, opts.networkHash ?? null)
    .run();
  const duplicate = Number(ins.meta?.changes ?? 0) === 0;
  // Aggregate at write time so an overtaken report cannot restore a stale count
  // or bump the revision again after another request has hidden the trace.
  const updated = await db
    .prepare(
      `UPDATE shared_traces SET (report_count, hidden, rev) = (
         SELECT COUNT(*),
                CASE WHEN COUNT(DISTINCT network_hash) >= ? THEN 1 ELSE hidden END,
                CASE WHEN hidden = 0 AND COUNT(DISTINCT network_hash) >= ? THEN ${NEXT_REV} ELSE rev END
         FROM shared_trace_reports WHERE ring_key = ? AND trace_id = ?
       ) WHERE ring_key = ? AND trace_id = ? RETURNING hidden`,
    )
    .bind(TRACE_HIDE_THRESHOLD, TRACE_HIDE_THRESHOLD, ringKey, traceId, ringKey, traceId)
    .first<{ hidden: number }>();
  if (!updated) return fail(404, 'not_found', 'trace not found');
  if (opts.mirrorToQueue !== false) {
    try {
      await db
        .prepare(
          `INSERT OR IGNORE INTO player_reports
             (target_kind, ring_key, target_id, reporter_id, reason, note, created_at)
           VALUES ('trace', ?, ?, ?, ?, '', ?)`,
        )
        .bind(ringKey, traceId, reporterId, reason, now)
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('no such table')) throw err;
    }
  }
  return {
    ok: true,
    reported: !duplicate,
    duplicate,
    hiddenForReporter: true,
    hiddenGlobally: Number(updated.hidden) === 1,
  };
}

/**
 * A full, moderation-filtered snapshot of one region: active traces (not removed, hidden,
 * expired, or reported by this viewer) with their live markers. Bounded by the region cap, so
 * one statement for traces plus at most two for markers.
 */
export async function queryRegionTraces(
  db: D1Database,
  ringKey: string,
  rs: number,
  ru: number,
  opts: { readonly viewerId: string | null; readonly now: number; readonly circumferenceM: number },
): Promise<TraceRecord[]> {
  const viewerClause = opts.viewerId
    ? `AND NOT EXISTS (SELECT 1 FROM shared_trace_reports r
         WHERE r.ring_key = t.ring_key AND r.trace_id = t.trace_id AND r.reporter_id = ?)`
    : '';
  const params: unknown[] = [ringKey, rs, ru, opts.now];
  if (opts.viewerId) params.push(opts.viewerId);
  params.push(TRACE_REGION_CAP);
  const rows = await db
    .prepare(
      `SELECT ${ROW_COLUMNS} FROM shared_traces t
       WHERE t.ring_key = ? AND t.rs = ? AND t.ru = ? AND ${ACTIVE} ${viewerClause}
       ORDER BY t.seq LIMIT ?`,
    )
    .bind(...params)
    .all<TraceRow>();
  const list = rows.results ?? [];
  const ids: string[] = [];
  for (const row of list) {
    try {
      const parsed = JSON.parse(row.markers_json);
      if (Array.isArray(parsed)) for (const id of parsed) if (typeof id === 'string') ids.push(id);
    } catch {
      // A malformed row is skipped by toRecord.
    }
  }
  const states = await cairnStates(db, ringKey, ids);
  const out: TraceRecord[] = [];
  for (const row of list) {
    const rec = toRecord(row, ringKey, states, opts.viewerId, opts.circumferenceM);
    if (rec) out.push(rec);
  }
  return out;
}

interface TraceAdminPreview {
  readonly exists: boolean;
  readonly visible: boolean;
  readonly authorId?: string;
  readonly authorKind?: string;
  readonly createdAt?: number;
  readonly summary: string;
  readonly detail?: Record<string, unknown>;
}

/** Reads live moderation metadata for one trace (`GET /admin/api/player-reports`). */
export async function previewTraceForAdmin(
  db: D1Database,
  ringKey: string,
  traceId: string,
  nowMs: number = Date.now(),
): Promise<TraceAdminPreview> {
  const row = await db
    .prepare(
      `SELECT author_id, author_kind, created_at, expires_at, removed, hidden,
              objective_kind, markers_json, length_m, report_count, rs, ru
         FROM shared_traces
        WHERE ring_key = ?1 AND trace_id = ?2`,
    )
    .bind(ringKey, traceId)
    .first<{
      author_id: string;
      author_kind: string;
      created_at: number;
      expires_at: number;
      removed: number;
      hidden: number;
      objective_kind: string;
      markers_json: string;
      length_m: number;
      report_count: number;
      rs: number;
      ru: number;
    }>();
  if (!row) return { exists: false, visible: false, summary: 'Trace not found' };
  let markerCount = 0;
  try {
    const parsed = JSON.parse(row.markers_json);
    if (Array.isArray(parsed)) markerCount = parsed.length;
  } catch {
    markerCount = 0;
  }
  const lengthM = Number(row.length_m) || 0;
  return {
    exists: true,
    visible:
      Number(row.removed) === 0 && Number(row.hidden) === 0 && Number(row.expires_at) > nowMs,
    authorId: row.author_id,
    authorKind: row.author_kind,
    createdAt: Number(row.created_at),
    summary: `${markerCount}-marker ${row.objective_kind} trace (${Math.round(lengthM)} m)`,
    detail: {
      objectiveKind: row.objective_kind,
      markerCount,
      lengthM,
      region: { rs: row.rs, ru: row.ru },
      traceReports: Number(row.report_count),
      removed: Number(row.removed) === 1,
      hidden: Number(row.hidden) === 1,
    },
  };
}

/** Moderator removes one trace (`hidden = 1` + `rev` bump). Safe to repeat. */
export async function hideTraceByModeration(
  db: D1Database,
  ringKey: string,
  traceId: string,
): Promise<{ readonly hiddenCount: number }> {
  const res = await db
    .prepare(
      `UPDATE shared_traces SET hidden = 1, rev = ${NEXT_REV}
       WHERE ring_key = ?1 AND trace_id = ?2 AND hidden = 0`,
    )
    .bind(ringKey, traceId)
    .run();
  return { hiddenCount: Number(res.meta?.changes ?? 0) };
}

/** Hides every visible trace by one author (`hidden = 1` + `rev` bump). */
export async function hideTracesByAuthor(
  db: D1Database,
  authorId: string,
): Promise<{ readonly hiddenCount: number }> {
  const res = await db
    .prepare(
      `UPDATE shared_traces SET hidden = 1, rev = ${NEXT_REV}
       WHERE author_id = ?1 AND hidden = 0`,
    )
    .bind(authorId)
    .run();
  return { hiddenCount: Number(res.meta?.changes ?? 0) };
}
