import type { SidekickJobStateMessage, SidekickPlacementReceipt } from '@arcward/core';
import { getBuildingPartSpec } from '../building/catalog.ts';
import type { BuildingPartRecord } from '../building/types.ts';
import type { BuildJobStatus } from './types.ts';

export type CommitDelta = Pick<SidekickPlacementReceipt, 'ringKey' | 'parts' | 'removedPartIds'>;

/** Catalogue boxes start at the committed base. Yaw preserves the half-diagonal. */
export function committedSphere(part: BuildingPartRecord): CommitDelta['parts'][number] {
  const spec = getBuildingPartSpec(part.kind);
  const halfHeight = (spec.heightM * part.scaleZ) / 2;
  return {
    ...part.pos,
    h: part.pos.h + halfHeight,
    partId: part.id,
    radius: Math.hypot((spec.sizeS * part.scaleX) / 2, (spec.sizeU * part.scaleY) / 2, halfHeight),
  };
}

/** Project only public progress and the edits committed in this update. */
export function jobStateMessage(job: BuildJobStatus, delta?: CommitDelta): SidekickJobStateMessage {
  const { id, taskId, ownerId, sidekick } = job;
  const identity = { id, taskId, ownerId, sidekick };
  return {
    v: 1,
    type: 'sidekickJobState',
    ...identity,
    ...(delta && (delta.parts.length || delta.removedPartIds.length)
      ? { receipt: { ...identity, ...delta } }
      : {}),
    phase: job.phase,
    partsPlaced: job.partsPlaced,
    stepsSkipped: job.stepsSkipped,
    ...(job.reason !== undefined ? { reason: job.reason } : {}),
  };
}
