// Moderator review of player reports (task launch-player-reports, #5898; docs/ops/moderation.md).
// Everything here sits behind Cloudflare Access with the rest of /admin (`handleAdmin` checks the
// Access token before calling in, and passes who is asking so each action is logged with them).
//
//   GET  /admin/player-reports                 the review page, for people
//   GET  /admin/api/player-reports?status=open|resolved|all&limit=<n>
//        -> { groups: [...one per reported thing, with a preview...], actions: [...recent...] }
//   POST /admin/api/player-reports/action      { action, kind, ringKey, targetId }
//        action: "dismiss" | "remove" | "rollback-author"
//
// Removing a build hides its ops, drops the chunk's compacted snapshot and appends one
// moderator `remove` op, so clients that sync deltas (`since=<seq>`) also drop it.
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import { countHidden } from '../lib/count-hidden.ts';
import { loadHiddenRingKeys } from '../lib/hidden-names.ts';
import { rollbackSharedEditsByAuthor } from '../shared-edits/store.ts';
import {
  hideTraceByModeration,
  hideTracesByAuthor,
  previewTraceForAdmin,
} from '../shared-traces/store.ts';
import { renderAdminReportsPage } from './admin-reports-page.ts';
import {
  isPlayerReportKind,
  PLAYER_REPORT_REASONS,
  type PlayerReportKind,
  parseReportTargetId,
} from './player-reports.ts';
import { rollbackAuthorOps } from './world.ts';
import { parseRingKey } from './world-validate.ts';

const ADMIN_REPORTS_PAGE_PATH = '/admin/player-reports';
const ADMIN_REPORTS_API_PATH = '/admin/api/player-reports';
const ADMIN_REPORTS_ACTION_PATH = '/admin/api/player-reports/action';

/** Author id written on moderator tombstone ops. */
export const MODERATION_AUTHOR_ID = 'moderation';

const MODERATION_ACTIONS = ['dismiss', 'remove', 'rollback-author'] as const;
type ModerationAction = (typeof MODERATION_ACTIONS)[number];

const DEFAULT_GROUP_LIMIT = 50;
const MAX_GROUP_LIMIT = 200;
const NOTES_PER_GROUP = 5;
const RECENT_ACTIONS = 20;

function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function isModerationAction(raw: unknown): raw is ModerationAction {
  return typeof raw === 'string' && (MODERATION_ACTIONS as readonly string[]).includes(raw);
}

function decodeObj(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface ReportTargetRef {
  readonly kind: PlayerReportKind;
  readonly ringKey: string;
  readonly targetId: string;
}

interface ReportPreview {
  readonly exists: boolean;
  /** Whether other players can still see it. */
  readonly visible: boolean;
  readonly authorId?: string;
  readonly authorKind?: string;
  readonly createdAt?: number;
  /** Short plain-text description for the moderator. */
  readonly summary: string;
  readonly detail?: Record<string, unknown>;
}

/** What the moderator sees of a reported thing, read live from its own table. */
async function previewReportTarget(
  db: D1Database,
  target: ReportTargetRef,
): Promise<ReportPreview> {
  if (target.kind === 'build') {
    const rows = await db
      .prepare(
        `SELECT seq, action, author_id, author_kind, created_at, hidden, payload_json,
                chunk_x, chunk_y, chunk_z
           FROM shared_edit_ops
          WHERE ring_key = ?1 AND entity_id = ?2 AND kind = 'build'
          ORDER BY seq DESC LIMIT 20`,
      )
      .bind(target.ringKey, target.targetId)
      .all<{
        seq: number;
        action: string;
        author_id: string;
        author_kind: string;
        created_at: number;
        hidden: number;
        payload_json: string;
        chunk_x: number;
        chunk_y: number;
        chunk_z: number;
      }>();
    const list = rows.results ?? [];
    const place = list.find((r) => r.action === 'place');
    if (!place) return { exists: false, visible: false, summary: 'Build not found' };
    const latestVisible = list.find((r) => Number(r.hidden) === 0);
    const visible = Boolean(latestVisible && latestVisible.action === 'place');
    const payload = decodeObj(place.payload_json);
    const partKind = typeof payload.partKind === 'string' ? payload.partKind : 'part';
    const material = typeof payload.material === 'string' ? payload.material : '';
    return {
      exists: true,
      visible,
      authorId: place.author_id,
      authorKind: place.author_kind,
      createdAt: Number(place.created_at),
      summary: `${material ? `${material} ` : ''}${partKind}`,
      detail: {
        pos: payload.pos ?? null,
        chunk: { chunkX: place.chunk_x, chunkY: place.chunk_y, chunkZ: place.chunk_z },
      },
    };
  }
  if (target.kind === 'echo-stone') {
    const row = await db
      .prepare(
        `SELECT author_id, author_kind, created_at, hidden, transcript, timbre, cadence,
                report_count, rs, ru
           FROM echo_stones WHERE ring_key = ?1 AND object_id = ?2`,
      )
      .bind(target.ringKey, target.targetId)
      .first<{
        author_id: string;
        author_kind: string;
        created_at: number;
        hidden: number;
        transcript: string;
        timbre: string;
        cadence: string;
        report_count: number;
        rs: number;
        ru: number;
      }>();
    if (!row) return { exists: false, visible: false, summary: 'Echo stone not found' };
    return {
      exists: true,
      visible: Number(row.hidden) === 0,
      authorId: row.author_id,
      authorKind: row.author_kind,
      createdAt: Number(row.created_at),
      summary: `"${row.transcript}" (${row.timbre}, ${row.cadence})`,
      detail: { region: { rs: row.rs, ru: row.ru }, echoReports: Number(row.report_count) },
    };
  }
  if (target.kind === 'trace') {
    return previewTraceForAdmin(db, target.ringKey, target.targetId);
  }
  const hidden = await db
    .prepare('SELECT 1 AS found FROM moderation_hidden_names WHERE ring_key = ?1 AND name = ?2')
    .bind(target.ringKey, target.targetId)
    .first<{ found: number }>();
  return {
    exists: true,
    visible: !hidden,
    summary: `Ring name "${target.targetId}" (public lists)`,
  };
}

interface ReportGroup extends ReportTargetRef {
  readonly status: string;
  readonly reportCount: number;
  readonly reasons: Record<string, number>;
  readonly notes: readonly string[];
  readonly firstAt: number;
  readonly lastAt: number;
  readonly preview: ReportPreview;
}

type StatusFilter = 'open' | 'resolved' | 'all';

/** Reports grouped by the thing reported, most reported first. */
export async function listReportGroups(
  db: D1Database,
  status: StatusFilter = 'open',
  limit = DEFAULT_GROUP_LIMIT,
): Promise<ReportGroup[]> {
  const where =
    status === 'open'
      ? "WHERE status = 'open'"
      : status === 'resolved'
        ? "WHERE status != 'open'"
        : '';
  const safeLimit = Math.max(1, Math.min(MAX_GROUP_LIMIT, Math.floor(limit)));
  const groups = await db
    .prepare(
      `SELECT target_kind, ring_key, target_id, MIN(status) AS status, COUNT(*) AS report_count,
              MIN(created_at) AS first_at, MAX(created_at) AS last_at,
              SUM(reason = 'offensive') AS r_offensive, SUM(reason = 'spam') AS r_spam,
              SUM(reason = 'griefing') AS r_griefing, SUM(reason = 'other') AS r_other
         FROM player_reports ${where}
        GROUP BY target_kind, ring_key, target_id
        ORDER BY report_count DESC, last_at DESC, MAX(id) DESC
        LIMIT ?1`,
    )
    .bind(safeLimit)
    .all<{
      target_kind: string;
      ring_key: string;
      target_id: string;
      status: string;
      report_count: number;
      first_at: number;
      last_at: number;
      r_offensive: number;
      r_spam: number;
      r_griefing: number;
      r_other: number;
    }>();
  const out: ReportGroup[] = [];
  for (const g of groups.results ?? []) {
    if (!isPlayerReportKind(g.target_kind)) continue;
    const ref: ReportTargetRef = {
      kind: g.target_kind,
      ringKey: g.ring_key,
      targetId: g.target_id,
    };
    const notes = await db
      .prepare(
        `SELECT note FROM player_reports
          WHERE target_kind = ?1 AND ring_key = ?2 AND target_id = ?3 AND note != ''
          ORDER BY created_at DESC LIMIT ?4`,
      )
      .bind(ref.kind, ref.ringKey, ref.targetId, NOTES_PER_GROUP)
      .all<{ note: string }>();
    const reasons: Record<string, number> = {};
    for (const r of PLAYER_REPORT_REASONS) {
      const n = Number(g[`r_${r}` as keyof typeof g]) || 0;
      if (n > 0) reasons[r] = n;
    }
    out.push({
      ...ref,
      status: g.status,
      reportCount: Number(g.report_count) || 0,
      reasons,
      notes: (notes.results ?? []).map((n) => n.note),
      firstAt: Number(g.first_at) || 0,
      lastAt: Number(g.last_at) || 0,
      preview: await previewReportTarget(db, ref),
    });
  }
  return out;
}

/**
 * Hides every op of one build entity, drops affected chunk snapshots and appends a moderator
 * `remove` op per entity so delta-syncing clients drop it too. Other entities are untouched.
 */
async function removeBuildEntity(
  db: D1Database,
  ringKey: string,
  entityId: string,
  nowMs: number,
  tag: string,
): Promise<{ readonly hiddenCount: number; readonly tombstoned: boolean }> {
  const latest = await db
    .prepare(
      `SELECT action, chunk_x, chunk_y, chunk_z, rs, ru, sim_time_s
         FROM shared_edit_ops
        WHERE ring_key = ?1 AND entity_id = ?2 AND kind = 'build' AND hidden = 0
        ORDER BY seq DESC LIMIT 1`,
    )
    .bind(ringKey, entityId)
    .first<{
      action: string;
      chunk_x: number;
      chunk_y: number;
      chunk_z: number;
      rs: number;
      ru: number;
      sim_time_s: number;
    }>();
  if (!latest) return { hiddenCount: 0, tombstoned: false };
  const chunks = await db
    .prepare(
      `SELECT DISTINCT chunk_x, chunk_y, chunk_z FROM shared_edit_ops
        WHERE ring_key = ?1 AND entity_id = ?2 AND kind = 'build' AND hidden = 0`,
    )
    .bind(ringKey, entityId)
    .all<{ chunk_x: number; chunk_y: number; chunk_z: number }>();
  const hid = await db
    .prepare(
      `UPDATE shared_edit_ops SET hidden = 1
        WHERE ring_key = ?1 AND entity_id = ?2 AND kind = 'build' AND hidden = 0`,
    )
    .bind(ringKey, entityId)
    .run();
  for (const ch of chunks.results ?? []) {
    await db
      .prepare(
        `DELETE FROM shared_chunk_snapshots
          WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4`,
      )
      .bind(ringKey, ch.chunk_x, ch.chunk_y, ch.chunk_z)
      .run();
  }
  let tombstoned = false;
  if (latest.action === 'place') {
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO shared_edit_ops (
           ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id,
           client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'build', 'remove', ?7, ?8, ?9, 'human', ?10, ?11, 0, '{}')`,
      )
      .bind(
        ringKey,
        latest.chunk_x,
        latest.chunk_y,
        latest.chunk_z,
        latest.rs,
        latest.ru,
        entityId,
        `mod:${tag}:${entityId}`.slice(0, 128),
        MODERATION_AUTHOR_ID,
        Number(latest.sim_time_s) || 0,
        nowMs,
      )
      .run();
    tombstoned = Number(res.meta?.changes ?? 0) > 0;
  }
  return { hiddenCount: Number(hid.meta?.changes ?? 0), tombstoned };
}

interface ModerationResult {
  readonly ok: true;
  readonly action: ModerationAction;
  readonly target: ReportTargetRef;
  readonly authorId: string | null;
  readonly reportsClosed: number;
  readonly detail: Record<string, unknown>;
}

type ModerationOutcome =
  | ModerationResult
  | { readonly ok: false; readonly status: number; readonly error: string };

/** Applies one moderator action, closes the target's open reports and logs who acted. */
export async function applyModerationAction(
  db: D1Database,
  action: ModerationAction,
  target: ReportTargetRef,
  actor: string,
  nowMs: number = Date.now(),
): Promise<ModerationOutcome> {
  const preview = await previewReportTarget(db, target);
  const authorId = preview.authorId ?? null;
  let detail: Record<string, unknown> = {};
  let status: 'dismissed' | 'removed' | 'rolled-back';

  if (action === 'dismiss') {
    status = 'dismissed';
  } else if (action === 'remove') {
    status = 'removed';
    if (target.kind === 'build') {
      if (!preview.exists) return { ok: false, status: 404, error: 'build not found' };
      detail = {
        ...(await removeBuildEntity(db, target.ringKey, target.targetId, nowMs, String(nowMs))),
      };
    } else if (target.kind === 'echo-stone') {
      if (!preview.exists) return { ok: false, status: 404, error: 'echo stone not found' };
      const hide = db
        .prepare(
          'UPDATE echo_stones SET hidden = 1 WHERE ring_key = ?1 AND object_id = ?2 AND hidden = 0',
        )
        .bind(target.ringKey, target.targetId);
      detail = { hiddenCount: await countHidden(db, hide) };
    } else if (target.kind === 'trace') {
      if (!preview.exists) return { ok: false, status: 404, error: 'trace not found' };
      detail = await hideTraceByModeration(db, target.ringKey, target.targetId);
    } else {
      await db
        .prepare(
          `INSERT OR IGNORE INTO moderation_hidden_names (ring_key, name, hidden_at, hidden_by)
           VALUES (?1, ?2, ?3, ?4)`,
        )
        .bind(target.ringKey, target.targetId, nowMs, actor)
        .run();
      detail = { hiddenName: target.targetId };
    }
  } else {
    status = 'rolled-back';
    if (target.kind === 'name' || !authorId) {
      return { ok: false, status: 400, error: 'this report has no author to roll back' };
    }
    if (authorId === MODERATION_AUTHOR_ID) {
      return { ok: false, status: 400, error: 'cannot roll back moderator ops' };
    }
    // Every build this author still has standing, everywhere, so clients get a tombstone.
    const standing = await db
      .prepare(
        `SELECT DISTINCT ring_key, entity_id FROM shared_edit_ops
          WHERE author_id = ?1 AND kind = 'build' AND action = 'place' AND hidden = 0`,
      )
      .bind(authorId)
      .all<{ ring_key: string; entity_id: string }>();
    let tombstones = 0;
    for (const b of standing.results ?? []) {
      const r = await removeBuildEntity(db, b.ring_key, b.entity_id, nowMs, `rb${nowMs}`);
      if (r.tombstoned) tombstones += 1;
    }
    const edits = await rollbackSharedEditsByAuthor(db, authorId);
    const worldOps = await rollbackAuthorOps(db, authorId);
    const stones = db
      .prepare('UPDATE echo_stones SET hidden = 1 WHERE author_id = ?1 AND hidden = 0')
      .bind(authorId);
    const echoStonesHidden = await countHidden(db, stones);
    const traces = await hideTracesByAuthor(db, authorId);
    detail = {
      buildsRemoved: tombstones,
      editsHidden: edits.hiddenCount,
      worldOpsHidden: worldOps,
      echoStonesHidden,
      tracesHidden: traces.hiddenCount,
    };
  }

  const closed = await db
    .prepare(
      `UPDATE player_reports SET status = ?1, resolved_at = ?2, resolved_by = ?3
        WHERE target_kind = ?4 AND ring_key = ?5 AND target_id = ?6 AND status = 'open'`,
    )
    .bind(status, nowMs, actor, target.kind, target.ringKey, target.targetId)
    .run();
  await db
    .prepare(
      `INSERT INTO moderation_actions
         (action, target_kind, ring_key, target_id, author_id, actor, detail_json, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    )
    .bind(
      action,
      target.kind,
      target.ringKey,
      target.targetId,
      authorId,
      actor,
      JSON.stringify(detail),
      nowMs,
    )
    .run();
  return {
    ok: true,
    action,
    target,
    authorId,
    reportsClosed: Number(closed.meta?.changes ?? 0),
    detail,
  };
}

/** Drops ring names a moderator removed (`moderation_hidden_names`) from a public list. */
export async function withoutHiddenNames<T extends { readonly ringKey: string }>(
  db: D1Database,
  entries: T[],
): Promise<T[]> {
  const hidden = await loadHiddenRingKeys(db);
  if (hidden.size === 0) return entries;
  return entries.filter((e) => !hidden.has(e.ringKey));
}

function noStore(res: Response): Response {
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

async function handleList(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
  const url = parseRequestUrl(request);
  const rawStatus = url?.searchParams.get('status') ?? 'open';
  const status: StatusFilter = rawStatus === 'resolved' || rawStatus === 'all' ? rawStatus : 'open';
  const rawLimit = Number(url?.searchParams.get('limit') ?? DEFAULT_GROUP_LIMIT);
  const limit = Number.isFinite(rawLimit) ? rawLimit : DEFAULT_GROUP_LIMIT;
  const db = worldDb(env);
  const groups = await listReportGroups(db, status, limit);
  const actions = await db
    .prepare(
      `SELECT action, target_kind, ring_key, target_id, author_id, actor, detail_json, created_at
         FROM moderation_actions ORDER BY id DESC LIMIT ?1`,
    )
    .bind(RECENT_ACTIONS)
    .all<Record<string, unknown>>();
  return noStore(
    json({
      status,
      groups,
      actions: (actions.results ?? []).map((a) => ({
        action: a.action,
        kind: a.target_kind,
        ringKey: a.ring_key,
        targetId: a.target_id,
        authorId: a.author_id,
        actor: a.actor,
        detail: decodeObj(a.detail_json),
        at: a.created_at,
      })),
    }),
  );
}

async function handleAction(request: Request, env: Env, actor: string): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return noStore(json({ error: 'unsupported content type' }, 415));
  // A JSON body already forces a CORS preflight; also refuse a foreign Origin outright.
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) {
    return noStore(json({ error: 'forbidden origin' }, 403));
  }
  let body: unknown;
  try {
    body = JSON.parse(await readLimited(request, 2048));
  } catch (e) {
    if (e instanceof TooLarge) return noStore(json({ error: 'body too large' }, 413));
    return noStore(json({ error: 'body is not JSON' }, 400));
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return noStore(json({ error: 'body must be an object' }, 400));
  }
  const rec = body as Record<string, unknown>;
  if (!isModerationAction(rec.action)) return noStore(json({ error: 'action invalid' }, 400));
  if (!isPlayerReportKind(rec.kind)) return noStore(json({ error: 'kind invalid' }, 400));
  const ringKey = parseRingKey(rec.ringKey);
  if (!ringKey) return noStore(json({ error: 'ringKey invalid' }, 400));
  const targetId = parseReportTargetId(rec.kind, rec.targetId);
  if (!targetId) return noStore(json({ error: 'targetId invalid' }, 400));
  const result = await applyModerationAction(
    worldDb(env),
    rec.action,
    { kind: rec.kind, ringKey, targetId },
    actor || 'unknown',
  );
  if (!result.ok) return noStore(json({ error: result.error }, result.status));
  console.log(
    JSON.stringify({
      arcward: 'moderation',
      action: result.action,
      kind: result.target.kind,
      ringKey: result.target.ringKey,
      targetId: result.target.targetId,
      actor,
    }),
  );
  return noStore(json(result));
}

/** Routes the player-reports admin paths; `actor` is the Access email or service token id. */
export async function handleAdminReports(
  request: Request,
  env: Env,
  actor: string,
  envName: Env['ENV'],
  nonce?: string,
): Promise<Response> {
  const url = parseRequestUrl(request);
  const path = url?.pathname ?? '';
  if (path === ADMIN_REPORTS_ACTION_PATH) return handleAction(request, env, actor);
  if (path === ADMIN_REPORTS_API_PATH) return handleList(request, env);
  if (path === ADMIN_REPORTS_PAGE_PATH || path === `${ADMIN_REPORTS_PAGE_PATH}/`) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
    const html = request.method === 'HEAD' ? null : renderAdminReportsPage(actor, envName, nonce);
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  return noStore(json({ error: 'not found' }, 404));
}

/** True for every path `handleAdminReports` answers. */
export function isAdminReportsPath(pathname: string): boolean {
  return (
    pathname === ADMIN_REPORTS_API_PATH ||
    pathname === ADMIN_REPORTS_ACTION_PATH ||
    pathname === ADMIN_REPORTS_PAGE_PATH ||
    pathname === `${ADMIN_REPORTS_PAGE_PATH}/`
  );
}
