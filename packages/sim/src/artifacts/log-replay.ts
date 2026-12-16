// Deterministic op-log replay without emitting live obs telemetry events (#194).
import { isValidCairnPhrase } from '../cairns/phrases.ts';
import {
  clonePhrase,
  clonePos,
  isFinitePos,
  isValidId,
  isValidSeq,
  normArtifactPos,
  pushCappedOp,
  sanitizeAuthor,
} from './log-shared.ts';
import {
  type ArtifactOp,
  type BottleRecord,
  type ChimeRecord,
  isValidChimeMaterial,
  isValidChimeScale,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
} from './types.ts';

export interface ReplayTargetState {
  readonly bottles: Map<string, BottleRecord>;
  readonly drifting: Map<string, BottleRecord>;
  readonly chimes: Map<string, ChimeRecord>;
  readonly ops: ArtifactOp[];
}

export function replayOpsIntoState(
  rawOps: readonly ArtifactOp[],
  circumferenceM: number,
  target: ReplayTargetState,
  initialNextSeq: number,
): number {
  let nextSeq = initialNextSeq;
  if (!Array.isArray(rawOps)) return nextSeq;

  const ordered: ArtifactOp[] = [];
  for (let i = 0; i < rawOps.length; i++) {
    const op = rawOps[i];
    if (
      !op ||
      typeof op !== 'object' ||
      Array.isArray(op) ||
      !isValidId(op.id) ||
      !isValidSeq(op.seq) ||
      !Number.isFinite(op.simTimeS)
    ) {
      continue;
    }
    ordered.push(op);
  }
  ordered.sort((a, b) => {
    if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  });

  for (let i = 0; i < ordered.length; i++) {
    const op = ordered[i] as ArtifactOp;
    if (op.seq >= nextSeq) {
      nextSeq = op.seq + 1;
    }
    const safeAuthor = sanitizeAuthor(op.author);

    if (op.kind === 'place-bottle') {
      if (!isFinitePos(op.pos) || !isValidCairnPhrase(op.phrase)) continue;
      const normPos = normArtifactPos(op.pos, circumferenceM);
      if (!isFinitePos(normPos)) continue;
      if (!target.bottles.has(op.id) && target.bottles.size >= MAX_BOTTLES_PER_RING) continue;
      target.chimes.delete(op.id);
      const rec: BottleRecord = {
        id: op.id,
        kind: 'bottle',
        originPos: clonePos(normPos),
        pos: normPos,
        phrase: clonePhrase(op.phrase),
        state: 'drifting',
        traveledM: 0,
        author: safeAuthor,
        createdSimS: op.simTimeS,
        lastSimS: op.simTimeS,
        seq: op.seq,
      };
      target.bottles.set(op.id, rec);
      target.drifting.set(op.id, rec);
      pushCappedOp(target.ops, {
        kind: 'place-bottle',
        seq: op.seq,
        author: safeAuthor,
        simTimeS: op.simTimeS,
        id: op.id,
        pos: clonePos(normPos),
        phrase: clonePhrase(op.phrase),
      });
    } else if (op.kind === 'place-chime') {
      if (
        !isFinitePos(op.pos) ||
        !isValidChimeScale(op.scale) ||
        !isValidChimeMaterial(op.material)
      ) {
        continue;
      }
      const normPos = normArtifactPos(op.pos, circumferenceM);
      if (!isFinitePos(normPos)) continue;
      if (!target.chimes.has(op.id) && target.chimes.size >= MAX_CHIMES_PER_RING) continue;
      target.bottles.delete(op.id);
      target.drifting.delete(op.id);
      target.chimes.set(op.id, {
        id: op.id,
        kind: 'chime',
        pos: normPos,
        scale: op.scale,
        material: op.material,
        author: safeAuthor,
        createdSimS: op.simTimeS,
        seq: op.seq,
      });
      pushCappedOp(target.ops, {
        kind: 'place-chime',
        seq: op.seq,
        author: safeAuthor,
        simTimeS: op.simTimeS,
        id: op.id,
        pos: clonePos(normPos),
        scale: op.scale,
        material: op.material,
      });
    } else if (op.kind === 'remove') {
      const existed = target.bottles.delete(op.id) || target.chimes.delete(op.id);
      target.drifting.delete(op.id);
      if (existed) {
        pushCappedOp(target.ops, {
          kind: 'remove',
          seq: op.seq,
          author: safeAuthor,
          simTimeS: op.simTimeS,
          id: op.id,
        });
      }
    }
  }
  return nextSeq;
}
