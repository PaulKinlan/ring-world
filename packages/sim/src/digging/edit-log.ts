// Deterministic sparse edit log, exact chunk-restoring undo, replay, and snapshot persistence
// hooks for player terrain digging (task sim-digging, design 10 & 22).
import { floorMod, normalisePos } from '@arcward/core';
import {
  chunkKeyAt,
  chunkKeyId,
  createVolumeStore,
  type RingContext,
  VOLUME_BAND_M,
  VOLUME_CHUNK_VOXELS,
  VOLUME_VOXEL_M,
  type VolumeBrushOp,
  type VolumeChunkKey,
  type VolumeEditResult,
  type VolumeStore,
} from '@arcward/worldgen';

/** Version tag stored in exported digging snapshots. */
export const DIG_SNAPSHOT_VERSION = 1;
/** Default bounded undo history depth. */
export const DEFAULT_MAX_EDIT_HISTORY = 128;
const MAX_DIG_SNAPSHOT_CHUNKS = 65_536;

const CHUNK_EXTENT_M = VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M;
const CHUNKS_PER_TILE0 = 64 / CHUNK_EXTENT_M;

export interface DigEditEntry {
  readonly seq: number;
  readonly tick: number;
  readonly op: VolumeBrushOp;
  readonly touched: readonly VolumeChunkKey[];
  readonly hitFoundation: boolean;
  readonly clampedVoxels: number;
}

export interface DigSnapshot {
  readonly version: typeof DIG_SNAPSHOT_VERSION;
  readonly chunks: readonly ArrayBuffer[];
}

export interface DigUndoResult {
  readonly entry: DigEditEntry;
  readonly touched: readonly VolumeChunkKey[];
}

interface StoredEditRecord {
  readonly entry: DigEditEntry;
  /** Exact pre-edit packed chunk bytes (null means the chunk did not exist before this edit). */
  readonly before: ReadonlyMap<
    string,
    { readonly key: VolumeChunkKey; readonly bytes: ArrayBuffer | null }
  >;
}

function cloneOp(op: VolumeBrushOp): VolumeBrushOp {
  if (
    !op ||
    typeof op !== 'object' ||
    Array.isArray(op) ||
    !op.centre ||
    typeof op.centre !== 'object' ||
    Array.isArray(op.centre)
  ) {
    throw new RangeError('invalid dig brush op');
  }
  const centre = {
    ts0: op.centre.ts0,
    s: op.centre.s,
    u: op.centre.u,
    h: op.centre.h,
  };
  switch (op.kind) {
    case 'dig':
      return {
        kind: 'dig',
        centre,
        radiusM: op.radiusM,
        ...(op.strength !== undefined ? { strength: op.strength } : {}),
      };
    case 'fill':
      return {
        kind: 'fill',
        centre,
        radiusM: op.radiusM,
        material: op.material,
        ...(op.strength !== undefined ? { strength: op.strength } : {}),
      };
    case 'flatten':
      return {
        kind: 'flatten',
        centre,
        radiusM: op.radiusM,
        targetHM: op.targetHM,
        ...(op.strength !== undefined ? { strength: op.strength } : {}),
      };
    case 'smooth':
      return {
        kind: 'smooth',
        centre,
        radiusM: op.radiusM,
        ...(op.strength !== undefined ? { strength: op.strength } : {}),
      };
    default: {
      const unknownKind = (op as { kind?: unknown }).kind;
      throw new RangeError(`unknown dig brush kind: ${String(unknownKind)}`);
    }
  }
}

function cloneEntry(entry: DigEditEntry): DigEditEntry {
  const touched: VolumeChunkKey[] = new Array(entry.touched.length);
  for (let i = 0; i < entry.touched.length; i++) {
    const k = entry.touched[i] as VolumeChunkKey;
    touched[i] = { cs: k.cs, cu: k.cu, ch: k.ch };
  }
  return {
    seq: entry.seq,
    tick: entry.tick,
    op: cloneOp(entry.op),
    touched,
    hitFoundation: entry.hitFoundation,
    clampedVoxels: entry.clampedVoxels,
  };
}

function captureAffectedBefore(
  ctx: RingContext,
  store: VolumeStore,
  op: VolumeBrushOp,
): Map<string, { key: VolumeChunkKey; bytes: ArrayBuffer | null }> {
  const before = new Map<string, { key: VolumeChunkKey; bytes: ArrayBuffer | null }>();
  if (
    store.editedChunkCount === 0 ||
    !ctx?.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(op.centre.ts0) ||
    !Number.isFinite(op.centre.s) ||
    !Number.isFinite(op.centre.u) ||
    !Number.isFinite(op.centre.h) ||
    !Number.isFinite(op.radiusM) ||
    op.radiusM <= 0 ||
    (op.strength !== undefined && (!Number.isFinite(op.strength) || op.strength <= 0)) ||
    (op.kind === 'flatten' && !Number.isFinite(op.targetHM))
  ) {
    return before;
  }

  const normCentre = normalisePos(op.centre, ctx.spec.circumferenceM);
  const reach = op.radiusM + VOLUME_BAND_M;
  const cKey = chunkKeyAt(ctx, normCentre.ts0, normCentre.s, normCentre.u, normCentre.h);
  const span = Math.ceil(reach / CHUNK_EXTENT_M) + 1;
  const nCs = ctx.tilesAround0 * CHUNKS_PER_TILE0;
  const side = 2 * span + 1;
  const safeGridBounds =
    Number.isSafeInteger(span) &&
    Number.isSafeInteger(cKey.cu - span) &&
    Number.isSafeInteger(cKey.cu + span) &&
    Number.isSafeInteger(cKey.ch - span) &&
    Number.isSafeInteger(cKey.ch + span);

  // When the 3D scan volume exceeds the number of edited chunks (or overflows safe integers),
  // iterate existing chunks directly so large radii never freeze in an O(span^3) scan (#670).
  if (!safeGridBounds || side * side * side > store.editedChunkCount) {
    const edited = store.listEditedChunks();
    for (let i = 0; i < edited.length; i++) {
      const key = edited[i] as VolumeChunkKey;
      const rawDs = Math.abs(key.cs - cKey.cs);
      const wrapDs = Math.min(rawDs, nCs - rawDs);
      if (
        wrapDs <= span &&
        Math.abs(key.cu - cKey.cu) <= span &&
        Math.abs(key.ch - cKey.ch) <= span
      ) {
        before.set(chunkKeyId(key.cs, key.cu, key.ch), { key, bytes: store.packChunk(key) });
      }
    }
    return before;
  }

  for (let dcs = -span; dcs <= span; dcs++) {
    const cs = floorMod(cKey.cs + dcs, nCs);
    for (let dcu = -span; dcu <= span; dcu++) {
      const cu = cKey.cu + dcu;
      for (let dch = -span; dch <= span; dch++) {
        const ch = cKey.ch + dch;
        const key: VolumeChunkKey = { cs, cu, ch };
        if (store.hasChunk(key)) {
          before.set(chunkKeyId(key.cs, key.cu, key.ch), { key, bytes: store.packChunk(key) });
        }
      }
    }
  }
  return before;
}

/**
 * Bounded deterministic edit log supporting exact chunk-restoring undo and replay.
 */
export class DigEditLog {
  readonly #maxHistory: number;
  readonly #records: StoredEditRecord[] = [];
  #nextSeq = 1;

  constructor(maxHistory = DEFAULT_MAX_EDIT_HISTORY) {
    this.#maxHistory = Number.isFinite(maxHistory)
      ? Math.max(1, Math.floor(maxHistory))
      : DEFAULT_MAX_EDIT_HISTORY;
  }

  get length(): number {
    return this.#records.length;
  }

  get maxHistory(): number {
    return this.#maxHistory;
  }

  get entries(): readonly DigEditEntry[] {
    return this.#records.map((r) => cloneEntry(r.entry));
  }

  clear(): void {
    this.#records.length = 0;
    this.#nextSeq = 1;
  }

  /**
   * Stamps `op` into `store`, capturing exact pre-edit chunk snapshots for every touched chunk
   * so `undoLastEdit` restores the exact prior field (pruning newly created chunks back to 0 B).
   */
  applyEdit(
    ctx: RingContext,
    store: VolumeStore,
    op: VolumeBrushOp,
    tick: number,
  ): { readonly entry: DigEditEntry | null; readonly result: VolumeEditResult } {
    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('dig edit sequence overflow');
    }
    const snappedOp = cloneOp(op);
    const candidateBefore = captureAffectedBefore(ctx, store, snappedOp);
    const result = store.applyBrush(snappedOp);

    if (result.touched.length === 0) {
      return { entry: null, result };
    }

    const before = new Map<string, { key: VolumeChunkKey; bytes: ArrayBuffer | null }>();
    const touchedCopy: VolumeChunkKey[] = [];
    for (let i = 0; i < result.touched.length; i++) {
      const k = result.touched[i] as VolumeChunkKey;
      const copy: VolumeChunkKey = { cs: k.cs, cu: k.cu, ch: k.ch };
      touchedCopy.push(copy);
      const ks = chunkKeyId(copy.cs, copy.cu, copy.ch);
      const prev = candidateBefore.get(ks);
      before.set(ks, prev ?? { key: copy, bytes: null });
    }

    const safeTick = Number.isFinite(tick) ? tick : 0;
    const entry: DigEditEntry = {
      seq: this.#nextSeq++,
      tick: safeTick,
      op: snappedOp,
      touched: touchedCopy,
      hitFoundation: result.hitFoundation,
      clampedVoxels: result.clampedVoxels,
    };

    this.#records.push({ entry, before });
    while (this.#records.length > this.#maxHistory) {
      this.#records.shift();
    }

    return { entry: cloneEntry(entry), result };
  }

  /**
   * Undoes the most recent edit, restoring prior packed chunk bytes and deleting chunks that
   * did not exist prior to the edit (so fully reverted excavations return to `byteLength === 0`).
   */
  undoLastEdit(store: VolumeStore): DigUndoResult | null {
    const rec = this.#records.pop();
    if (!rec) return null;

    const touched: VolumeChunkKey[] = [];
    for (const { key, bytes } of rec.before.values()) {
      if (bytes === null) {
        store.deleteChunk(key);
      } else {
        store.unpackChunk(bytes);
      }
      touched.push({ cs: key.cs, cu: key.cu, ch: key.ch });
    }
    touched.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
    return { entry: cloneEntry(rec.entry), touched };
  }
}

/** Replays a sequence of recorded `DigEditEntry`s deterministically into a fresh `VolumeStore`. */
export function replayEdits(ctx: RingContext, entries: readonly DigEditEntry[]): VolumeStore {
  if (!ctx?.spec || !Array.isArray(entries)) {
    throw new RangeError('invalid dig replay inputs');
  }
  const store = createVolumeStore(ctx);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as DigEditEntry;
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      throw new RangeError(`invalid dig edit entry at index ${i}`);
    }
    const op = cloneOp(e.op);
    if (
      !Number.isFinite(op.centre.ts0) ||
      !Number.isFinite(op.centre.s) ||
      !Number.isFinite(op.centre.u) ||
      !Number.isFinite(op.centre.h) ||
      !Number.isFinite(op.radiusM) ||
      !(op.radiusM > 0) ||
      (op.strength !== undefined && !Number.isFinite(op.strength)) ||
      (op.kind === 'flatten' && !Number.isFinite(op.targetHM))
    ) {
      throw new RangeError(`invalid dig edit op at index ${i}`);
    }
    store.applyBrush(op);
  }
  return store;
}

/** Exports all currently edited chunks as a deterministic versioned snapshot of packed buffers. */
export function exportDigSnapshot(store: VolumeStore): DigSnapshot {
  const keys = store.listEditedChunks();
  const chunks: ArrayBuffer[] = new Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    chunks[i] = store.packChunk(keys[i] as VolumeChunkKey);
  }
  return { version: DIG_SNAPSHOT_VERSION, chunks };
}

/**
 * Validates and stages a `DigSnapshot` into a fresh `VolumeStore` without touching live state.
 * Throws `RangeError` on invalid or tampered snapshots.
 */
export function stageDigSnapshot(ctx: RingContext, snapshot: unknown): VolumeStore {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
    throw new RangeError('invalid dig snapshot: expected object');
  }
  const snap = snapshot as Partial<DigSnapshot>;
  if (snap.version !== DIG_SNAPSHOT_VERSION) {
    throw new RangeError(`unsupported dig snapshot version: ${String(snap.version)}`);
  }
  if (!Array.isArray(snap.chunks)) {
    throw new RangeError('invalid dig snapshot: chunks must be an array');
  }
  if (snap.chunks.length > MAX_DIG_SNAPSHOT_CHUNKS) {
    throw new RangeError(
      `oversized dig snapshot: ${snap.chunks.length} chunks exceeds limit (${MAX_DIG_SNAPSHOT_CHUNKS})`,
    );
  }

  // Stage into a fresh VolumeStore first so malformed buffers never corrupt live state.
  const staging = createVolumeStore(ctx);
  for (let i = 0; i < snap.chunks.length; i++) {
    const buf = snap.chunks[i];
    if (!(buf instanceof ArrayBuffer)) {
      throw new RangeError(`invalid dig snapshot chunk at index ${i}: expected ArrayBuffer`);
    }
    staging.unpackChunk(buf);
  }
  return staging;
}

/** Atomically commits a previously validated `staging` store into `store`, returning all dirty keys. */
export function commitStagedDigSnapshot(
  staging: VolumeStore,
  store: VolumeStore,
): VolumeChunkKey[] {
  const dirtyMap = new Map<string, VolumeChunkKey>();
  for (const prev of store.listEditedChunks()) {
    dirtyMap.set(chunkKeyId(prev.cs, prev.cu, prev.ch), prev);
  }

  store.clear();
  for (const key of staging.listEditedChunks()) {
    const packed = staging.packChunk(key);
    store.unpackChunk(packed);
    dirtyMap.set(chunkKeyId(key.cs, key.cu, key.ch), key);
  }

  const touched = [...dirtyMap.values()];
  touched.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
  return touched;
}

/**
 * Validates and atomically imports a `DigSnapshot` into `store`.
 * Invalid or tampered chunk buffers throw `RangeError` cleanly without mutating `store`.
 * Returns the sorted list of imported chunk keys (plus any previously edited chunks cleared).
 */
export function importDigSnapshot(
  ctx: RingContext,
  store: VolumeStore,
  snapshot: unknown,
): VolumeChunkKey[] {
  const staging = stageDigSnapshot(ctx, snapshot);
  return commitStagedDigSnapshot(staging, store);
}
