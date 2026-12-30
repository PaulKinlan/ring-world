import type { Blueprint, BuildJobPhase, RingPos, SidekickBuildJobMessage } from '@arcward/core';
import { getBuildingLog } from '../building/system.ts';
import type { BuildingPlaceRequest } from '../building/types.ts';
import type { World } from '../core/types.ts';
import type { BuildInstance, BuildJobStatus, SidekickBuildBehaviour } from './types.ts';

type Identity = SidekickBuildJobMessage['job'];
export type Refinement = NonNullable<SidekickBuildJobMessage['refineOf']>;

export interface QueuedBuildJob extends Readonly<Identity> {
  readonly refineOf?: Refinement;
  readonly author: string;
  readonly behaviour: SidekickBuildBehaviour;
  readonly anchor: RingPos;
  phase: BuildJobPhase;
  partsPlaced: number;
  stepsSkipped: number;
  reason?: string;
  instanceId?: number;
  preflightDone: boolean;
  removeQueue: number[];
  removeIndex: number;
  placeQueue: BuildingPlaceRequest[];
  placeIndex: number;
  placedPartIds: number[];
  retainedPartIds: number[];
  nextBlueprint?: Blueprint;
}

export function waitingJob({ id, taskId, ownerId, sidekick }: Identity, author: string) {
  return {
    id,
    taskId,
    ownerId,
    sidekick,
    author,
    phase: 'waiting' as const,
    partsPlaced: 0,
    stepsSkipped: 0,
    preflightDone: false,
    removeQueue: [],
    removeIndex: 0,
    placeQueue: [],
    placeIndex: 0,
    placedPartIds: [],
    retainedPartIds: [],
  };
}

/** Receipt ids are a freshness check, never authority to pick an instance. */
export function resolveRefinement(
  world: World,
  job: Identity,
  binding: Refinement,
  original: BuildJobStatus | QueuedBuildJob | undefined,
  instances: ReadonlyMap<number, BuildInstance>,
  modifyAuthors: ReadonlyMap<string, { instanceId: number; author: string }>,
): number | null {
  if (
    original?.phase !== 'done' ||
    !('behaviour' in original) ||
    original.behaviour.kind !== 'build' ||
    original.instanceId === undefined ||
    original.ownerId !== job.ownerId ||
    original.sidekick !== job.sidekick ||
    original.taskId !== job.taskId
  )
    return null;
  const instance = instances.get(original.instanceId);
  if (
    !instance ||
    instance.jobId !== original.id ||
    instance.ownerId !== job.ownerId ||
    !Array.isArray(binding.partIds) ||
    binding.partIds.length === 0 ||
    binding.partIds.length !== instance.partIds.length
  )
    return null;
  const expected = new Set(binding.partIds);
  if (
    expected.size !== instance.partIds.length ||
    !instance.partIds.every((id) => expected.has(id))
  )
    return null;
  // A restored building log can reuse a numeric id. Only the original build and
  // its own modify jobs may have authored the current parts.
  for (const part of getBuildingLog(world).parts) {
    if (!expected.delete(part.id)) continue;
    if (part.authorKind !== 'agent' || !part.author) return null;
    if (part.author === original.author) continue;
    const modifier = modifyAuthors.get(part.author.slice(part.author.lastIndexOf(':') + 1));
    if (modifier?.instanceId !== instance.instanceId || modifier.author !== part.author)
      return null;
  }
  return expected.size === 0 ? instance.instanceId : null;
}
