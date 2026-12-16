// Atomic snapshot export, validation/import, and cross-epoch timestamp re-anchoring for RingArtifactLog.
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { isValidCairnPhrase } from '../cairns/phrases.ts';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { Clock } from '../core/types.ts';
import {
  cloneBottle,
  cloneChime,
  cloneOp,
  clonePhrase,
  isFinitePos,
  isValidId,
  isValidSeq,
  normArtifactPos,
  sanitizeAuthor,
} from './log-shared.ts';
import { isArtifactPosOnOptionBWindow } from './option-b.ts';
import {
  ARTIFACT_MAX_OP_HISTORY,
  ARTIFACT_SNAPSHOT_VERSION,
  type ArtifactOp,
  type ArtifactSnapshot,
  type BottleRecord,
  type ChimeRecord,
  isValidChimeMaterial,
  isValidChimeScale,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
} from './types.ts';

export type SnapshotSpecFilter =
  | (Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'widthM' | 'ends' | 'bands' | 'generator'>>)
  | undefined;

export interface ParsedArtifactSnapshotState {
  readonly bottles: Map<string, BottleRecord>;
  readonly drifting: Map<string, BottleRecord>;
  readonly chimes: Map<string, ChimeRecord>;
  readonly ops: ArtifactOp[];
  readonly nextSeq: number;
}

function checkSnapshotBounds(spec: SnapshotSpecFilter, normPos: RingPos, index: number): boolean {
  if (!spec) return true;
  if (
    typeof spec.widthM === 'number' &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Math.abs(normPos.u) > spec.widthM * 0.5
  ) {
    obs.event('artifacts.store.rejected', { reason: 'out-of-bounds', index });
    return false;
  }
  if (isArtifactPosOnOptionBWindow(spec, normPos)) {
    obs.event('artifacts.store.rejected', { reason: 'option-b-window', index });
    return false;
  }
  return true;
}

export function buildArtifactSnapshot(
  ringKey: RingKey,
  nextSeq: number,
  rawBottles: Iterable<BottleRecord>,
  rawChimes: Iterable<ChimeRecord>,
  rawOps: readonly ArtifactOp[],
): ArtifactSnapshot {
  const bottles: BottleRecord[] = [];
  for (const b of rawBottles) bottles.push(cloneBottle(b));
  bottles.sort((a, b) => a.seq - b.seq);

  const chimes: ChimeRecord[] = [];
  for (const c of rawChimes) chimes.push(cloneChime(c));
  chimes.sort((a, b) => a.seq - b.seq);

  const ops: ArtifactOp[] = new Array(rawOps.length);
  for (let i = 0; i < rawOps.length; i++) {
    ops[i] = cloneOp(rawOps[i] as ArtifactOp);
  }

  return {
    version: ARTIFACT_SNAPSHOT_VERSION,
    ringKey,
    nextSeq,
    bottles,
    chimes,
    ops,
  };
}

export function parseArtifactSnapshot(
  ringKey: RingKey,
  raw: unknown,
  circumferenceM: number,
  spec: SnapshotSpecFilter,
): ParsedArtifactSnapshotState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    obs.event('artifacts.store.rejected', { reason: 'not-object' });
    return null;
  }
  if (circumferenceM !== 0 && (!Number.isFinite(circumferenceM) || circumferenceM < 0)) {
    obs.event('artifacts.store.rejected', { reason: 'invalid-circumference' });
    return null;
  }
  const snap = raw as Partial<ArtifactSnapshot>;
  if (snap.version !== ARTIFACT_SNAPSHOT_VERSION) {
    obs.event('artifacts.store.rejected', { reason: 'version', version: snap.version });
    return null;
  }
  if (snap.ringKey !== ringKey) {
    obs.event('artifacts.store.rejected', {
      reason: 'ringKeyMismatch',
      expected: ringKey,
      got: snap.ringKey,
    });
    return null;
  }
  if (!Array.isArray(snap.bottles) || !Array.isArray(snap.chimes) || !Array.isArray(snap.ops)) {
    obs.event('artifacts.store.rejected', { reason: 'invalid-arrays' });
    return null;
  }
  if (
    !Number.isSafeInteger(snap.nextSeq) ||
    (snap.nextSeq as number) < 1 ||
    (snap.nextSeq as number) >= Number.MAX_SAFE_INTEGER
  ) {
    obs.event('artifacts.store.rejected', { reason: 'invalid-seq' });
    return null;
  }
  if (snap.bottles.length > MAX_BOTTLES_PER_RING || snap.chimes.length > MAX_CHIMES_PER_RING) {
    obs.event('artifacts.store.rejected', { reason: 'capacity-exceeded' });
    return null;
  }
  if (snap.ops.length > ARTIFACT_MAX_OP_HISTORY * 8) {
    obs.event('artifacts.store.rejected', { reason: 'ops-history-exceeded' });
    return null;
  }

  const seenIds = new Set<string>();
  const nextBottles = new Map<string, BottleRecord>();
  const nextDrifting = new Map<string, BottleRecord>();
  const nextChimes = new Map<string, ChimeRecord>();
  let maxSeq = (snap.nextSeq as number) - 1;

  for (let i = 0; i < snap.bottles.length; i++) {
    const b = snap.bottles[i] as Partial<BottleRecord> | undefined;
    if (
      !b ||
      Array.isArray(b) ||
      b.kind !== 'bottle' ||
      !isValidId(b.id) ||
      seenIds.has(b.id) ||
      !isFinitePos(b.originPos) ||
      !isFinitePos(b.pos) ||
      !isValidCairnPhrase(b.phrase) ||
      (b.state !== 'drifting' && b.state !== 'beached') ||
      !Number.isFinite(b.traveledM) ||
      (b.traveledM as number) < 0 ||
      !Number.isFinite(b.createdSimS) ||
      !Number.isFinite(b.lastSimS) ||
      !isValidSeq(b.seq)
    ) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-bottle', index: i });
      return null;
    }
    const normOrigin = normArtifactPos(b.originPos, circumferenceM);
    const normPos = normArtifactPos(b.pos, circumferenceM);
    if (!isFinitePos(normOrigin) || !isFinitePos(normPos)) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-bottle', index: i });
      return null;
    }
    if (!checkSnapshotBounds(spec, normPos, i)) return null;
    seenIds.add(b.id);
    if ((b.seq as number) > maxSeq) maxSeq = b.seq as number;
    const rec: BottleRecord = {
      id: b.id,
      kind: 'bottle',
      originPos: normOrigin,
      pos: normPos,
      phrase: clonePhrase(b.phrase),
      state: b.state,
      traveledM: b.traveledM as number,
      author: sanitizeAuthor(b.author),
      createdSimS: b.createdSimS as number,
      lastSimS: Math.max(b.createdSimS as number, b.lastSimS as number),
      seq: b.seq as number,
    };
    nextBottles.set(b.id, rec);
    if (rec.state === 'drifting') nextDrifting.set(b.id, rec);
  }

  for (let i = 0; i < snap.chimes.length; i++) {
    const c = snap.chimes[i] as Partial<ChimeRecord> | undefined;
    if (
      !c ||
      Array.isArray(c) ||
      c.kind !== 'chime' ||
      !isValidId(c.id) ||
      seenIds.has(c.id) ||
      !isFinitePos(c.pos) ||
      !isValidChimeScale(c.scale) ||
      !isValidChimeMaterial(c.material) ||
      !Number.isFinite(c.createdSimS) ||
      !isValidSeq(c.seq)
    ) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-chime', index: i });
      return null;
    }
    const normPos = normArtifactPos(c.pos, circumferenceM);
    if (!isFinitePos(normPos)) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-chime', index: i });
      return null;
    }
    if (!checkSnapshotBounds(spec, normPos, i)) return null;
    seenIds.add(c.id);
    if ((c.seq as number) > maxSeq) maxSeq = c.seq as number;
    nextChimes.set(c.id, {
      id: c.id,
      kind: 'chime',
      pos: normPos,
      scale: c.scale,
      material: c.material,
      author: sanitizeAuthor(c.author),
      createdSimS: c.createdSimS as number,
      seq: c.seq as number,
    });
  }

  const nextOps: ArtifactOp[] = [];
  const opStart = Math.max(0, snap.ops.length - ARTIFACT_MAX_OP_HISTORY);
  for (let i = 0; i < snap.ops.length; i++) {
    const op = snap.ops[i] as Partial<ArtifactOp> | undefined;
    if (
      !op ||
      typeof op !== 'object' ||
      Array.isArray(op) ||
      !isValidId(op.id) ||
      !isValidSeq(op.seq) ||
      !Number.isFinite(op.simTimeS)
    ) {
      obs.event('artifacts.store.rejected', { reason: 'invalid-op', index: i });
      return null;
    }
    if ((op.seq as number) > maxSeq) maxSeq = op.seq as number;
    if (op.kind === 'place-bottle') {
      if (!isFinitePos(op.pos) || !isValidCairnPhrase(op.phrase)) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-bottle-op', index: i });
        return null;
      }
      const normPos = normArtifactPos(op.pos, circumferenceM);
      if (!isFinitePos(normPos)) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-bottle-op', index: i });
        return null;
      }
      if (i >= opStart) {
        nextOps.push({
          kind: 'place-bottle',
          seq: op.seq as number,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS as number,
          id: op.id,
          pos: normPos,
          phrase: clonePhrase(op.phrase),
        });
      }
    } else if (op.kind === 'place-chime') {
      if (
        !isFinitePos(op.pos) ||
        !isValidChimeScale(op.scale) ||
        !isValidChimeMaterial(op.material)
      ) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-chime-op', index: i });
        return null;
      }
      const normPos = normArtifactPos(op.pos, circumferenceM);
      if (!isFinitePos(normPos)) {
        obs.event('artifacts.store.rejected', { reason: 'invalid-chime-op', index: i });
        return null;
      }
      if (i >= opStart) {
        nextOps.push({
          kind: 'place-chime',
          seq: op.seq as number,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS as number,
          id: op.id,
          pos: normPos,
          scale: op.scale,
          material: op.material,
        });
      }
    } else if (op.kind === 'remove') {
      if (i >= opStart) {
        nextOps.push({
          kind: 'remove',
          seq: op.seq as number,
          author: sanitizeAuthor(op.author),
          simTimeS: op.simTimeS as number,
          id: op.id,
        });
      }
    } else {
      obs.event('artifacts.store.rejected', { reason: 'unknown-op-kind', index: i });
      return null;
    }
  }

  return {
    bottles: nextBottles,
    drifting: nextDrifting,
    chimes: nextChimes,
    ops: nextOps,
    nextSeq: maxSeq + 1,
  };
}

export function reanchorArtifactEntries(
  clock: Clock,
  bottles: Map<string, BottleRecord>,
  drifting: Map<string, BottleRecord>,
  chimes: Map<string, ChimeRecord>,
  ops: ArtifactOp[],
): number {
  if (bottles.size === 0 && chimes.size === 0 && ops.length === 0) return 0;
  const stamps: number[] = [];
  for (const b of bottles.values()) stamps.push(b.createdSimS, b.lastSimS);
  for (const c of chimes.values()) stamps.push(c.createdSimS);
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op) stamps.push(op.simTimeS);
  }
  const shiftS = computeSimTimestampShiftS(stamps, clock);
  if (shiftS === 0) return 0;
  for (const [id, b] of bottles) {
    const nextCreated = shiftSimTimestamp(b.createdSimS, shiftS);
    const nextLast = Math.max(nextCreated, shiftSimTimestamp(b.lastSimS, shiftS));
    const next: BottleRecord = {
      ...b,
      createdSimS: nextCreated,
      lastSimS: nextLast,
    };
    bottles.set(id, next);
    if (drifting.has(id)) {
      drifting.set(id, next);
    }
  }
  for (const [id, c] of chimes) {
    chimes.set(id, {
      ...c,
      createdSimS: shiftSimTimestamp(c.createdSimS, shiftS),
    });
  }
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i] as ArtifactOp;
    ops[i] = {
      ...op,
      simTimeS: shiftSimTimestamp(op.simTimeS, shiftS),
    };
  }
  return shiftS;
}
