// Validation for shared-world expedition traces (#5986). Closed vocabulary only: a trace is an
// ordered list of cairn entity ids the author placed, plus an objective kind and position.
import { parseAuthorId } from '../routes/world-validate.ts';

const TRACE_MIN_MARKERS = 2;
const TRACE_MAX_MARKERS = 6;
/** Longest walk (metres) between consecutive markers, and from the last marker to the objective. */
export const TRACE_MAX_LEG_M = 2_500;
/** A trace lasts this long after publishing (30 days), then drops out of every read. */
export const TRACE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const TRACE_MAX_BODY_BYTES = 8_192;
/** Active traces one author may have in one ring. */
export const TRACE_AUTHOR_ACTIVE_CAP = 5;
/** Active traces indexed in one region: also the bound on a region read. */
export const TRACE_REGION_CAP = 24;
/** Distinct reporter networks that hide a trace for everyone. */
export const TRACE_HIDE_THRESHOLD = 3;

const TRACE_OBJECTIVE_KINDS = ['overlook', 'repair', 'water', 'shelter', 'landmark'] as const;
export type TraceObjectiveKind = (typeof TRACE_OBJECTIVE_KINDS)[number];

const TRACE_REPORT_REASONS = ['offensive', 'spam', 'griefing', 'other'] as const;
export type TraceReportReason = (typeof TRACE_REPORT_REASONS)[number];

const OBJECTIVE_SET: ReadonlySet<string> = new Set(TRACE_OBJECTIVE_KINDS);
const REASON_SET: ReadonlySet<string> = new Set(TRACE_REPORT_REASONS);
const TRACE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export interface TracePos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export interface TraceInput {
  readonly traceId: string;
  readonly markers: readonly string[];
  readonly objective: { readonly kind: TraceObjectiveKind; readonly pos: TracePos };
  readonly authorId: string;
  readonly authorKind: 'human' | 'agent';
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isPlain(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw);
}

export function parseTraceId(raw: unknown): string | null {
  return typeof raw === 'string' && TRACE_ID_RE.test(raw) ? raw : null;
}

function parseTracePos(raw: unknown): TracePos | null {
  if (!isPlain(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  if (typeof ts0 !== 'number' || !Number.isSafeInteger(ts0) || Math.abs(ts0) > 2_147_483_647) {
    return null;
  }
  for (const v of [s, u, h]) if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const sn = s as number;
  const un = u as number;
  const hn = h as number;
  if (Math.abs(sn) > 1e6 || Math.abs(un) > 1e10 || Math.abs(hn) > 1e7) return null;
  return {
    ts0: ts0 === 0 ? 0 : ts0,
    s: sn === 0 ? 0 : sn,
    u: un === 0 ? 0 : un,
    h: hn === 0 ? 0 : hn,
  };
}

/** Validates a publish body (already attributed with the server-side actor). */
export function checkTraceInput(raw: unknown): Checked<TraceInput> {
  if (!isPlain(raw)) return { ok: false, error: 'body must be an object' };
  const traceId = parseTraceId(own(raw, 'traceId'));
  if (!traceId) return { ok: false, error: 'traceId invalid' };
  const rawMarkers = own(raw, 'markers');
  if (!Array.isArray(rawMarkers)) return { ok: false, error: 'markers must be an array' };
  if (rawMarkers.length < TRACE_MIN_MARKERS || rawMarkers.length > TRACE_MAX_MARKERS) {
    return {
      ok: false,
      error: `markers must hold ${TRACE_MIN_MARKERS} to ${TRACE_MAX_MARKERS} ids`,
    };
  }
  const markers: string[] = [];
  for (const m of rawMarkers) {
    const id = parseAuthorId(m);
    if (!id) return { ok: false, error: 'marker id invalid' };
    if (markers.includes(id)) return { ok: false, error: 'marker ids must be distinct' };
    markers.push(id);
  }
  const rawObjective = own(raw, 'objective');
  if (!isPlain(rawObjective)) return { ok: false, error: 'objective must be an object' };
  const kind = own(rawObjective, 'kind');
  if (typeof kind !== 'string' || !OBJECTIVE_SET.has(kind)) {
    return { ok: false, error: 'objective.kind invalid' };
  }
  const pos = parseTracePos(own(rawObjective, 'pos'));
  if (!pos) return { ok: false, error: 'objective.pos invalid' };
  const authorId = parseAuthorId(own(raw, 'authorId'));
  const authorKind = own(raw, 'authorKind');
  if (!authorId || (authorKind !== 'human' && authorKind !== 'agent')) {
    return { ok: false, error: 'author invalid' };
  }
  return {
    ok: true,
    value: {
      traceId,
      markers,
      objective: { kind: kind as TraceObjectiveKind, pos },
      authorId,
      authorKind,
    },
  };
}

export function parseReportReason(raw: unknown): TraceReportReason | null {
  if (!isPlain(raw)) return null;
  const reason = own(raw, 'reason');
  return typeof reason === 'string' && REASON_SET.has(reason)
    ? (reason as TraceReportReason)
    : null;
}
