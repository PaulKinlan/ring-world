// Task-scoped deterministic volume edit log and exact `sidekickUndo` rollback (#4876).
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
import { DIG_AUTHOR_LOCAL, sanitizeDigAuthor, sanitizeDigAuthorKind } from '../digging/edit-log.ts';
import {
  SIDEKICK_MAX_LOG_ENTRIES,
  type SidekickAgentAuthor,
  type TerraformEditRecord,
  type TerraformUndoOutcome,
} from './types.ts';

const CHUNK_EXTENT_M = VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M;
const CHUNKS_PER_TILE0 = 64 / CHUNK_EXTENT_M;
const MAX_ID_LEN = 128;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

interface ChunkBefore {
  readonly key: VolumeChunkKey;
  readonly bytes: ArrayBuffer | null;
}

interface StoredRecord {
  readonly entry: TerraformEditRecord;
  readonly before: Map<string, ChunkBefore>;
}

/** Validates an opaque session/task/op identifier against empty, oversize, control-char, or prototype keys. */
export function isValidSidekickIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed !== value || value.length > MAX_ID_LEN) return false;
  if (FORBIDDEN_IDS.has(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Formats and validates `agent:sidekick:<ownerId>:<n>`, verifying that `sidekick` is strictly
 * addressed under `ownerId` (`${ownerId}:${digits}`). Rejects truncated or forged addresses.
 */
export function formatSidekickAuthor(
  ownerId: unknown,
  sidekick: unknown,
): SidekickAgentAuthor | null {
  if (!isValidSidekickIdentifier(ownerId) || !isValidSidekickIdentifier(sidekick)) {
    return null;
  }
  const prefix = `${ownerId}:`;
  if (!sidekick.startsWith(prefix)) return null;
  const suffix = sidekick.slice(prefix.length);
  if (!/^\d+$/.test(suffix)) return null;
  const droneNum = Number.parseInt(suffix, 10);
  if (!Number.isSafeInteger(droneNum) || droneNum < 0) return null;
  const author = `agent:sidekick:${ownerId}:${droneNum}`;
  if (author.length > MAX_ID_LEN) return null;
  return {
    ownerId,
    droneNum,
    author,
    authorKind: 'agent',
  };
}

function cloneOp(op: VolumeBrushOp): VolumeBrushOp {
  const centre = { ts0: op.centre.ts0, s: op.centre.s, u: op.centre.u, h: op.centre.h };
  if (op.kind === 'fill') {
    return {
      kind: 'fill',
      centre,
      radiusM: op.radiusM,
      strength: op.strength,
      material: op.material,
    };
  }
  if (op.kind === 'flatten') {
    return {
      kind: 'flatten',
      centre,
      radiusM: op.radiusM,
      strength: op.strength,
      targetHM: op.targetHM,
    };
  }
  return { kind: op.kind, centre, radiusM: op.radiusM, strength: op.strength };
}

function captureAffectedBefore(
  ctx: RingContext,
  store: VolumeStore,
  op: VolumeBrushOp,
): Map<string, ChunkBefore> {
  const before = new Map<string, ChunkBefore>();
  if (
    store.editedChunkCount === 0 ||
    !Number.isFinite(op.centre.ts0) ||
    !Number.isFinite(op.centre.s) ||
    !Number.isFinite(op.centre.u) ||
    !Number.isFinite(op.centre.h) ||
    !Number.isFinite(op.radiusM) ||
    op.radiusM <= 0 ||
    !ctx?.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0
  ) {
    return before;
  }

  const normCentre = normalisePos(op.centre, ctx.spec.circumferenceM);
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
 * Task-scoped deterministic volume edit log. Unlike `DigEditLog.rollbackByAuthor`, `undoTask`
 * removes only edits matching BOTH `(author, taskId)`, preserving interleaved human edits and
 * other tasks from the same sidekick, and pruning newly created chunks back to `0` bytes.
 */
export class TaskScopedVolumeLog {
  readonly #maxEntries: number;
  readonly #records: StoredRecord[] = [];
  #nextSeq = 1;

  constructor(maxEntries = SIDEKICK_MAX_LOG_ENTRIES) {
    this.#maxEntries = Number.isFinite(maxEntries)
      ? Math.max(128, Math.floor(maxEntries))
      : SIDEKICK_MAX_LOG_ENTRIES;
  }

  get length(): number {
    return this.#records.length;
  }

  get entries(): readonly TerraformEditRecord[] {
    return this.#records.map((r) => r.entry);
  }

  clear(): void {
    this.#records.length = 0;
    this.#nextSeq = 1;
  }

  /** Applies one brush stroke attributed to a sidekick task (`taskId` + `opId`). */
  applyAgentEdit(
    ctx: RingContext,
    store: VolumeStore,
    tick: number,
    opts: {
      readonly agent: SidekickAgentAuthor;
      readonly taskId: string;
      readonly opId: string;
      readonly op: VolumeBrushOp;
    },
  ): { readonly entry: TerraformEditRecord | null; readonly result: VolumeEditResult } {
    return this.#applyInternal(ctx, store, opts.op, tick, {
      taskId: opts.taskId,
      opId: opts.opId,
      author: opts.agent.author,
      authorKind: 'agent',
    });
  }

  /** Records an interleaved non-task / human edit so task-scoped replay keeps chunk parity. */
  applyHumanEdit(
    ctx: RingContext,
    store: VolumeStore,
    tick: number,
    op: VolumeBrushOp,
    author = DIG_AUTHOR_LOCAL,
  ): { readonly entry: TerraformEditRecord | null; readonly result: VolumeEditResult } {
    return this.#applyInternal(ctx, store, op, tick, {
      taskId: null,
      opId: null,
      author: sanitizeDigAuthor(author),
      authorKind: sanitizeDigAuthorKind('human'),
    });
  }

  /**
   * Authenticates `sessionOwnerId === cmd.ownerId`, verifies `cmd.sidekick` binds under that
   * owner, and rolls back only `(agent:sidekick:<owner>:<n>, cmd.taskId)` via deterministic replay.
   */
  undoTask(
    ctx: RingContext,
    store: VolumeStore,
    sessionOwnerId: string | null,
    cmd: { readonly ownerId: string; readonly sidekick: string; readonly taskId: string },
  ): TerraformUndoOutcome {
    const taskId = typeof cmd?.taskId === 'string' ? cmd.taskId : '';
    const ownerId = typeof cmd?.ownerId === 'string' ? cmd.ownerId : '';
    if (!isValidSidekickIdentifier(sessionOwnerId) || ownerId !== sessionOwnerId) {
      return {
        ok: false,
        reason: 'forbidden-owner',
        taskId,
        ownerId,
        removedCount: 0,
        touched: [],
      };
    }
    const agent = formatSidekickAuthor(sessionOwnerId, cmd.sidekick);
    if (!agent || !isValidSidekickIdentifier(taskId)) {
      return {
        ok: false,
        reason: 'invalid',
        taskId,
        ownerId: sessionOwnerId,
        removedCount: 0,
        touched: [],
      };
    }

    let firstIdx = -1;
    for (let i = 0; i < this.#records.length; i++) {
      const e = this.#records[i]?.entry;
      if (e && e.taskId === taskId && e.author === agent.author) {
        firstIdx = i;
        break;
      }
    }
    if (firstIdx === -1) {
      return {
        ok: false,
        reason: 'unknown-task',
        taskId,
        ownerId: sessionOwnerId,
        removedCount: 0,
        touched: [],
      };
    }

    const touchedMap = new Map<string, VolumeChunkKey>();
    for (let i = this.#records.length - 1; i >= firstIdx; i--) {
      const rec = this.#records[i] as StoredRecord;
      for (const [ks, { key, bytes }] of rec.before.entries()) {
        if (bytes === null) {
          store.deleteChunk(key);
        } else {
          store.unpackChunk(bytes);
        }
        touchedMap.set(ks, { cs: key.cs, cu: key.cu, ch: key.ch });
      }
    }

    let removedCount = 0;
    const survivors: TerraformEditRecord[] = [];
    for (let i = firstIdx; i < this.#records.length; i++) {
      const entry = (this.#records[i] as StoredRecord).entry;
      if (entry.taskId === taskId && entry.author === agent.author) {
        removedCount++;
      } else {
        survivors.push(entry);
      }
    }
    this.#records.length = firstIdx;

    for (let i = 0; i < survivors.length; i++) {
      const surv = survivors[i] as TerraformEditRecord;
      const snappedOp = cloneOp(surv.op);
      const candidateBefore = captureAffectedBefore(ctx, store, snappedOp);
      const result = store.applyBrush(snappedOp);
      if (result.touched.length === 0) continue;

      const before = new Map<string, ChunkBefore>();
      const touchedCopy: VolumeChunkKey[] = [];
      for (let j = 0; j < result.touched.length; j++) {
        const k = result.touched[j] as VolumeChunkKey;
        const copy: VolumeChunkKey = { cs: k.cs, cu: k.cu, ch: k.ch };
        touchedCopy.push(copy);
        const ks = chunkKeyId(copy.cs, copy.cu, copy.ch);
        before.set(ks, candidateBefore.get(ks) ?? { key: copy, bytes: null });
        touchedMap.set(ks, copy);
      }

      this.#records.push({
        entry: {
          ...surv,
          op: snappedOp,
          touched: touchedCopy,
          hitFoundation: result.hitFoundation,
          clampedVoxels: result.clampedVoxels,
        },
        before,
      });
    }

    const touched = [...touchedMap.values()];
    touched.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
    return {
      ok: true,
      reason: 'undone',
      taskId,
      ownerId: sessionOwnerId,
      removedCount,
      touched,
    };
  }

  #applyInternal(
    ctx: RingContext,
    store: VolumeStore,
    op: VolumeBrushOp,
    tick: number,
    meta: {
      readonly taskId: string | null;
      readonly opId: string | null;
      readonly author: string;
      readonly authorKind: 'human' | 'agent';
    },
  ): { readonly entry: TerraformEditRecord | null; readonly result: VolumeEditResult } {
    const snappedOp = cloneOp(op);
    const candidateBefore = captureAffectedBefore(ctx, store, snappedOp);
    const result = store.applyBrush(snappedOp);
    if (result.touched.length === 0) {
      return { entry: null, result };
    }

    const before = new Map<string, ChunkBefore>();
    const touchedCopy: VolumeChunkKey[] = [];
    for (let i = 0; i < result.touched.length; i++) {
      const k = result.touched[i] as VolumeChunkKey;
      const copy: VolumeChunkKey = { cs: k.cs, cu: k.cu, ch: k.ch };
      touchedCopy.push(copy);
      const ks = chunkKeyId(copy.cs, copy.cu, copy.ch);
      before.set(ks, candidateBefore.get(ks) ?? { key: copy, bytes: null });
    }

    const entry: TerraformEditRecord = {
      seq: this.#nextSeq++,
      tick,
      taskId: meta.taskId,
      opId: meta.opId,
      author: meta.author,
      authorKind: meta.authorKind,
      op: snappedOp,
      touched: touchedCopy,
      hitFoundation: result.hitFoundation,
      clampedVoxels: result.clampedVoxels,
    };

    this.#records.push({ entry, before });
    if (this.#records.length > this.#maxEntries) {
      this.#records.shift();
    }
    return { entry, result };
  }
}

/** Deterministically replays all surviving edits excluding `(author, taskId)` for test parity checks. */
export function replayExcludingTask(
  ctx: RingContext,
  entries: readonly TerraformEditRecord[],
  excludeAuthor: string,
  excludeTaskId: string,
): VolumeStore {
  const store = createVolumeStore(ctx);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || (e.author === excludeAuthor && e.taskId === excludeTaskId)) continue;
    store.applyBrush(e.op);
  }
  return store;
}
