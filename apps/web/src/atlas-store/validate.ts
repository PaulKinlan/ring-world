import {
  ATLAS_VERSION,
  type AtlasSnapshot,
  FEATURE_KIND_IDS,
  parseSectorKey,
  type RingKey,
} from '@arcward/core';

/** Stored envelope written to the `rings` IndexedDB object store (keyed by `ringKey`). */
export interface StoredAtlasRecord {
  readonly version: number;
  readonly ringKey: RingKey;
  readonly savedAtMs: number;
  readonly snapshot: AtlasSnapshot;
}

/** Lightweight per-ring summary returned by `AtlasStore.rings()`. */
export interface AtlasRingSummary {
  readonly ringKey: RingKey;
  readonly entries: number;
  readonly savedAtMs: number;
}

export type AtlasRejectReason =
  | 'not-object'
  | 'unknown-version'
  | 'ring-key-mismatch'
  | 'invalid-saved-at'
  | 'invalid-snapshot'
  | 'invalid-entry'
  | 'invalid-waypoint';

/**
 * Privacy-safe rejection details passed to `obs.event('atlas.store.rejected', ...)`.
 * Intentionally omits ring keys, coordinates, waypoint labels, and entry counts so nothing
 * about the player's atlas leaves the browser.
 */
export interface AtlasRejectInfo {
  readonly reason: AtlasRejectReason;
  readonly foundVersion?: number;
}

export type ValidateAtlasResult =
  | { readonly ok: true; readonly snapshot: AtlasSnapshot }
  | { readonly ok: false; readonly info: AtlasRejectInfo };

export interface ValidateOptions {
  /** Maximum synchronous validation duration (ms) before yielding a macrotask. Default 8. */
  readonly sliceBudgetMs?: number;
  /** Number of entries or waypoints checked between clock probes. Default 2000. */
  readonly chunkSize?: number;
  readonly now?: () => number;
}

const VALID_FEATURE_KINDS = new Set<string>(Object.keys(FEATURE_KIND_IDS));
const DEFAULT_SLICE_BUDGET_MS = 8;
const DEFAULT_CHUNK_SIZE = 2_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidFeatureRef(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.i === 'number' &&
    Number.isSafeInteger(value.i) &&
    typeof value.j === 'number' &&
    Number.isSafeInteger(value.j) &&
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id)
  );
}

function isValidRingPos(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.ts0 === 'number' &&
    Number.isSafeInteger(value.ts0) &&
    typeof value.s === 'number' &&
    Number.isFinite(value.s) &&
    typeof value.u === 'number' &&
    Number.isFinite(value.u) &&
    typeof value.h === 'number' &&
    Number.isFinite(value.h)
  );
}

function isValidEntry(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isValidFeatureRef(value.ref) &&
    typeof value.kind === 'string' &&
    VALID_FEATURE_KINDS.has(value.kind) &&
    typeof value.nameSeed === 'number' &&
    Number.isFinite(value.nameSeed) &&
    isValidRingPos(value.pos) &&
    typeof value.atMs === 'number' &&
    Number.isFinite(value.atMs) &&
    (value.how === 'arrived' || value.how === 'surveyed')
  );
}

function isValidWaypoint(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'number' &&
    Number.isSafeInteger(value.id) &&
    isValidRingPos(value.pos) &&
    typeof value.label === 'string' &&
    (value.feature === undefined || isValidFeatureRef(value.feature))
  );
}

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function safeClock(now: () => number): number {
  try {
    const t = now();
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
}

function reject(reason: AtlasRejectReason, foundVersion?: number): ValidateAtlasResult {
  const info: AtlasRejectInfo = foundVersion === undefined ? { reason } : { reason, foundVersion };
  return { ok: false, info };
}

/**
 * Validates the version envelope and full structural shape of a stored atlas record.
 * Loops in chunks and yields a macrotask only when a slice exceeds `sliceBudgetMs` (8 ms)
 * so validating 10,000+ entries never blocks the main thread past the 50 ms budget.
 */
export async function validateAtlasRecord(
  raw: unknown,
  expectedRingKey: RingKey,
  opts: ValidateOptions = {},
): Promise<ValidateAtlasResult> {
  if (!isRecord(raw)) return reject('not-object');
  if (raw.version !== ATLAS_VERSION) {
    return reject(
      'unknown-version',
      typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : undefined,
    );
  }
  if (
    typeof expectedRingKey !== 'string' ||
    expectedRingKey.length === 0 ||
    typeof raw.ringKey !== 'string' ||
    raw.ringKey !== expectedRingKey
  ) {
    return reject('ring-key-mismatch');
  }
  if (typeof raw.savedAtMs !== 'number' || !Number.isFinite(raw.savedAtMs)) {
    return reject('invalid-saved-at');
  }
  const snap = raw.snapshot;
  if (!isRecord(snap)) return reject('invalid-snapshot');
  if (snap.ringKey !== expectedRingKey) return reject('ring-key-mismatch');
  if (
    typeof snap.sectorsVisited !== 'number' ||
    !Number.isSafeInteger(snap.sectorsVisited) ||
    snap.sectorsVisited < 0 ||
    !Array.isArray(snap.entries) ||
    !Array.isArray(snap.waypoints) ||
    (snap.visitedSectors !== undefined && !Array.isArray(snap.visitedSectors))
  ) {
    return reject('invalid-snapshot');
  }

  const sliceBudgetMs =
    opts.sliceBudgetMs !== undefined &&
    Number.isFinite(opts.sliceBudgetMs) &&
    opts.sliceBudgetMs >= 0
      ? opts.sliceBudgetMs
      : DEFAULT_SLICE_BUDGET_MS;
  const chunkSize =
    opts.chunkSize !== undefined && Number.isFinite(opts.chunkSize)
      ? Math.max(1, Math.floor(opts.chunkSize))
      : DEFAULT_CHUNK_SIZE;
  const now = opts.now ?? (() => performance.now());
  let sliceStart = safeClock(now);
  const maybeYield = async (): Promise<void> => {
    const t = safeClock(now);
    const elapsed = t - sliceStart;
    if (!Number.isFinite(elapsed) || elapsed < 0) {
      // Clock jumped backward or wrapped; rebase so future slices still yield.
      sliceStart = t;
      return;
    }
    if (elapsed >= sliceBudgetMs) {
      await yieldMacrotask();
      sliceStart = safeClock(now);
    }
  };

  const entries = snap.entries;
  for (let i = 0; i < entries.length; i++) {
    if (i > 0 && i % chunkSize === 0) await maybeYield();
    if (!isValidEntry(entries[i])) return reject('invalid-entry');
  }

  const waypoints = snap.waypoints;
  if (waypoints.length > 0 && entries.length > 0) await maybeYield();
  for (let i = 0; i < waypoints.length; i++) {
    if (i > 0 && i % chunkSize === 0) await maybeYield();
    if (!isValidWaypoint(waypoints[i])) return reject('invalid-waypoint');
  }

  if (snap.visitedSectors !== undefined) {
    const visited = snap.visitedSectors as unknown[];
    if (visited.length > 0 && (entries.length > 0 || waypoints.length > 0)) await maybeYield();
    for (let i = 0; i < visited.length; i++) {
      if (i > 0 && i % chunkSize === 0) await maybeYield();
      const key = visited[i];
      if (typeof key !== 'string' || parseSectorKey(key) === null) {
        return reject('invalid-snapshot');
      }
    }
  }

  return { ok: true, snapshot: snap as unknown as AtlasSnapshot };
}

/**
 * Extracts summary metadata for `AtlasStore.rings()`, returning `null` for corrupt or
 * unknown-version records without scanning every entry.
 */
export function readRingSummary(raw: unknown): AtlasRingSummary | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== ATLAS_VERSION) return null;
  if (typeof raw.ringKey !== 'string' || raw.ringKey.length === 0) return null;
  if (typeof raw.savedAtMs !== 'number' || !Number.isFinite(raw.savedAtMs)) return null;
  const snap = raw.snapshot;
  if (!isRecord(snap)) return null;
  if (snap.ringKey !== raw.ringKey) return null;
  if (
    !Array.isArray(snap.entries) ||
    !Array.isArray(snap.waypoints) ||
    (snap.visitedSectors !== undefined && !Array.isArray(snap.visitedSectors)) ||
    typeof snap.sectorsVisited !== 'number' ||
    !Number.isSafeInteger(snap.sectorsVisited) ||
    snap.sectorsVisited < 0
  ) {
    return null;
  }
  return {
    ringKey: raw.ringKey,
    entries: snap.entries.length,
    savedAtMs: raw.savedAtMs,
  };
}
