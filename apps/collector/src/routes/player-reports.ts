// Player reports (task launch-player-reports, #5898; design 22 "Moderation of shared worlds").
//
//   POST /_/report  { kind, ringKey, targetId, reason, note? }
//     -> 201 { ok, reportId, duplicate: false }   first report by this reporter
//     -> 200 { ok, reportId, duplicate: true }    the same reporter already reported it
//     -> 400 invalid_input, 404 not_found, 413, 415, 429 rate_limited
//
// The reporter is the verified actor from the signed `arcward_id` cookie or an agent bearer
// token (`withWorldActor`), never a field in the body. Any `authorId` / `reporterId` the body
// carries is ignored. Reports are rate limited per reporter and per IP (threat model S2), and
// deduplicated per reporter and target. Moderators review them in /admin/player-reports.
import type { Env } from '../env.ts';
import { type WorldActor, withWorldActor } from '../identity/world.ts';
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  HourlyQuotaLimiter,
  hourlyQuota,
} from '../lib/rate-limit.ts';
import { reportNetworkHash } from '../lib/report-network.ts';
import { reportTrace } from '../shared-traces/store.ts';
import { parseTraceId } from '../shared-traces/validate.ts';
import { parseRingKey } from './world-validate.ts';

export const PLAYER_REPORT_ENDPOINT = '/_/report';

const PLAYER_REPORT_KINDS = ['build', 'echo-stone', 'name', 'trace'] as const;
export type PlayerReportKind = (typeof PLAYER_REPORT_KINDS)[number];

export const PLAYER_REPORT_REASONS = ['offensive', 'spam', 'griefing', 'other'] as const;
type PlayerReportReason = (typeof PLAYER_REPORT_REASONS)[number];

/** Longest optional note, in characters. Plain text only. */
export const PLAYER_REPORT_NOTE_MAX = 280;
/** Largest accepted request body. */
const PLAYER_REPORT_MAX_BODY_BYTES = 2048;
/** Reports per hour: humans 20, agents 5; per IP 60. */
const PLAYER_REPORT_HOURLY_HUMAN = 20;
const PLAYER_REPORT_HOURLY_AGENT = 5;
const PLAYER_REPORT_HOURLY_IP = 60;

const TARGET_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;

const defaultLimiter = new HourlyQuotaLimiter(
  PLAYER_REPORT_HOURLY_HUMAN,
  PLAYER_REPORT_HOURLY_AGENT,
);
const defaultIpLimiter = new HourlyQuotaLimiter(PLAYER_REPORT_HOURLY_IP, PLAYER_REPORT_HOURLY_IP);

interface PlayerReportInput {
  readonly kind: PlayerReportKind;
  readonly ringKey: string;
  readonly targetId: string;
  readonly reason: PlayerReportReason;
  readonly note: string;
}

export interface PlayerReportHandlerOptions {
  readonly limiter?: HourlyQuotaLimiter;
  readonly ipLimiter?: HourlyQuotaLimiter;
  readonly now?: () => number;
}

export function isPlayerReportKind(raw: unknown): raw is PlayerReportKind {
  return typeof raw === 'string' && (PLAYER_REPORT_KINDS as readonly string[]).includes(raw);
}

function isPlayerReportReason(raw: unknown): raw is PlayerReportReason {
  return typeof raw === 'string' && (PLAYER_REPORT_REASONS as readonly string[]).includes(raw);
}

/** Keeps printable text only, collapses whitespace and caps the length. */
export function cleanReportNote(raw: unknown): string | null {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      out += ' ';
      continue;
    }
    out += ch;
  }
  out = out.replace(/\s+/g, ' ').trim();
  if ([...out].length > PLAYER_REPORT_NOTE_MAX) return null;
  return out;
}

/** Parses a target id for `kind`; a name report names a typed ring name, and a trace names a trace id. */
export function parseReportTargetId(kind: PlayerReportKind, raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (kind === 'name') return parseRingKey(raw);
  if (kind === 'trace') return parseTraceId(raw.trim());
  const trimmed = raw.trim();
  return TARGET_ID_RE.test(trimmed) ? trimmed : null;
}

function own(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

type CheckedReport =
  | { readonly ok: true; readonly value: PlayerReportInput }
  | { readonly ok: false; readonly error: string };

/** Validates a report body. Author and reporter fields in the body are never read. */
export function checkPlayerReportInput(raw: unknown): CheckedReport {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'body must be an object' };
  }
  const rec = raw as Record<string, unknown>;
  const kind = own(rec, 'kind');
  if (!isPlayerReportKind(kind)) return { ok: false, error: 'kind invalid' };
  const ringKey = parseRingKey(own(rec, 'ringKey'));
  if (!ringKey) return { ok: false, error: 'ringKey invalid' };
  const targetId = parseReportTargetId(kind, own(rec, 'targetId'));
  if (!targetId) return { ok: false, error: 'targetId invalid' };
  const reason = own(rec, 'reason');
  if (!isPlayerReportReason(reason)) return { ok: false, error: 'reason invalid' };
  const note = cleanReportNote(own(rec, 'note'));
  if (note === null)
    return {
      ok: false,
      error: `note must be text of at most ${PLAYER_REPORT_NOTE_MAX} characters`,
    };
  return { ok: true, value: { kind, ringKey, targetId, reason, note } };
}

function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

/** True when the reported thing exists (a name always exists: any text can be a ring name). */
async function reportTargetExists(
  db: D1Database,
  kind: PlayerReportKind,
  ringKey: string,
  targetId: string,
): Promise<boolean> {
  if (kind === 'name') return true;
  const sql =
    kind === 'build'
      ? `SELECT 1 AS found FROM shared_edit_ops
          WHERE ring_key = ?1 AND entity_id = ?2 AND kind = 'build' LIMIT 1`
      : kind === 'echo-stone'
        ? 'SELECT 1 AS found FROM echo_stones WHERE ring_key = ?1 AND object_id = ?2 LIMIT 1'
        : 'SELECT 1 AS found FROM shared_traces WHERE ring_key = ?1 AND trace_id = ?2 AND removed = 0 LIMIT 1';
  const row = await db.prepare(sql).bind(ringKey, targetId).first<{ found: number }>();
  return Boolean(row);
}

type SubmitPlayerReportResult =
  | { readonly ok: true; readonly reportId: number; readonly duplicate: boolean }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

interface SubmitPlayerReportOptions {
  readonly limiter?: HourlyQuotaLimiter;
  readonly ipLimiter?: HourlyQuotaLimiter;
  readonly ipKey?: string;
  readonly networkHash?: string | null;
  readonly identityBinding?: RateLimit;
  readonly ipBinding?: RateLimit;
  readonly now?: () => number;
}

/** Stores one report from the verified `actor`. Duplicates cost no quota. */
async function submitPlayerReport(
  db: D1Database,
  input: PlayerReportInput,
  actor: WorldActor,
  opts: SubmitPlayerReportOptions = {},
): Promise<SubmitPlayerReportResult> {
  const reporterId = actor.authorId;
  if (!(await reportTargetExists(db, input.kind, input.ringKey, input.targetId))) {
    return { ok: false, status: 404, code: 'not_found', error: `${input.kind} not found` };
  }
  const existing = await db
    .prepare(
      `SELECT id FROM player_reports
        WHERE target_kind = ?1 AND ring_key = ?2 AND target_id = ?3 AND reporter_id = ?4`,
    )
    .bind(input.kind, input.ringKey, input.targetId, reporterId)
    .first<{ id: number }>();
  if (existing) return { ok: true, reportId: Number(existing.id), duplicate: true };

  const nowMs = Math.floor((opts.now ?? Date.now)());
  const ipKey = opts.ipKey ?? 'ip:anonymous';
  const limiter = opts.limiter ?? defaultLimiter;
  const ipLimiter = opts.ipLimiter ?? defaultIpLimiter;
  const rl = await checkDualRateLimit({
    identityMemory: hourlyQuota(limiter, reporterId, actor.authorKind, nowMs),
    ipMemory: hourlyQuota(ipLimiter, ipKey, actor.authorKind, nowMs),
    ...(opts.identityBinding
      ? {
          identityBinding: { binding: opts.identityBinding, key: `player-report:id:${reporterId}` },
        }
      : {}),
    ...(opts.ipBinding
      ? { ipBinding: { binding: opts.ipBinding, key: `player-report:ip:${ipKey}` } }
      : {}),
  });
  if (!rl.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      error: rl.scope === 'ip' ? 'hourly IP report limit exceeded' : 'hourly report limit exceeded',
    };
  }

  const inserted = await db
    .prepare(
      `INSERT INTO player_reports
         (target_kind, ring_key, target_id, reporter_id, reason, note, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (target_kind, ring_key, target_id, reporter_id) DO NOTHING
       RETURNING id`,
    )
    .bind(input.kind, input.ringKey, input.targetId, reporterId, input.reason, input.note, nowMs)
    .first<{ id: number }>();
  if (inserted) {
    if (input.kind === 'trace') {
      await reportTrace(db, input.ringKey, input.targetId, reporterId, input.reason, nowMs, {
        mirrorToQueue: false,
        networkHash: opts.networkHash ?? null,
      });
    }
    return { ok: true, reportId: Number(inserted.id), duplicate: false };
  }
  // Lost a race with the same reporter's concurrent request: report the stored row.
  const raced = await db
    .prepare(
      `SELECT id FROM player_reports
        WHERE target_kind = ?1 AND ring_key = ?2 AND target_id = ?3 AND reporter_id = ?4`,
    )
    .bind(input.kind, input.ringKey, input.targetId, reporterId)
    .first<{ id: number }>();
  return { ok: true, reportId: Number(raced?.id ?? 0), duplicate: true };
}

async function handleReportPost(
  request: Request,
  env: Env,
  opts: PlayerReportHandlerOptions,
  actor: WorldActor,
): Promise<Response> {
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson(
      { ok: false, code: 'unsupported_media_type', error: 'unsupported content type' },
      415,
    );
  }
  let text: string;
  try {
    text = await readLimited(request, PLAYER_REPORT_MAX_BODY_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'report body over 2 KB' },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400);
  }
  const checked = checkPlayerReportInput(raw);
  if (!checked.ok) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: checked.error }, 400);
  }
  const result = await submitPlayerReport(worldDb(env), checked.value, actor, {
    ...(opts.limiter ? { limiter: opts.limiter } : {}),
    ...(opts.ipLimiter ? { ipLimiter: opts.ipLimiter } : {}),
    ipKey: clientIpRateKey(request),
    networkHash:
      checked.value.kind === 'trace'
        ? await reportNetworkHash(
            request,
            env,
            'trace',
            checked.value.ringKey,
            checked.value.targetId,
          )
        : null,
    ...(env.RL_WORLD_WRITE_ID ? { identityBinding: env.RL_WORLD_WRITE_ID } : {}),
    ...(env.RL_WORLD_WRITE_IP ? { ipBinding: env.RL_WORLD_WRITE_IP } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  if (!result.ok) {
    return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
  }
  return noStoreJson(
    { ok: true, reportId: result.reportId, duplicate: result.duplicate },
    result.duplicate ? 200 : 201,
  );
}

/** `POST /_/report`. */
export async function handlePlayerReport(
  request: Request,
  env: Env,
  opts: PlayerReportHandlerOptions = {},
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  return withWorldActor(request, env, (actor) => handleReportPost(request, env, opts, actor));
}
