// Expedition traces (#5986): pure types, strict sanitisers, client-side bounds and the
// author preview for `/_/w/:ringKey/traces`. A trace is a small ordered set of the author's
// own shared cairns plus one destination; it never carries movement history, notes or bookmarks.
import { deltaPosS, type RingPos } from '@arcward/core';
import {
  isBoundedRegionCoord,
  isValidSharedWorldPos,
  regionCoordForPos,
  type SharedWorldAuthorKind,
  type SharedWorldRegionCoord,
} from '../types.ts';

export const TRACE_OBJECTIVE_KINDS = [
  'overlook',
  'repair',
  'water',
  'shelter',
  'landmark',
] as const;
export type TraceObjectiveKind = (typeof TRACE_OBJECTIVE_KINDS)[number];
type TraceCairnKind = 'trail' | 'beacon';

export const TRACE_MIN_MARKERS = 2;
export const TRACE_MAX_MARKERS = 6;
/** Longest leg between consecutive markers, and from the last marker to the destination. */
export const TRACE_MAX_LEG_M = 2_500;
export const TRACE_MAX_ACTIVE_PER_AUTHOR = 5;
export const TRACE_RETENTION_DAYS = 30;
export const TRACE_RETENTION_MS = TRACE_RETENTION_DAYS * 86_400_000;
/** Arrival radius at a marker or the destination, metres. */
export const TRACE_ARRIVAL_RADIUS_M = 25;
/** Radius within which a trace's first live marker raises the discovery cue, metres. */
export const TRACE_CUE_RADIUS_M = 60;
export const TRACE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MAX_RING_KEY_LEN = 256;
const MAX_TRACES_PER_SNAPSHOT = 256;
const MAX_TRACE_LENGTH_M = TRACE_MAX_LEG_M * TRACE_MAX_MARKERS;

export const TRACE_OBJECTIVE_LABELS: Readonly<Record<TraceObjectiveKind, string>> = {
  overlook: 'an overlook',
  repair: 'a repair that needs a hand',
  water: 'water',
  shelter: 'shelter',
  landmark: 'a landmark',
};

export interface TraceObjective {
  readonly kind: TraceObjectiveKind;
  readonly pos: RingPos;
}

interface TraceMarker {
  readonly entityId: string;
  readonly pos: RingPos;
  readonly cairnKind: TraceCairnKind;
}

export interface TraceRecord {
  readonly traceId: string;
  readonly ringKey: string;
  readonly rs: number;
  readonly ru: number;
  readonly authorKind: SharedWorldAuthorKind;
  readonly mine: boolean;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
  /** Live markers only, in walking order. */
  readonly markers: readonly TraceMarker[];
  /** Markers removed or hidden by moderation since publishing; skipped when following. */
  readonly missingMarkers: number;
  readonly objective: TraceObjective;
  readonly lengthM: number;
}

export interface TraceRegionSnapshot {
  readonly ringKey: string;
  readonly rs: number;
  readonly ru: number;
  readonly asOf: number;
  readonly traces: readonly TraceRecord[];
}

/** Exactly the JSON body of `POST /_/w/:ringKey/traces`. */
export interface TracePublishBody {
  readonly traceId: string;
  readonly markers: readonly string[];
  readonly objective: TraceObjective;
}

/** A cairn known to this client (from the signal-cairns log). */
export interface TraceCairnCandidate {
  readonly id: string;
  readonly kind: TraceCairnKind;
  readonly pos: RingPos;
  readonly author: string;
}

export interface TraceDraft {
  readonly ringKey: string;
  /** Display ring name, shown to the author as `/w/<ring>`. */
  readonly ringName: string;
  readonly circumferenceM: number;
  readonly markers: readonly TraceMarker[];
  readonly objective: TraceObjective;
}

type TraceBoundsIssue =
  | 'too-few-markers'
  | 'too-many-markers'
  | 'duplicate-marker'
  | 'not-own-cairn'
  | 'leg-too-long'
  | 'objective-too-far'
  | 'invalid-objective'
  | 'no-ring';

export const TRACE_ISSUE_TEXT: Readonly<Record<TraceBoundsIssue, string>> = {
  'too-few-markers': `Choose at least ${TRACE_MIN_MARKERS} of your cairns.`,
  'too-many-markers': `Choose at most ${TRACE_MAX_MARKERS} cairns.`,
  'duplicate-marker': 'Each cairn can appear once.',
  'not-own-cairn': 'Only cairns you placed in this shared world can be used.',
  'leg-too-long': `Cairns must be within ${TRACE_MAX_LEG_M.toLocaleString('en')} m of each other.`,
  'objective-too-far': `The destination must be within ${TRACE_MAX_LEG_M.toLocaleString('en')} m of the last cairn.`,
  'invalid-objective': 'Choose a destination.',
  'no-ring': 'Traces need a shared world.',
};

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

export function isTraceObjectiveKind(raw: unknown): raw is TraceObjectiveKind {
  return typeof raw === 'string' && (TRACE_OBJECTIVE_KINDS as readonly string[]).includes(raw);
}

export function isValidTraceId(raw: unknown): raw is string {
  return typeof raw === 'string' && TRACE_ID_RE.test(raw);
}

function isValidRingKey(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_RING_KEY_LEN;
}

function parseTime(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string' && raw.length <= 40) {
    const t = Date.parse(raw);
    return Number.isFinite(t) && t >= 0 ? t : null;
  }
  return null;
}

/** Horizontal wrap-safe distance between two ring positions, metres. */
export function traceDistanceM(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return Number.POSITIVE_INFINITY;
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  const d = Math.hypot(ds, du);
  return Number.isFinite(d) ? d : Number.POSITIVE_INFINITY;
}

function sanitizeObjective(raw: unknown): TraceObjective | null {
  const r = asRecord(raw);
  if (!r) return null;
  const kind = own(r, 'kind');
  const pos = own(r, 'pos');
  if (!isTraceObjectiveKind(kind) || !isValidSharedWorldPos(pos)) return null;
  return { kind, pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h } };
}

function sanitizeMarker(raw: unknown): TraceMarker | null {
  const r = asRecord(raw);
  if (!r) return null;
  const entityId = own(r, 'entityId');
  const pos = own(r, 'pos');
  const cairnKind = own(r, 'cairnKind');
  if (typeof entityId !== 'string' || !ENTITY_ID_RE.test(entityId)) return null;
  if (!isValidSharedWorldPos(pos)) return null;
  if (cairnKind !== 'trail' && cairnKind !== 'beacon') return null;
  return { entityId, pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h }, cairnKind };
}

/**
 * Strictly sanitises one server `TraceRecord`. Returns null for anything malformed, for a
 * different ring than `expectedRingKey`, or for a trace already past `expiresAt` at `nowMs`.
 */
export function sanitizeTraceRecord(
  raw: unknown,
  expectedRingKey: string,
  nowMs: number,
): TraceRecord | null {
  const r = asRecord(raw);
  if (!r) return null;
  const traceId = own(r, 'traceId');
  const ringKey = own(r, 'ringKey');
  const rs = own(r, 'rs');
  const ru = own(r, 'ru');
  const authorKind = own(r, 'authorKind');
  const mine = own(r, 'mine');
  const createdAt = parseTime(own(r, 'createdAt'));
  const expiresAt = parseTime(own(r, 'expiresAt'));
  const rawMarkers = own(r, 'markers');
  const missing = own(r, 'missingMarkers');
  const objective = sanitizeObjective(own(r, 'objective'));
  const lengthM = own(r, 'lengthM');
  if (!isValidTraceId(traceId) || !isValidRingKey(ringKey) || ringKey !== expectedRingKey) {
    return null;
  }
  if (!isBoundedRegionCoord(rs) || !isBoundedRegionCoord(ru)) return null;
  if (authorKind !== 'human' && authorKind !== 'agent') return null;
  if (createdAt === null || expiresAt === null || expiresAt <= nowMs) return null;
  if (!Array.isArray(rawMarkers) || rawMarkers.length > TRACE_MAX_MARKERS) return null;
  if (typeof missing !== 'number' || !Number.isSafeInteger(missing) || missing < 0) return null;
  if (rawMarkers.length + missing > TRACE_MAX_MARKERS || !objective) return null;
  if (typeof lengthM !== 'number' || !Number.isFinite(lengthM) || lengthM < 0) return null;
  if (lengthM > MAX_TRACE_LENGTH_M) return null;
  const markers: TraceMarker[] = [];
  const seen = new Set<string>();
  for (const m of rawMarkers) {
    const marker = sanitizeMarker(m);
    if (!marker || seen.has(marker.entityId)) return null;
    seen.add(marker.entityId);
    markers.push(marker);
  }
  return {
    traceId,
    ringKey,
    rs,
    ru,
    authorKind,
    mine: mine === true,
    createdAt,
    expiresAt,
    markers,
    missingMarkers: missing,
    objective,
    lengthM,
  };
}

/**
 * Sanitises a `GET /_/w/:ringKey/traces/:rs/:ru` body. The snapshot must name the requested ring
 * and region; malformed or expired traces inside it are dropped, not trusted.
 */
export function sanitizeRegionSnapshot(
  raw: unknown,
  expected: { readonly ringKey: string; readonly rs: number; readonly ru: number },
  nowMs: number,
): TraceRegionSnapshot | null {
  const r = asRecord(raw);
  if (!r) return null;
  if (own(r, 'ringKey') !== expected.ringKey) return null;
  if (own(r, 'rs') !== expected.rs || own(r, 'ru') !== expected.ru) return null;
  const rawTraces = own(r, 'traces');
  if (!Array.isArray(rawTraces)) return null;
  const asOf = parseTime(own(r, 'asOf')) ?? nowMs;
  const traces: TraceRecord[] = [];
  const seen = new Set<string>();
  for (const t of rawTraces.slice(0, MAX_TRACES_PER_SNAPSHOT)) {
    const rec = sanitizeTraceRecord(t, expected.ringKey, nowMs);
    if (!rec || seen.has(rec.traceId)) continue;
    seen.add(rec.traceId);
    traces.push(rec);
  }
  return { ringKey: expected.ringKey, rs: expected.rs, ru: expected.ru, asOf, traces };
}

/** Total walking length: every leg plus the final leg to the destination. */
export function traceLengthM(
  markers: readonly { readonly pos: RingPos }[],
  objective: TraceObjective,
  circumferenceM: number,
): number {
  let total = 0;
  for (let i = 1; i < markers.length; i++) {
    const a = markers[i - 1];
    const b = markers[i];
    if (a && b) total += traceDistanceM(a.pos, b.pos, circumferenceM);
  }
  const last = markers[markers.length - 1];
  if (last) total += traceDistanceM(last.pos, objective.pos, circumferenceM);
  return total;
}

/** Client-side mirror of the collector's bounds. Empty means the draft may be published. */
export function checkTraceBounds(draft: TraceDraft): TraceBoundsIssue[] {
  const issues: TraceBoundsIssue[] = [];
  const circ = draft.circumferenceM;
  if (!isValidRingKey(draft.ringKey) || !(circ > 0)) issues.push('no-ring');
  if (draft.markers.length < TRACE_MIN_MARKERS) issues.push('too-few-markers');
  if (draft.markers.length > TRACE_MAX_MARKERS) issues.push('too-many-markers');
  if (new Set(draft.markers.map((m) => m.entityId)).size !== draft.markers.length) {
    issues.push('duplicate-marker');
  }
  if (!isTraceObjectiveKind(draft.objective.kind) || !isValidSharedWorldPos(draft.objective.pos)) {
    issues.push('invalid-objective');
    return issues;
  }
  for (let i = 1; i < draft.markers.length; i++) {
    const a = draft.markers[i - 1];
    const b = draft.markers[i];
    if (a && b && traceDistanceM(a.pos, b.pos, circ) > TRACE_MAX_LEG_M) {
      issues.push('leg-too-long');
      break;
    }
  }
  const last = draft.markers[draft.markers.length - 1];
  if (last && traceDistanceM(last.pos, draft.objective.pos, circ) > TRACE_MAX_LEG_M) {
    issues.push('objective-too-far');
  }
  return issues;
}

interface BuildTraceDraftInput {
  readonly ringKey: string;
  readonly ringName: string;
  readonly circumferenceM: number;
  /** Every cairn this client knows in the shared world. */
  readonly cairns: readonly TraceCairnCandidate[];
  /** True for authors that are this player (local tag or shared author id). */
  readonly isMine: (author: string) => boolean;
  /** Chosen cairn ids, in walking order. */
  readonly markerIds: readonly string[];
  readonly objective: TraceObjective;
}

export type BuildTraceDraftResult =
  | { readonly ok: true; readonly draft: TraceDraft }
  | { readonly ok: false; readonly issues: readonly TraceBoundsIssue[] };

/** The player's own shared cairns, the only ones a trace may reference. */
export function ownTraceCairns(
  cairns: readonly TraceCairnCandidate[],
  isMine: (author: string) => boolean,
): TraceCairnCandidate[] {
  return cairns.filter(
    (c) => ENTITY_ID_RE.test(c.id) && isValidSharedWorldPos(c.pos) && isMine(c.author),
  );
}

/** Builds a draft from the author's own cairns. Only ids, positions and kinds are copied. */
export function buildTraceDraft(input: BuildTraceDraftInput): BuildTraceDraftResult {
  const mine = new Map(ownTraceCairns(input.cairns, input.isMine).map((c) => [c.id, c]));
  const markers: TraceMarker[] = [];
  for (const id of input.markerIds) {
    const c = mine.get(id);
    if (!c) return { ok: false, issues: ['not-own-cairn'] };
    markers.push({ entityId: c.id, pos: c.pos, cairnKind: c.kind });
  }
  const draft: TraceDraft = {
    ringKey: input.ringKey,
    ringName: input.ringName,
    circumferenceM: input.circumferenceM,
    markers,
    objective: input.objective,
  };
  const issues = checkTraceBounds(draft);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, draft };
}

/** The exact request body: cairn ids and the destination, nothing else. */
export function toPublishBody(draft: TraceDraft, traceId: string): TracePublishBody {
  const p = draft.objective.pos;
  return {
    traceId,
    markers: draft.markers.map((m) => m.entityId),
    objective: { kind: draft.objective.kind, pos: { ts0: p.ts0, s: p.s, u: p.u, h: p.h } },
  };
}

/** The region a trace is indexed under: its first marker's 2,048 m region. */
export function traceRegionForDraft(draft: TraceDraft): SharedWorldRegionCoord | null {
  const first = draft.markers[0];
  return first ? regionCoordForPos(first.pos, draft.circumferenceM) : null;
}

interface TracePreview {
  /** `/w/<ring>`: the shared world every other explorer sees it in. */
  readonly world: string;
  readonly destination: TraceObjectiveKind;
  readonly destinationLabel: string;
  readonly markerCount: number;
  readonly lengthM: number;
  readonly lastsDays: number;
  /** Plain-text lines shown before confirmation. */
  readonly lines: readonly string[];
}

export function formatTraceLength(m: number): string {
  if (!Number.isFinite(m) || m < 0) return '0 m';
  return m < 1_000 ? `${Math.round(m)} m` : `${(m / 1_000).toFixed(1)} km`;
}

/** Exactly what other explorers will see once the trace is published. */
export function previewTrace(draft: TraceDraft): TracePreview {
  const lengthM = traceLengthM(draft.markers, draft.objective, draft.circumferenceM);
  const world = `/w/${draft.ringName}`;
  const destinationLabel = TRACE_OBJECTIVE_LABELS[draft.objective.kind];
  const count = draft.markers.length;
  return {
    world,
    destination: draft.objective.kind,
    destinationLabel,
    markerCount: count,
    lengthM,
    lastsDays: TRACE_RETENTION_DAYS,
    lines: [
      `Shared world: ${world}`,
      `Destination: ${destinationLabel}`,
      `${count} cairn${count === 1 ? '' : 's'}, ${formatTraceLength(lengthM)} in all`,
      `Others see it for ${TRACE_RETENTION_DAYS} days, or until you remove it.`,
      'Only these cairns and the destination are shared: no route history, notes or bookmarks.',
    ],
  };
}

/** A fresh idempotency key (`/^[A-Za-z0-9_-]{8,64}$/`). */
export function newTraceId(random: () => number = Math.random): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = 't';
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function' && random === Math.random) {
    const bytes = c.getRandomValues(new Uint8Array(20));
    for (const b of bytes) out += alphabet[b % alphabet.length];
    return out;
  }
  for (let i = 0; i < 20; i++) out += alphabet[Math.floor(random() * alphabet.length) % 62];
  return out;
}

/** "3 h ago" style age for the cue, never implying the author is present. */
export function formatTraceAge(createdAt: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - createdAt) / 1_000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}
