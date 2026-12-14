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

/** Maximum number of packed volume chunks accepted in a single untrusted `DigSnapshot` import. */
export const MAX_DIG_SNAPSHOT_CHUNKS = 4_096;
/** Version tag stored in exported digging snapshots. */
export const DIG_SNAPSHOT_VERSION = 1;
/** Bounded stroke window for multi-stroke tasks and intervening player edits. */
export const DEFAULT_MAX_EDIT_HISTORY = 512;
/** Default author identifier recorded for single-player / local edits (design 22). */
export const DIG_AUTHOR_LOCAL = 'local';
/** Maximum length of a sanitized digging author identifier. */
export const DIG_MAX_AUTHOR_LEN = 64;

export type DigAuthorKind = 'human' | 'agent';

export interface DigEditAuthorOptions {
  /** Author identifier (`'local'` in single-player, design 22). */
  readonly author?: string;
  /** Whether the author is a human player or an AI agent explorer. */
  readonly authorKind?: DigAuthorKind;
  /** Opaque task identifier scoped to this author (design 39). */
  readonly taskId?: string;
  /** Individual stroke identifier within a task. */
  readonly opId?: string;
}

const CHUNK_EXTENT_M = VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M;
const CHUNKS_PER_TILE0 = 64 / CHUNK_EXTENT_M;
const FORBIDDEN_AUTHORS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeAuthorString(author: unknown): string | null {
  if (typeof author !== 'string') return null;
  let cleaned = '';
  for (let i = 0; i < author.length; i++) {
    const code = author.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += author[i];
  }
  const trimmed = cleaned.trim().slice(0, DIG_MAX_AUTHOR_LEN);
  if (trimmed.length === 0 || FORBIDDEN_AUTHORS.has(trimmed)) return null;
  return trimmed;
}

export function sanitizeDigAuthor(author: unknown): string {
  return normalizeAuthorString(author) ?? DIG_AUTHOR_LOCAL;
}

export function sanitizeDigAuthorKind(kind: unknown): DigAuthorKind {
  return kind === 'agent' ? 'agent' : 'human';
}

export interface DigEditEntry extends DigEditAuthorOptions {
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

export interface DigRollbackResult {
  readonly author: string;
  readonly removedCount: number;
  readonly removed: readonly DigEditEntry[];
  readonly touched: readonly VolumeChunkKey[];
}

export interface ReplayDigOptions {
  /** Skip all entries authored by this author during replay (case-sensitive after sanitization). */
  readonly excludeAuthor?: string;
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
  if (!op || typeof op !== 'object' || !op.centre || typeof op.centre !== 'object') {
    throw new RangeError('invalid dig brush op: expected object with centre');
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

function captureAffectedBefore(
  ctx: RingContext,
  store: VolumeStore,
  op: VolumeBrushOp,
): Map<string, { key: VolumeChunkKey; bytes: ArrayBuffer | null }> {
  const before = new Map<string, { key: VolumeChunkKey; bytes: ArrayBuffer | null }>();
  if (
    store.editedChunkCount === 0 ||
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

  if (
    !ctx?.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    return before;
  }
  const normCentre = normalisePos(op.centre, ctx.spec.circumferenceM);
  if (
    !Number.isFinite(normCentre.ts0) ||
    !Number.isFinite(normCentre.s) ||
    !Number.isFinite(normCentre.u) ||
    !Number.isFinite(normCentre.h)
  ) {
    return before;
  }
  const reach = op.radiusM + VOLUME_BAND_M;
  const cKey = chunkKeyAt(ctx, normCentre.ts0, normCentre.s, normCentre.u, normCentre.h);
  const span = Math.ceil(reach / CHUNK_EXTENT_M) + 1;
  const nCs = ctx.tilesAround0 * CHUNKS_PER_TILE0;
  if (!Number.isFinite(nCs) || nCs <= 0) return before;
  const side = 2 * span + 1;
  const scanVol = side * side * side;
  const safeGridBounds =
    Number.isSafeInteger(span) &&
    Number.isFinite(scanVol) &&
    Number.isSafeInteger(cKey.cu - span) &&
    Number.isSafeInteger(cKey.cu + span) &&
    Number.isSafeInteger(cKey.ch - span) &&
    Number.isSafeInteger(cKey.ch + span);

  // When the 3D scan volume exceeds the number of edited chunks (or overflows safe integers),
  // iterate existing chunks directly so large radii never freeze in an O(span^3) scan (#670).
  if (!safeGridBounds || scanVol > store.editedChunkCount) {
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
  #evicted = 0;

  constructor(maxHistory = DEFAULT_MAX_EDIT_HISTORY) {
    this.#maxHistory = Number.isFinite(maxHistory)
      ? Math.max(1, Math.floor(maxHistory))
      : DEFAULT_MAX_EDIT_HISTORY;
  }

  get length(): number {
    return this.#records.length;
  }

  /** Applied strokes older than the retained undo window, still present in terrain. */
  get evictedCount(): number {
    return this.#evicted;
  }

  get maxHistory(): number {
    return this.#maxHistory;
  }

  get entries(): readonly DigEditEntry[] {
    return this.#records.map((r) => r.entry);
  }

  clear(): void {
    this.#records.length = 0;
    this.#nextSeq = 1;
    this.#evicted = 0;
  }

  /** Returns all recorded edits attributed to `author` in sequence order. */
  entriesByAuthor(author: string): readonly DigEditEntry[] {
    const target = normalizeAuthorString(author);
    if (!target) return [];
    const out: DigEditEntry[] = [];
    for (let i = 0; i < this.#records.length; i++) {
      const entry = this.#records[i]?.entry;
      if (entry && (entry.author ?? DIG_AUTHOR_LOCAL) === target) {
        out.push(entry);
      }
    }
    return out;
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
    opts?: DigEditAuthorOptions,
  ): { readonly entry: DigEditEntry | null; readonly result: VolumeEditResult } {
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

    const entry: DigEditEntry = {
      seq: this.#nextSeq++,
      tick,
      op: snappedOp,
      touched: touchedCopy,
      hitFoundation: result.hitFoundation,
      clampedVoxels: result.clampedVoxels,
      author: sanitizeDigAuthor(opts?.author),
      authorKind: sanitizeDigAuthorKind(opts?.authorKind),
      ...(typeof opts?.taskId === 'string' && opts.taskId ? { taskId: opts.taskId } : {}),
      ...(typeof opts?.opId === 'string' && opts.opId ? { opId: opts.opId } : {}),
    };

    this.#records.push({ entry, before });
    while (this.#records.length > this.#maxHistory) {
      this.#records.shift();
      this.#evicted++;
    }

    return { entry, result };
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
    return { entry: rec.entry, touched };
  }

  /**
   * Removes every edit attributed to `author` in this log, unwinding chunk state back to the
   * earliest matching edit and deterministically replaying all surviving later edits with
   * refreshed pre-edit snapshots (design 22 moderator rollback-by-author).
   */
  rollbackByAuthor(ctx: RingContext, store: VolumeStore, author: string): DigRollbackResult {
    return this.#rollback(ctx, store, author, () => true);
  }

  /** Remove only retained strokes of one task, even when other tasks share its author. */
  rollbackByTask(
    ctx: RingContext,
    store: VolumeStore,
    author: string,
    taskId: string,
  ): DigRollbackResult {
    return this.#rollback(
      ctx,
      store,
      author,
      (entry) => entry.taskId !== undefined && entry.taskId === taskId,
    );
  }

  #rollback(
    ctx: RingContext,
    store: VolumeStore,
    author: string,
    include: (entry: DigEditEntry) => boolean,
  ): DigRollbackResult {
    const target = normalizeAuthorString(author);
    if (!target) {
      return { author: '', removedCount: 0, removed: [], touched: [] };
    }

    const matches = (entry: DigEditEntry) =>
      (entry.author ?? DIG_AUTHOR_LOCAL) === target && include(entry);
    const firstIdx = this.#records.findIndex(({ entry }) => matches(entry));
    if (firstIdx === -1) {
      return { author: target, removedCount: 0, removed: [], touched: [] };
    }

    const touchedMap = new Map<string, VolumeChunkKey>();
    for (let i = this.#records.length - 1; i >= firstIdx; i--) {
      const rec = this.#records[i] as StoredEditRecord;
      for (const [ks, { key, bytes }] of rec.before.entries()) {
        if (bytes === null) {
          store.deleteChunk(key);
        } else {
          store.unpackChunk(bytes);
        }
        touchedMap.set(ks, { cs: key.cs, cu: key.cu, ch: key.ch });
      }
    }

    const removed: DigEditEntry[] = [];
    const survivors: DigEditEntry[] = [];
    for (let i = firstIdx; i < this.#records.length; i++) {
      const entry = (this.#records[i] as StoredEditRecord).entry;
      if (matches(entry)) {
        removed.push(entry);
      } else {
        survivors.push(entry);
      }
    }
    this.#records.length = firstIdx;

    for (let i = 0; i < survivors.length; i++) {
      const surv = survivors[i] as DigEditEntry;
      const snappedOp = cloneOp(surv.op);
      const candidateBefore = captureAffectedBefore(ctx, store, snappedOp);
      const result = store.applyBrush(snappedOp);
      if (result.touched.length === 0) continue;

      const before = new Map<string, { key: VolumeChunkKey; bytes: ArrayBuffer | null }>();
      const touchedCopy: VolumeChunkKey[] = [];
      for (let j = 0; j < result.touched.length; j++) {
        const k = result.touched[j] as VolumeChunkKey;
        const copy: VolumeChunkKey = { cs: k.cs, cu: k.cu, ch: k.ch };
        touchedCopy.push(copy);
        const ks = chunkKeyId(copy.cs, copy.cu, copy.ch);
        const prev = candidateBefore.get(ks);
        before.set(ks, prev ?? { key: copy, bytes: null });
        touchedMap.set(ks, copy);
      }

      const replayedEntry: DigEditEntry = {
        ...surv,
        op: snappedOp,
        touched: touchedCopy,
        hitFoundation: result.hitFoundation,
        clampedVoxels: result.clampedVoxels,
      };
      this.#records.push({ entry: replayedEntry, before });
    }

    const touched = [...touchedMap.values()];
    touched.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
    return { author: target, removedCount: removed.length, removed, touched };
  }
}

/** Replays a sequence of recorded `DigEditEntry`s deterministically into a fresh `VolumeStore`. */
export function replayEdits(
  ctx: RingContext,
  entries: readonly DigEditEntry[],
  opts?: ReplayDigOptions,
): VolumeStore {
  const store = createVolumeStore(ctx);
  if (!Array.isArray(entries)) return store;
  const exclude =
    opts?.excludeAuthor !== undefined ? normalizeAuthorString(opts.excludeAuthor) : null;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object' || !e.op || typeof e.op !== 'object') continue;
    if (exclude !== null && (e.author ?? DIG_AUTHOR_LOCAL) === exclude) continue;
    store.applyBrush(e.op);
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
  const version = Object.hasOwn(snap, 'version') ? snap.version : undefined;
  const chunks = Object.hasOwn(snap, 'chunks') ? snap.chunks : undefined;
  if (version !== DIG_SNAPSHOT_VERSION) {
    throw new RangeError(`unsupported dig snapshot version: ${String(version)}`);
  }
  if (!Array.isArray(chunks)) {
    throw new RangeError('invalid dig snapshot: chunks must be an array');
  }
  if (chunks.length > MAX_DIG_SNAPSHOT_CHUNKS) {
    throw new RangeError(
      `invalid dig snapshot: chunk count ${chunks.length} exceeds limit ${MAX_DIG_SNAPSHOT_CHUNKS}`,
    );
  }

  // Stage into a fresh VolumeStore first so malformed buffers never corrupt live state.
  const staging = createVolumeStore(ctx);
  for (let i = 0; i < chunks.length; i++) {
    const buf = chunks[i];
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
