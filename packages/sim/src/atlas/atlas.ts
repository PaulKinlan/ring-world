// Pure, deterministic ring atlas state: discoveries, visited sectors, waypoints and sync throttling.
// No wall-clock time is consulted except via the caller-provided `atMs` timestamp on entries.
import {
  type AtlasEntry,
  type AtlasSnapshot,
  FEATURE_KIND_IDS,
  type Feature,
  type FeatureKind,
  type FeatureRef,
  featureRefKey,
  parseSectorKey,
  type RingKey,
  type RingPos,
  sectorKey,
  type Waypoint,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { TICK_HZ } from '../core/sim.ts';
import { ATLAS_WASM_MAX_BATCH, getAtlasWasmRuntime } from './wasm/runtime.ts';

/** Feature flag enabling the sim atlas system (`?flags=sim-atlas`). */
export const SIM_ATLAS_FLAG = 'sim-atlas';
/** Maximum active waypoints retained per ring; adding past this drops the oldest. */
export const MAX_WAYPOINTS = 16;
/** Minimum deterministic tick gap between dirty `atlas` sync snapshots (1 s at 60 Hz). */
export const ATLAS_SYNC_INTERVAL_TICKS = TICK_HZ;
/** Maximum vertical separation between player feet and feature elevation to count as arriving (m). */
export const MAX_ARRIVAL_ALTITUDE_M = 25;

export interface WaypointIdCounter {
  next: number;
}

export interface DiscoveryOutcome {
  entry: AtlasEntry;
  /** True when the feature was not previously recorded in this ring's atlas. */
  isNew: boolean;
  /** True when an existing `'surveyed'` entry was upgraded to `'arrived'`. */
  upgraded: boolean;
}

function clonePos(pos: RingPos): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

function cloneRef(ref: FeatureRef): FeatureRef {
  return { i: ref.i + 0, j: ref.j + 0, id: ref.id + 0 };
}

function cloneEntry(entry: AtlasEntry): AtlasEntry {
  return {
    ref: cloneRef(entry.ref),
    kind: entry.kind,
    nameSeed: entry.nameSeed,
    pos: clonePos(entry.pos),
    atMs: entry.atMs,
    how: entry.how,
  };
}

function cloneWaypoint(wp: Waypoint): Waypoint {
  return wp.feature
    ? { id: wp.id, pos: clonePos(wp.pos), label: wp.label, feature: cloneRef(wp.feature) }
    : { id: wp.id, pos: clonePos(wp.pos), label: wp.label };
}

function isValidRef(ref: FeatureRef | undefined): ref is FeatureRef {
  return (
    !!ref &&
    Number.isSafeInteger(ref.i) &&
    Number.isSafeInteger(ref.j) &&
    Number.isSafeInteger(ref.id)
  );
}

export function isValidPos(pos: RingPos | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function isFeatureKind(kind: string): kind is FeatureKind {
  return Object.hasOwn(FEATURE_KIND_IDS, kind);
}

function sanitizeNameSeed(seed: unknown): number {
  return typeof seed === 'number' && Number.isFinite(seed) ? Math.trunc(seed) || 0 : 0;
}

function sanitizeLabel(label: unknown): string {
  if (typeof label === 'string') return label;
  if (label === undefined || label === null) return '';
  try {
    return String(label);
  } catch {
    return '';
  }
}

/** Pure-TS reference for `withinArrivalHeight`. */
export function withinArrivalHeightTs(
  footH: number,
  feature: Pick<Feature, 'pos' | 'sizeM'>,
): boolean {
  if (!Number.isFinite(footH) || !feature || !isValidPos(feature.pos)) return false;
  const safeSize = Number.isFinite(feature.sizeM) && feature.sizeM > 0 ? feature.sizeM : 0;
  const maxVertM = Math.min(MAX_ARRIVAL_ALTITUDE_M, Math.max(8, safeSize));
  return Math.abs(footH - feature.pos.h) <= maxVertM;
}

/** True when a player's feet at `footH` are close enough vertically to arrive at `feature`. */
export function withinArrivalHeight(
  footH: number,
  feature: Pick<Feature, 'pos' | 'sizeM'>,
): boolean {
  if (!feature || !isValidPos(feature.pos)) return false;
  const rt = getAtlasWasmRuntime();
  if (rt) {
    return rt.exports.withinArrivalHeight(footH, feature.pos.h, feature.sizeM) === 1;
  }
  return withinArrivalHeightTs(footH, feature);
}

/**
 * Evaluates arrival altitude acceptance for `count` `(featH, sizeM)` feature pairs against `footH`,
 * writing `0 | 1` into `outMask` and returning the accepted count.
 */
export function withinArrivalHeightBatch(
  footH: number,
  featH: ArrayLike<number>,
  sizeM: ArrayLike<number>,
  count: number,
  outMask: Uint8Array,
): number {
  const n = Math.min(Math.max(0, count | 0), featH.length, sizeM.length);
  if (n <= 0) return 0;
  const rt = getAtlasWasmRuntime();
  if (rt) {
    const { exports, in1, in2, outMask: wasmMask } = rt;
    let total = 0;
    for (let base = 0; base < n; base += ATLAS_WASM_MAX_BATCH) {
      const chunk = Math.min(ATLAS_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        in1[i] = featH[base + i] ?? Number.NaN;
        in2[i] = sizeM[base + i] ?? 0;
      }
      total += exports.withinArrivalHeightBatch(chunk, footH);
      outMask.set(wasmMask.subarray(0, chunk), base);
    }
    return total;
  }

  let total = 0;
  const validFoot = Number.isFinite(footH);
  for (let i = 0; i < n; i++) {
    const fh = featH[i] ?? Number.NaN;
    const sz = sizeM[i] ?? 0;
    if (!validFoot || !Number.isFinite(fh)) {
      outMask[i] = 0;
      continue;
    }
    const safeSize = Number.isFinite(sz) && sz > 0 ? sz : 0;
    const maxVertM = Math.min(MAX_ARRIVAL_ALTITUDE_M, Math.max(8, safeSize));
    const ok = Math.abs(footH - fh) <= maxVertM ? 1 : 0;
    outMask[i] = ok;
    total += ok;
  }
  return total;
}

/** Per-ring atlas owned by sim. Shares a session-wide `waypointIds` counter so ids never repeat. */
export class RingAtlas {
  readonly ringKey: RingKey;
  readonly #waypointIds: WaypointIdCounter;
  readonly #entries = new Map<string, AtlasEntry>();
  readonly #visitedSectors = new Set<string>();
  readonly #waypoints: Waypoint[] = [];
  #baseSectorsVisited = 0;
  #dirty = false;
  #forceSync = false;
  #lastSyncTick = Number.NEGATIVE_INFINITY;

  constructor(ringKey: RingKey, waypointIds: WaypointIdCounter = { next: 1 }) {
    this.ringKey = ringKey;
    this.#waypointIds = waypointIds;
  }

  get entryCount(): number {
    return this.#entries.size;
  }

  get waypointCount(): number {
    return this.#waypoints.length;
  }

  get sectorsVisited(): number {
    return this.#baseSectorsVisited + this.#visitedSectors.size;
  }

  hasEntry(ref: FeatureRef): boolean {
    if (!isValidRef(ref)) return false;
    return this.#entries.has(featureRefKey(ref));
  }

  /** Marks sector `(i, j)` as stood in. Returns true only when the visited count increases. */
  visitSector(i: number, j: number): boolean {
    if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) return false;
    const key = sectorKey(i, j);
    if (this.#visitedSectors.has(key)) return false;
    this.#visitedSectors.add(key);
    this.#dirty = true;
    return true;
  }

  /**
   * Records a feature discovery (`'arrived'` or `'surveyed'`).
   * Each feature is inserted once; arriving at a previously `'surveyed'` feature upgrades `how`
   * to `'arrived'` without emitting a duplicate `isNew` signal.
   */
  recordDiscovery(
    ref: FeatureRef,
    feature: Pick<Feature, 'kind' | 'nameSeed' | 'pos'>,
    how: 'arrived' | 'surveyed',
    atMs: number,
  ): DiscoveryOutcome {
    const key = featureRefKey(ref);
    const safeAtMs = Number.isFinite(atMs) ? atMs : 0;
    const existing = this.#entries.get(key);
    if (!existing) {
      const created: AtlasEntry = {
        ref: cloneRef(ref),
        kind: feature.kind,
        nameSeed: sanitizeNameSeed(feature.nameSeed),
        pos: clonePos(feature.pos),
        atMs: safeAtMs,
        how,
      };
      this.#entries.set(key, created);
      this.#dirty = true;
      obs.event('atlas.discovery', {
        ref: key,
        kind: created.kind,
        nameSeed: created.nameSeed,
        how,
        upgraded: false,
      });
      return { entry: cloneEntry(created), isNew: true, upgraded: false };
    }
    if (existing.how === 'surveyed' && how === 'arrived') {
      existing.how = 'arrived';
      existing.atMs = safeAtMs;
      this.#dirty = true;
      obs.event('atlas.discovery', {
        ref: key,
        kind: existing.kind,
        nameSeed: existing.nameSeed,
        how: 'arrived',
        upgraded: true,
      });
      return { entry: cloneEntry(existing), isNew: false, upgraded: true };
    }
    return { entry: cloneEntry(existing), isNew: false, upgraded: false };
  }

  /**
   * Replaces state from `snapshot` (or clears when `null`).
   * Snapshots whose `ringKey` does not match the active ring are ignored and reported via `obs`.
   * Pass `standingSectorKey` (`"i/j"`) when the player is already standing on the ring so loading
   * a saved snapshot with `sectorsVisited > 0` does not double-count the current sector on reload.
   */
  loadSnapshot(snapshot: AtlasSnapshot | null, standingSectorKey: string | null = null): boolean {
    if (snapshot === null) {
      this.#entries.clear();
      this.#waypoints.length = 0;
      this.#visitedSectors.clear();
      this.#baseSectorsVisited = 0;
      this.#dirty = false;
      this.#forceSync = true;
      return true;
    }
    if (!snapshot || typeof snapshot !== 'object') {
      return false;
    }
    if (snapshot.ringKey !== this.ringKey) {
      obs.event('atlas.loadIgnored', {
        reason: 'ringKeyMismatch',
        expected: this.ringKey,
        got: snapshot.ringKey,
      });
      return false;
    }
    this.#entries.clear();
    const rawEntries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
    for (let i = 0; i < rawEntries.length; i++) {
      const raw = rawEntries[i];
      if (!raw || !isValidRef(raw.ref) || !isValidPos(raw.pos) || !isFeatureKind(raw.kind)) {
        continue;
      }
      const how = raw.how === 'arrived' ? 'arrived' : raw.how === 'surveyed' ? 'surveyed' : null;
      if (!how) continue;
      const key = featureRefKey(raw.ref);
      const prev = this.#entries.get(key);
      if (!prev || (prev.how === 'surveyed' && how === 'arrived')) {
        this.#entries.set(key, {
          ref: cloneRef(raw.ref),
          kind: raw.kind,
          nameSeed: sanitizeNameSeed(raw.nameSeed),
          pos: clonePos(raw.pos),
          atMs: Number.isFinite(raw.atMs) ? raw.atMs : 0,
          how,
        });
      }
    }

    this.#waypoints.length = 0;
    const rawWaypoints = Array.isArray(snapshot.waypoints) ? snapshot.waypoints : [];
    const dedupedWaypoints = new Map<number, Waypoint>();
    for (let i = 0; i < rawWaypoints.length; i++) {
      const wp = rawWaypoints[i];
      if (
        !wp ||
        !Number.isSafeInteger(wp.id) ||
        wp.id < 1 ||
        wp.id >= Number.MAX_SAFE_INTEGER ||
        !isValidPos(wp.pos)
      ) {
        continue;
      }
      if (wp.id >= this.#waypointIds.next) {
        this.#waypointIds.next = wp.id + 1;
      }
      dedupedWaypoints.delete(wp.id);
      const label = sanitizeLabel(wp.label);
      dedupedWaypoints.set(
        wp.id,
        isValidRef(wp.feature)
          ? {
              id: wp.id,
              pos: clonePos(wp.pos),
              label,
              feature: cloneRef(wp.feature),
            }
          : { id: wp.id, pos: clonePos(wp.pos), label },
      );
    }
    const validWaypoints = [...dedupedWaypoints.values()];
    const start = Math.max(0, validWaypoints.length - MAX_WAYPOINTS);
    for (let i = start; i < validWaypoints.length; i++) {
      this.#waypoints.push(validWaypoints[i] as Waypoint);
    }

    this.#visitedSectors.clear();
    const count =
      Number.isFinite(snapshot.sectorsVisited) && snapshot.sectorsVisited > 0
        ? Math.min(Math.floor(snapshot.sectorsVisited), Number.MAX_SAFE_INTEGER)
        : 0;
    if (Array.isArray(snapshot.visitedSectors)) {
      for (let i = 0; i < snapshot.visitedSectors.length; i++) {
        const rawKey = snapshot.visitedSectors[i];
        if (typeof rawKey !== 'string') continue;
        const parsed = parseSectorKey(rawKey);
        if (parsed) this.#visitedSectors.add(sectorKey(parsed.i, parsed.j));
      }
    } else if (count > 0) {
      // Legacy `ATLAS_VERSION = 1` snapshots written without `visitedSectors` (#542): seed known
      // sectors with the grounded standing sector plus restored `'arrived'` entry sectors up to
      // `count` so revisiting those sectors after reload does not inflate the count.
      if (standingSectorKey !== null) {
        const parsedStanding = parseSectorKey(standingSectorKey);
        if (parsedStanding) {
          this.#visitedSectors.add(sectorKey(parsedStanding.i, parsedStanding.j));
        }
      }
      for (const entry of this.#entries.values()) {
        if (this.#visitedSectors.size >= count) break;
        if (entry.how === 'arrived') {
          this.#visitedSectors.add(sectorKey(entry.ref.i, entry.ref.j));
        }
      }
    }
    this.#baseSectorsVisited = Math.max(0, count - this.#visitedSectors.size);
    this.#dirty = false;
    this.#forceSync = true;
    return true;
  }

  /** Appends a waypoint with a session-unique id, dropping the oldest when above `MAX_WAYPOINTS`. */
  setWaypoint(pos: RingPos, label: string, feature?: FeatureRef): Waypoint | null {
    if (!isValidPos(pos) || this.#waypointIds.next >= Number.MAX_SAFE_INTEGER) return null;
    const id = this.#waypointIds.next++;
    const cleanLabel = sanitizeLabel(label);
    const wp: Waypoint = isValidRef(feature)
      ? { id, pos: clonePos(pos), label: cleanLabel, feature: cloneRef(feature) }
      : { id, pos: clonePos(pos), label: cleanLabel };
    this.#waypoints.push(wp);
    while (this.#waypoints.length > MAX_WAYPOINTS) {
      this.#waypoints.shift();
    }
    this.#dirty = true;
    return cloneWaypoint(wp);
  }

  /** Removes the waypoint matching `id`. Returns true if removed. */
  clearWaypoint(id: number): boolean {
    const idx = this.#waypoints.findIndex((wp) => wp.id === id);
    if (idx < 0) return false;
    this.#waypoints.splice(idx, 1);
    this.#dirty = true;
    return true;
  }

  /** Returns a deep-cloned, plain-object `AtlasSnapshot` safe for `structuredClone`. */
  snapshot(): AtlasSnapshot {
    const entries: AtlasEntry[] = [];
    for (const entry of this.#entries.values()) {
      entries.push(cloneEntry(entry));
    }
    const waypoints: Waypoint[] = new Array(this.#waypoints.length);
    for (let i = 0; i < this.#waypoints.length; i++) {
      waypoints[i] = cloneWaypoint(this.#waypoints[i] as Waypoint);
    }
    return {
      ringKey: this.ringKey,
      entries,
      waypoints,
      sectorsVisited: this.sectorsVisited,
      visitedSectors: [...this.#visitedSectors],
    };
  }

  /** Returns a snapshot when forced (`loadAtlas`) or dirty past the 1-second tick throttle. */
  takePendingSnapshot(tick: number): AtlasSnapshot | null {
    if (!Number.isFinite(tick)) return null;
    if (Number.isFinite(this.#lastSyncTick) && tick < this.#lastSyncTick) {
      this.#lastSyncTick = tick - ATLAS_SYNC_INTERVAL_TICKS;
    }
    if (
      !this.#forceSync &&
      (!this.#dirty || tick - this.#lastSyncTick < ATLAS_SYNC_INTERVAL_TICKS)
    ) {
      return null;
    }
    this.#forceSync = false;
    this.#dirty = false;
    this.#lastSyncTick = tick;
    return this.snapshot();
  }
}
