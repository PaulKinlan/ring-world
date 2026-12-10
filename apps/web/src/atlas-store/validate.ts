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
export const MAX_ATLAS_ENTRIES = 100_000;
export const MAX_ATLAS_WAYPOINTS = 10_000;
export const MAX_ATLAS_VISITED_SECTORS = 100_000;
export const MAX_ATLAS_WAYPOINT_LABEL_LEN = 1_024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

function isValidFeatureRef(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const i = own(value, 'i');
  const j = own(value, 'j');
  const id = own(value, 'id');
  return (
    typeof i === 'number' &&
    Number.isSafeInteger(i) &&
    typeof j === 'number' &&
    Number.isSafeInteger(j) &&
    typeof id === 'number' &&
    Number.isSafeInteger(id)
  );
}

function isValidRingPos(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const ts0 = own(value, 'ts0');
  const s = own(value, 's');
  const u = own(value, 'u');
  const h = own(value, 'h');
  return (
    typeof ts0 === 'number' &&
    Number.isSafeInteger(ts0) &&
    typeof s === 'number' &&
    Number.isFinite(s) &&
    typeof u === 'number' &&
    Number.isFinite(u) &&
    typeof h === 'number' &&
    Number.isFinite(h)
  );
}

function isValidEntry(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const kind = own(value, 'kind');
  const nameSeed = own(value, 'nameSeed');
  const atMs = own(value, 'atMs');
  const how = own(value, 'how');
  return (
    isValidFeatureRef(own(value, 'ref')) &&
    typeof kind === 'string' &&
    VALID_FEATURE_KINDS.has(kind) &&
    typeof nameSeed === 'number' &&
    Number.isFinite(nameSeed) &&
    isValidRingPos(own(value, 'pos')) &&
    typeof atMs === 'number' &&
    Number.isFinite(atMs) &&
    (how === 'arrived' || how === 'surveyed')
  );
}

function isValidWaypoint(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const id = own(value, 'id');
  const label = own(value, 'label');
  const feature = own(value, 'feature');
  return (
    typeof id === 'number' &&
    Number.isSafeInteger(id) &&
    isValidRingPos(own(value, 'pos')) &&
    typeof label === 'string' &&
    label.length <= MAX_ATLAS_WAYPOINT_LABEL_LEN &&
    !hasControlChar(label) &&
    (feature === undefined || isValidFeatureRef(feature))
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
  const rawVersion = own(raw, 'version');
  if (rawVersion !== ATLAS_VERSION) {
    return reject(
      'unknown-version',
      typeof rawVersion === 'number' && Number.isFinite(rawVersion) ? rawVersion : undefined,
    );
  }
  const rawRingKey = own(raw, 'ringKey');
  if (
    typeof expectedRingKey !== 'string' ||
    expectedRingKey.length === 0 ||
    typeof rawRingKey !== 'string' ||
    rawRingKey !== expectedRingKey
  ) {
    return reject('ring-key-mismatch');
  }
  const rawSavedAtMs = own(raw, 'savedAtMs');
  if (typeof rawSavedAtMs !== 'number' || !Number.isFinite(rawSavedAtMs)) {
    return reject('invalid-saved-at');
  }
  const snap = own(raw, 'snapshot');
  if (!isRecord(snap)) return reject('invalid-snapshot');
  if (own(snap, 'ringKey') !== expectedRingKey) return reject('ring-key-mismatch');
  const sectorsVisited = own(snap, 'sectorsVisited');
  const entries = own(snap, 'entries');
  const waypoints = own(snap, 'waypoints');
  const visitedSectors = own(snap, 'visitedSectors');
  if (
    typeof sectorsVisited !== 'number' ||
    !Number.isSafeInteger(sectorsVisited) ||
    sectorsVisited < 0 ||
    !Array.isArray(entries) ||
    entries.length > MAX_ATLAS_ENTRIES ||
    !Array.isArray(waypoints) ||
    waypoints.length > MAX_ATLAS_WAYPOINTS ||
    (visitedSectors !== undefined &&
      (!Array.isArray(visitedSectors) || visitedSectors.length > MAX_ATLAS_VISITED_SECTORS))
  ) {
    return reject('invalid-snapshot');
  }

  const safeOpts: ValidateOptions = isRecord(opts) ? (opts as ValidateOptions) : {};
  const sliceBudgetMs =
    typeof safeOpts.sliceBudgetMs === 'number' &&
    Number.isFinite(safeOpts.sliceBudgetMs) &&
    safeOpts.sliceBudgetMs >= 0
      ? safeOpts.sliceBudgetMs
      : DEFAULT_SLICE_BUDGET_MS;
  const chunkSize =
    typeof safeOpts.chunkSize === 'number' && Number.isFinite(safeOpts.chunkSize)
      ? Math.max(1, Math.floor(safeOpts.chunkSize))
      : DEFAULT_CHUNK_SIZE;
  const now = typeof safeOpts.now === 'function' ? safeOpts.now : () => performance.now();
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

  for (let i = 0; i < entries.length; i++) {
    if (i > 0 && i % chunkSize === 0) await maybeYield();
    if (!Object.hasOwn(entries, i) || !isValidEntry(entries[i])) return reject('invalid-entry');
  }

  if (waypoints.length > 0 && entries.length > 0) await maybeYield();
  for (let i = 0; i < waypoints.length; i++) {
    if (i > 0 && i % chunkSize === 0) await maybeYield();
    if (!Object.hasOwn(waypoints, i) || !isValidWaypoint(waypoints[i])) {
      return reject('invalid-waypoint');
    }
  }

  if (visitedSectors !== undefined) {
    const visited = visitedSectors as unknown[];
    if (visited.length > 0 && (entries.length > 0 || waypoints.length > 0)) await maybeYield();
    for (let i = 0; i < visited.length; i++) {
      if (i > 0 && i % chunkSize === 0) await maybeYield();
      if (!Object.hasOwn(visited, i)) return reject('invalid-snapshot');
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
  if (own(raw, 'version') !== ATLAS_VERSION) return null;
  const rawRingKey = own(raw, 'ringKey');
  if (typeof rawRingKey !== 'string' || rawRingKey.length === 0) return null;
  const rawSavedAtMs = own(raw, 'savedAtMs');
  if (typeof rawSavedAtMs !== 'number' || !Number.isFinite(rawSavedAtMs)) return null;
  const snap = own(raw, 'snapshot');
  if (!isRecord(snap)) return null;
  if (own(snap, 'ringKey') !== rawRingKey) return null;
  const entries = own(snap, 'entries');
  const waypoints = own(snap, 'waypoints');
  const visitedSectors = own(snap, 'visitedSectors');
  const sectorsVisited = own(snap, 'sectorsVisited');
  if (
    !Array.isArray(entries) ||
    entries.length > MAX_ATLAS_ENTRIES ||
    !Array.isArray(waypoints) ||
    waypoints.length > MAX_ATLAS_WAYPOINTS ||
    (visitedSectors !== undefined &&
      (!Array.isArray(visitedSectors) || visitedSectors.length > MAX_ATLAS_VISITED_SECTORS)) ||
    typeof sectorsVisited !== 'number' ||
    !Number.isSafeInteger(sectorsVisited) ||
    sectorsVisited < 0
  ) {
    return null;
  }
  return {
    ringKey: rawRingKey,
    entries: entries.length,
    savedAtMs: rawSavedAtMs,
  };
}
