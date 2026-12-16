// Shared validation guards, deep clones, chime seeding, and patina helpers for RingArtifactLog.
import type { RingPos, RingSpec, Water } from '@arcward/core';
import type { FeatureSource } from '../atlas/state.ts';
import type { CairnPhrase } from '../cairns/phrases.ts';
import { normaliseArtifactPosSafe } from './option-b.ts';
import {
  ARTIFACT_AUTHOR_LOCAL,
  ARTIFACT_MAX_OP_HISTORY,
  ARTIFACT_WEATHERING_WINDOW_S,
  type ArtifactOp,
  type ArtifactRecord,
  type BottleRecord,
  type ChimeRecord,
} from './types.ts';

const MAX_SAFE_RING_COORD = 1e15;

export interface ArtifactValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastPlaceTick: number;
  readonly water?: Water | null;
  readonly featureSource?: FeatureSource | null;
  readonly spawnAnchor?: RingPos | null;
}

export function isValidId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 64 &&
    id !== '__proto__' &&
    id !== 'constructor' &&
    id !== 'prototype'
  );
}

export function isValidSeq(seq: unknown): seq is number {
  return (
    typeof seq === 'number' &&
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    seq < Number.MAX_SAFE_INTEGER - 1
  );
}

export function isFinitePos(pos: RingPos | undefined | null): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

export function clonePos(pos: RingPos): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

export function clonePhrase(p: CairnPhrase): CairnPhrase {
  return {
    direction: p.direction,
    subject: p.subject,
    distance: p.distance,
    glyph: p.glyph,
  };
}

export function cloneBottle(rec: BottleRecord): BottleRecord {
  return {
    id: rec.id,
    kind: 'bottle',
    originPos: clonePos(rec.originPos),
    pos: clonePos(rec.pos),
    phrase: clonePhrase(rec.phrase),
    state: rec.state,
    traveledM: rec.traveledM,
    author: rec.author,
    createdSimS: rec.createdSimS,
    lastSimS: rec.lastSimS,
    seq: rec.seq,
  };
}

export function cloneChime(rec: ChimeRecord): ChimeRecord {
  return {
    id: rec.id,
    kind: 'chime',
    pos: clonePos(rec.pos),
    scale: rec.scale,
    material: rec.material,
    author: rec.author,
    createdSimS: rec.createdSimS,
    seq: rec.seq,
  };
}

export function cloneRecord(rec: ArtifactRecord): ArtifactRecord {
  return rec.kind === 'bottle' ? cloneBottle(rec) : cloneChime(rec);
}

export function cloneOp(op: ArtifactOp): ArtifactOp {
  if (op.kind === 'place-bottle') {
    return {
      kind: 'place-bottle',
      seq: op.seq,
      author: op.author,
      simTimeS: op.simTimeS,
      id: op.id,
      pos: clonePos(op.pos),
      phrase: clonePhrase(op.phrase),
    };
  }
  if (op.kind === 'place-chime') {
    return {
      kind: 'place-chime',
      seq: op.seq,
      author: op.author,
      simTimeS: op.simTimeS,
      id: op.id,
      pos: clonePos(op.pos),
      scale: op.scale,
      material: op.material,
    };
  }
  return {
    kind: 'remove',
    seq: op.seq,
    author: op.author,
    simTimeS: op.simTimeS,
    id: op.id,
  };
}

export function sanitizeAuthor(author: unknown): string {
  if (typeof author !== 'string') return ARTIFACT_AUTHOR_LOCAL;
  const trimmed = author.trim();
  return trimmed.length > 0 && trimmed.length <= 64 ? trimmed : ARTIFACT_AUTHOR_LOCAL;
}

export function normArtifactPos(pos: RingPos, circumferenceM: number): RingPos {
  if (Number.isFinite(circumferenceM) && circumferenceM > 0) {
    return normaliseArtifactPosSafe(pos, circumferenceM);
  }
  return clonePos(pos);
}

export function pushCappedOp(ops: ArtifactOp[], op: ArtifactOp): void {
  ops.push(op);
  while (ops.length > ARTIFACT_MAX_OP_HISTORY) {
    ops.shift();
  }
}

/** Deterministic non-zero uint32 chime tuning seed derived from record identity and placement. */
export function computeChimeSeed(rec: Pick<ChimeRecord, 'id' | 'seq' | 'pos'>): number {
  if (!rec || typeof rec.id !== 'string' || !rec.pos) return 1;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < rec.id.length; i++) {
    h ^= rec.id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= rec.seq >>> 0;
  h = Math.imul(h, 16777619);
  h ^= Math.round(rec.pos.ts0) >>> 0;
  h = Math.imul(h, 16777619);
  h ^= Math.round(rec.pos.u * 10) | 0;
  h = Math.imul(h, 16777619);
  const out = h >>> 0;
  return out === 0 ? 1 : out;
}

/** Deterministic weathering patina in `[0, 1]` computed strictly from `simTimeS - createdSimS`. */
export function computeArtifactPatina(
  artifact: Pick<ArtifactRecord, 'createdSimS'> | null | undefined,
  simTimeS: number,
  windowS = ARTIFACT_WEATHERING_WINDOW_S,
): number {
  if (
    !artifact ||
    !Number.isFinite(simTimeS) ||
    !Number.isFinite(artifact.createdSimS) ||
    !Number.isFinite(windowS) ||
    windowS <= 0
  ) {
    return 0;
  }
  const ageS = simTimeS - artifact.createdSimS;
  if (ageS <= 0) return 0;
  return Math.min(1, ageS / windowS);
}
