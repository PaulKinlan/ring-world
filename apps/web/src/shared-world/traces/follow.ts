// Expedition traces (#5986): the pure follow state machine, persisted per ring and capped.
//   discovered -> inspecting -> following(markerIndex) -> objective -> complete
// plus `dismissed` (the player said no) and `ended` (the trace was removed or hidden while
// being followed: guidance stops cleanly instead of pointing at a place that is gone).
import type { RingPos } from '@arcward/core';
import type { TraceStorage } from './client.ts';
import {
  isValidTraceId,
  TRACE_ARRIVAL_RADIUS_M,
  type TraceRecord,
  type TraceRegionSnapshot,
  traceDistanceM,
} from './model.ts';

type TraceFollowPhase =
  | 'discovered'
  | 'inspecting'
  | 'following'
  | 'objective'
  | 'complete'
  | 'dismissed'
  | 'ended';

const PHASES: readonly TraceFollowPhase[] = [
  'discovered',
  'inspecting',
  'following',
  'objective',
  'complete',
  'dismissed',
  'ended',
];

interface TraceFollowEntry {
  readonly traceId: string;
  readonly phase: TraceFollowPhase;
  /** Region the trace is indexed under, so a fresh snapshot of it can end a vanished trace. */
  readonly rs: number;
  readonly ru: number;
  /** Entity ids of markers already reached, in walking order. */
  readonly visited: readonly string[];
  readonly updatedAt: number;
}

export interface TraceFollowBook {
  readonly ringKey: string;
  readonly entries: readonly TraceFollowEntry[];
}

export type TraceFollowTarget =
  | { readonly kind: 'marker'; readonly index: number; readonly pos: RingPos }
  | { readonly kind: 'objective'; readonly pos: RingPos };

type TraceFollowEvent = 'marker' | 'objective' | 'complete' | 'ended';

export const TRACE_FOLLOW_KEY = 'arcward:shared-traces:follow:v1';
export const TRACE_FOLLOW_MAX_PER_RING = 32;
const TRACE_FOLLOW_MAX_RINGS = 8;

const ACTIVE: ReadonlySet<TraceFollowPhase> = new Set(['following', 'objective']);

export function isActiveFollow(entry: TraceFollowEntry | undefined): boolean {
  return entry !== undefined && ACTIVE.has(entry.phase);
}

export function emptyFollowBook(ringKey: string): TraceFollowBook {
  return { ringKey, entries: [] };
}

export function followEntry(book: TraceFollowBook, traceId: string): TraceFollowEntry | undefined {
  return book.entries.find((e) => e.traceId === traceId);
}

/** The single entry currently being followed, if any. */
export function activeFollow(book: TraceFollowBook): TraceFollowEntry | undefined {
  return book.entries.find((e) => ACTIVE.has(e.phase));
}

function capEntries(entries: readonly TraceFollowEntry[]): TraceFollowEntry[] {
  if (entries.length <= TRACE_FOLLOW_MAX_PER_RING) return [...entries];
  const sorted = [...entries].sort((a, b) => {
    const pa = ACTIVE.has(a.phase) ? 1 : 0;
    const pb = ACTIVE.has(b.phase) ? 1 : 0;
    return pa - pb || a.updatedAt - b.updatedAt;
  });
  const drop = new Set(sorted.slice(0, entries.length - TRACE_FOLLOW_MAX_PER_RING));
  return entries.filter((e) => !drop.has(e));
}

function put(book: TraceFollowBook, entry: TraceFollowEntry): TraceFollowBook {
  const others = book.entries.filter((e) => e.traceId !== entry.traceId);
  return { ringKey: book.ringKey, entries: capEntries([...others, entry]) };
}

function withPhase(
  book: TraceFollowBook,
  trace: Pick<TraceRecord, 'traceId' | 'rs' | 'ru'>,
  phase: TraceFollowPhase,
  nowMs: number,
  visited?: readonly string[],
): TraceFollowBook {
  const prev = followEntry(book, trace.traceId);
  return put(book, {
    traceId: trace.traceId,
    phase,
    rs: trace.rs,
    ru: trace.ru,
    visited: visited ?? prev?.visited ?? [],
    updatedAt: nowMs,
  });
}

/** Records a newly noticed trace. Never resurrects a dismissed, completed or ended one. */
export function discoverTrace(
  book: TraceFollowBook,
  trace: TraceRecord,
  nowMs: number,
): TraceFollowBook {
  if (trace.ringKey !== book.ringKey || followEntry(book, trace.traceId)) return book;
  return withPhase(book, trace, 'discovered', nowMs);
}

export function inspectTrace(
  book: TraceFollowBook,
  trace: TraceRecord,
  nowMs: number,
): TraceFollowBook {
  if (trace.ringKey !== book.ringKey) return book;
  const prev = followEntry(book, trace.traceId);
  if (prev && ACTIVE.has(prev.phase)) return book;
  return withPhase(book, trace, 'inspecting', nowMs);
}

export function dismissTrace(
  book: TraceFollowBook,
  trace: Pick<TraceRecord, 'traceId' | 'rs' | 'ru'>,
  nowMs: number,
): TraceFollowBook {
  return withPhase(book, trace, 'dismissed', nowMs);
}

/** The next place to walk to: the first live marker not yet reached, else the destination. */
export function followTarget(
  entry: Pick<TraceFollowEntry, 'visited'>,
  trace: TraceRecord,
): TraceFollowTarget {
  const visited = new Set(entry.visited);
  const index = trace.markers.findIndex((m) => !visited.has(m.entityId));
  const marker = index >= 0 ? trace.markers[index] : undefined;
  if (marker) return { kind: 'marker', index, pos: marker.pos };
  return { kind: 'objective', pos: trace.objective.pos };
}

/** Starts following. Only one trace is followed at a time; any other active one is set aside. */
export function followTrace(
  book: TraceFollowBook,
  trace: TraceRecord,
  nowMs: number,
): TraceFollowBook {
  if (trace.ringKey !== book.ringKey) return book;
  let next: TraceFollowBook = {
    ringKey: book.ringKey,
    entries: book.entries.map((e) =>
      ACTIVE.has(e.phase) && e.traceId !== trace.traceId
        ? { ...e, phase: 'discovered', updatedAt: nowMs }
        : e,
    ),
  };
  const prev = followEntry(next, trace.traceId);
  const visited = prev?.visited ?? [];
  const phase = followTarget({ visited }, trace).kind === 'marker' ? 'following' : 'objective';
  next = withPhase(next, trace, phase, nowMs, visited);
  return next;
}

/** Stops following without completing; the trace will not cue again. */
export function stopFollowing(
  book: TraceFollowBook,
  trace: Pick<TraceRecord, 'traceId' | 'rs' | 'ru'>,
  nowMs: number,
): TraceFollowBook {
  return dismissTrace(book, trace, nowMs);
}

interface TraceAdvanceResult {
  readonly book: TraceFollowBook;
  readonly event: TraceFollowEvent | null;
}

/**
 * Moves the followed trace on from the player's position: reaching any later live marker
 * counts for every marker before it (skipping missing or bypassed ones), and reaching the
 * destination completes the visit from any step, even if its objective was already done.
 */
export function advanceFollow(
  book: TraceFollowBook,
  trace: TraceRecord,
  pos: RingPos,
  circumferenceM: number,
  nowMs: number,
): TraceAdvanceResult {
  const entry = followEntry(book, trace.traceId);
  if (!entry || !ACTIVE.has(entry.phase) || trace.ringKey !== book.ringKey) {
    return { book, event: null };
  }
  const near = (p: RingPos): boolean =>
    traceDistanceM(pos, p, circumferenceM) <= TRACE_ARRIVAL_RADIUS_M;
  if (near(trace.objective.pos)) {
    return { book: withPhase(book, trace, 'complete', nowMs), event: 'complete' };
  }
  const target = followTarget(entry, trace);
  if (target.kind === 'objective') {
    if (entry.phase === 'objective') return { book, event: null };
    return { book: withPhase(book, trace, 'objective', nowMs), event: 'objective' };
  }
  let reached = -1;
  for (let i = trace.markers.length - 1; i >= target.index; i--) {
    const m = trace.markers[i];
    if (m && near(m.pos)) {
      reached = i;
      break;
    }
  }
  if (reached < 0) return { book, event: null };
  const visited = [...entry.visited];
  for (let i = 0; i <= reached; i++) {
    const id = trace.markers[i]?.entityId;
    if (id && !visited.includes(id)) visited.push(id);
  }
  const nextKind = followTarget({ visited }, trace).kind;
  const phase = nextKind === 'marker' ? 'following' : 'objective';
  return {
    book: withPhase(book, trace, phase, nowMs, visited),
    event: phase === 'objective' ? 'objective' : 'marker',
  };
}

/**
 * Applies a fresh region snapshot: a trace being followed that is no longer in its own
 * region's snapshot (removed, hidden, reported or expired) ends gracefully; a merely
 * discovered or inspected one is forgotten.
 */
export function reconcileFollow(
  book: TraceFollowBook,
  snap: TraceRegionSnapshot,
  nowMs: number,
): TraceAdvanceResult {
  if (snap.ringKey !== book.ringKey) return { book, event: null };
  const present = new Set(snap.traces.map((t) => t.traceId));
  let event: TraceFollowEvent | null = null;
  const entries: TraceFollowEntry[] = [];
  for (const e of book.entries) {
    if (e.rs !== snap.rs || e.ru !== snap.ru || present.has(e.traceId)) {
      entries.push(e);
    } else if (ACTIVE.has(e.phase)) {
      entries.push({ ...e, phase: 'ended', updatedAt: nowMs });
      event = 'ended';
    } else if (e.phase !== 'discovered' && e.phase !== 'inspecting') {
      entries.push(e);
    }
  }
  return { book: { ringKey: book.ringKey, entries }, event };
}

function sanitizeEntry(raw: unknown): TraceFollowEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const { traceId, phase, rs, ru, visited, updatedAt } = r;
  if (!isValidTraceId(traceId) || !PHASES.includes(phase as TraceFollowPhase)) return null;
  if (!Number.isSafeInteger(rs) || !Number.isSafeInteger(ru)) return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  if (!Array.isArray(visited) || visited.length > 6) return null;
  if (!visited.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 64)) return null;
  return {
    traceId,
    phase: phase as TraceFollowPhase,
    rs: rs as number,
    ru: ru as number,
    visited: visited as string[],
    updatedAt,
  };
}

function readRings(storage: TraceStorage | null): Record<string, unknown> {
  if (!storage) return {};
  try {
    const raw = JSON.parse(storage.getItem(TRACE_FOLLOW_KEY) ?? 'null') as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const rings = (raw as Record<string, unknown>).rings;
      if (rings && typeof rings === 'object' && !Array.isArray(rings)) {
        return rings as Record<string, unknown>;
      }
    }
  } catch {
    // Corrupt storage starts a fresh book.
  }
  return {};
}

export function loadFollowBook(storage: TraceStorage | null, ringKey: string): TraceFollowBook {
  const rings = readRings(storage);
  const raw = Object.hasOwn(rings, ringKey) ? rings[ringKey] : undefined;
  if (!Array.isArray(raw)) return emptyFollowBook(ringKey);
  const entries: TraceFollowEntry[] = [];
  for (const r of raw.slice(-TRACE_FOLLOW_MAX_PER_RING)) {
    const e = sanitizeEntry(r);
    if (e && !entries.some((x) => x.traceId === e.traceId)) entries.push(e);
  }
  return { ringKey, entries };
}

/** Persists one ring's book, keeping at most 8 rings (least recently written dropped). */
export function saveFollowBook(storage: TraceStorage | null, book: TraceFollowBook): void {
  if (!storage || book.ringKey.length === 0) return;
  const rings = readRings(storage);
  const next: Record<string, unknown> = {};
  const keys = Object.keys(rings).filter((k) => k !== book.ringKey);
  for (const k of keys.slice(-(TRACE_FOLLOW_MAX_RINGS - 1))) next[k] = rings[k];
  next[book.ringKey] = book.entries;
  try {
    storage.setItem(TRACE_FOLLOW_KEY, JSON.stringify({ v: 1, rings: next }));
  } catch {
    // Quota failures keep the in-memory book.
  }
}
