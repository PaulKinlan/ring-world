// Deterministic `build(blueprint, at)` and `modify(instance, step)` sidekick queue (#7194, design 77 §3).
import type { RingPos, SidekickRef } from '@arcward/core';
import {
  type Blueprint,
  type BuildJobPhase,
  isBuildStep,
  type SidekickBuildJobMessage,
  type SidekickJobStateMessage,
  type SidekickJobStopMessage,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { checkSite, type SiteOptions, validateBlueprint } from '../blueprints/index.ts';
import { isPosFinite, snapBuildingGridPos } from '../building/log-shared.ts';
import {
  buildingEnabled,
  getBuildingLog,
  placeWorldBuildingPart,
  removeWorldBuildingPart,
  rollbackWorldBuildingByAuthor,
} from '../building/system.ts';
import type { BuildingPartRecord, BuildingPlaceRequest } from '../building/types.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { isValidSidekickIdentifier } from '../sidekick-terraform/undo.ts';
import { planModifyOps } from './modify.ts';
import {
  type BuildEnqueueRequest,
  type BuildEnqueueResult,
  type BuildInstance,
  type BuildJobStatus,
  type BuildStepOutcome,
  type BuildUndoOutcome,
  formatSidekickBuildAuthor,
  isValidSidekickAddress,
  type ModifyEnqueueRequest,
  SIDEKICK_BUILD_FLAG,
  SIDEKICK_BUILD_MAX_PARTS_PER_TICK,
  SIDEKICK_BUILD_MAX_QUEUE,
  SIDEKICK_SHARED_AGENT_BURST_PARTS,
  SIDEKICK_SHARED_AGENT_PARTS_PER_MINUTE,
  type SidekickBuildBehaviour,
  type SidekickBuildDronePose,
  type SidekickBuildSessionConfig,
} from './types.ts';
import {
  advanceDroneTowardSite,
  cloneBlueprint,
  executeBuildJobUndo,
  type JobUndoRecord,
} from './undo.ts';
import { type CommitDelta, committedSphere, jobStateMessage, stepResult } from './updates.ts';

type Refinement = NonNullable<SidekickBuildJobMessage['refineOf']>;

interface QueuedBuildJob {
  readonly refineOf?: Refinement;
  readonly id: string;
  readonly taskId: string;
  readonly ownerId: string;
  readonly sidekick: string;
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

function isRingPos(value: SidekickRef | RingPos): value is RingPos {
  return typeof value === 'object' && value !== null && isPosFinite(value);
}

/** Per-sidekick deterministic queue executing `build` and `modify` jobs one at a time. */
export class SidekickBuildQueue {
  readonly config: SidekickBuildSessionConfig;
  readonly #pending: QueuedBuildJob[] = [];
  readonly #history = new Map<string, BuildJobStatus | QueuedBuildJob>();
  /** Every accepted modify job and its instance, so undoing a build can take them all down. */
  readonly #modifyAuthors = new Map<string, { instanceId: number; author: string }>();
  readonly #instances = new Map<number, BuildInstance>();
  readonly #undoRecords = new Map<string, JobUndoRecord>();
  readonly #stateOutbox: SidekickJobStateMessage[] = [];
  #active: QueuedBuildJob | null = null;
  #nextInstanceId = 1;
  #bucketTokens: number;

  constructor(config: SidekickBuildSessionConfig) {
    this.config = config;
    const burst = config.rateLimit?.burstParts ?? SIDEKICK_SHARED_AGENT_BURST_PARTS;
    this.#bucketTokens =
      Number.isFinite(burst) && burst > 0 ? burst : SIDEKICK_SHARED_AGENT_BURST_PARTS;
  }

  #isSharedWorld(world: World): boolean {
    return (
      this.config.sharedWorld === true ||
      world.flags.has('shared-worlds') ||
      world.flags.has('shared-edits')
    );
  }

  #siteOptions(jobId: string, world: World): SiteOptions {
    // In a shared world every cell needs the trusted permission query; without one, refuse
    // (checkSite only sees the flags, not `config.sharedWorld`).
    const canBuild = this.config.canBuild ?? (this.#isSharedWorld(world) ? () => false : undefined);
    return {
      job: jobId,
      featureSource: this.config.featureSource ?? undefined,
      spawnAnchor: this.config.spawnAnchor ?? undefined,
      canBuild,
    };
  }

  #emitState(
    job: BuildJobStatus | QueuedBuildJob,
    out: SidekickJobStateMessage[],
    delta?: CommitDelta,
  ): void {
    const msg = jobStateMessage(job, delta);
    // A rejected duplicate command must not replace the accepted job's undo identity.
    if ('behaviour' in job || !this.#history.has(job.id)) this.#history.set(job.id, { ...job });
    this.#stateOutbox.push(msg);
    out.push(msg);
    this.config.onState?.(msg);
  }

  #failImmediate(
    req: { id: string; taskId: string; ownerId: string; sidekick: string },
    reason: string,
  ): BuildEnqueueResult {
    if (isValidSidekickIdentifier(req.id)) {
      this.#emitState(
        {
          id: req.id,
          taskId: typeof req.taskId === 'string' ? req.taskId : '',
          ownerId: typeof req.ownerId === 'string' ? req.ownerId : '',
          sidekick: typeof req.sidekick === 'string' ? req.sidekick : '',
          phase: 'failed',
          partsPlaced: 0,
          stepsSkipped: 0,
          reason,
        },
        [],
      );
    }
    return { accepted: false, reason };
  }

  #validateCommonEnqueue(
    world: World,
    req: { id: string; taskId: string; ownerId: string; sidekick: string },
  ): { ok: true; author: string } | { ok: false; reason: string } {
    if (
      !world.ring ||
      !world.flags.has('sidekick') ||
      !world.flags.has(SIDEKICK_BUILD_FLAG) ||
      !buildingEnabled(world)
    ) {
      return { ok: false, reason: 'inactive' };
    }
    if (!isFullRingSpec(world.ring)) return { ok: false, reason: 'out-of-bounds' };
    if (req.ownerId !== this.config.ownerId) return { ok: false, reason: 'forbidden-owner' };
    if (
      req.sidekick !== this.config.sidekick ||
      !isValidSidekickAddress(req.ownerId, req.sidekick)
    ) {
      return { ok: false, reason: 'invalid-sidekick' };
    }
    if (!isValidSidekickIdentifier(req.taskId)) return { ok: false, reason: 'missing-task-id' };
    const author = formatSidekickBuildAuthor(req.ownerId, req.id);
    if (!author) return { ok: false, reason: 'invalid-author' };
    if (this.#active?.id === req.id || this.#pending.some((j) => j.id === req.id)) {
      return { ok: false, reason: 'duplicate-job' };
    }
    if (this.#pending.length >= SIDEKICK_BUILD_MAX_QUEUE) {
      return { ok: false, reason: 'queue-full' };
    }
    return { ok: true, author };
  }

  enqueueBuild(world: World, req: BuildEnqueueRequest): BuildEnqueueResult {
    const common = this.#validateCommonEnqueue(world, req);
    if (!common.ok) return this.#failImmediate(req, common.reason);
    const validated = validateBlueprint(req.blueprint);
    if (!validated.ok) return this.#failImmediate(req, validated.reason);
    const ring = world.ring;
    if (!ring) return this.#failImmediate(req, 'inactive');

    const resolved = isRingPos(req.at)
      ? req.at
      : req.at === '@player'
        ? world.view.pos
        : (this.config.resolve?.(req.at) ?? null);
    if (!resolved || !isPosFinite(resolved)) return this.#failImmediate(req, 'unresolved');

    const job: QueuedBuildJob = {
      id: req.id,
      taskId: req.taskId,
      ownerId: req.ownerId,
      sidekick: req.sidekick,
      author: common.author,
      behaviour: { kind: 'build', blueprint: cloneBlueprint(validated.blueprint), at: req.at },
      anchor: snapBuildingGridPos(resolved, ring.circumferenceM),
      phase: 'waiting',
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
    this.#pending.push(job);
    this.#emitState(job, []);
    return { accepted: true };
  }

  /** Receipt ids are a freshness check, never authority to pick an instance. */
  #resolveRefinement(
    world: World,
    job: SidekickBuildJobMessage['job'],
    binding: Refinement,
  ): number | null {
    if (this.#isSharedWorld(world)) return null;
    const original = this.#history.get(binding.jobId);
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
    const instance = this.#instances.get(original.instanceId);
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
      const modifier = this.#modifyAuthors.get(part.author.slice(part.author.lastIndexOf(':') + 1));
      if (modifier?.instanceId !== instance.instanceId || modifier.author !== part.author)
        return null;
    }
    return expected.size === 0 ? instance.instanceId : null;
  }

  enqueueModify(world: World, req: ModifyEnqueueRequest): BuildEnqueueResult {
    return this.#enqueueModify(world, req);
  }

  #enqueueModify(
    world: World,
    req: ModifyEnqueueRequest,
    refineOf?: Refinement,
  ): BuildEnqueueResult {
    const common = this.#validateCommonEnqueue(world, req);
    if (!common.ok) return this.#failImmediate(req, common.reason);
    if (!isBuildStep(req.step) || req.step.kind !== 'modify') {
      return this.#failImmediate(req, 'invalid-modify');
    }
    const instance = this.#instances.get(req.instanceId);
    if (!instance) return this.#failImmediate(req, 'unknown-instance');
    if (instance.ownerId !== req.ownerId) return this.#failImmediate(req, 'forbidden-owner');

    const job: QueuedBuildJob = {
      id: req.id,
      taskId: req.taskId,
      ownerId: req.ownerId,
      sidekick: req.sidekick,
      author: common.author,
      behaviour: { kind: 'modify', instanceId: req.instanceId, step: req.step },
      ...(refineOf ? { refineOf: { jobId: instance.jobId, partIds: [...instance.partIds] } } : {}),
      anchor: { ...instance.anchor },
      phase: 'waiting',
      partsPlaced: 0,
      stepsSkipped: 0,
      instanceId: instance.instanceId,
      preflightDone: false,
      removeQueue: [],
      removeIndex: 0,
      placeQueue: [],
      placeIndex: 0,
      placedPartIds: [],
      retainedPartIds: [],
    };
    this.#pending.push(job);
    this.#modifyAuthors.set(job.id, { instanceId: instance.instanceId, author: job.author });
    this.#emitState(job, []);
    return { accepted: true };
  }

  handleMessage(world: World, msg: SidekickBuildJobMessage | SidekickJobStopMessage): boolean {
    if (msg?.v !== 1) return false;
    if (msg.type === 'sidekickJobStop') return this.stopJob(msg.ownerId, msg.sidekick, msg.jobId);
    if (msg.type !== 'sidekickBuildJob' || !msg.job || !msg.step) return false;
    if ('refineOf' in msg) {
      const instanceId = msg.refineOf && this.#resolveRefinement(world, msg.job, msg.refineOf);
      if (msg.step.kind !== 'modify' || !instanceId || this.#history.has(msg.job.id)) {
        this.#failImmediate(msg.job, 'invalid-refinement');
        return false;
      }
      return this.#enqueueModify(world, { ...msg.job, instanceId, step: msg.step }, msg.refineOf)
        .accepted;
    }
    if (msg.step.kind === 'place') {
      return this.enqueueBuild(world, {
        ...msg.job,
        blueprint: msg.step.blueprint,
        at: msg.step.at,
      }).accepted;
    }
    if (msg.step.kind === 'modify') {
      const selectedId = this.config.resolveSelected?.() ?? null;
      if (selectedId === null || !Number.isSafeInteger(selectedId)) {
        this.#failImmediate(msg.job, 'unknown-instance');
        return false;
      }
      return this.enqueueModify(world, { ...msg.job, instanceId: selectedId, step: msg.step })
        .accepted;
    }
    return false;
  }

  #runPreflight(world: World, job: QueuedBuildJob, emitted: SidekickJobStateMessage[]): boolean {
    if (job.behaviour.kind === 'build') {
      const checked = checkSite(
        world,
        job.behaviour.blueprint,
        job.anchor,
        job.ownerId,
        this.#siteOptions(job.id, world),
      );
      if (!checked.ok) {
        job.phase = 'failed';
        job.reason = checked.reason;
        this.#emitState(job, emitted);
        this.#active = null;
        return false;
      }
      job.placeQueue = checked.ops;
      job.preflightDone = true;
      job.phase = 'building';
      this.#emitState(job, emitted);
      return true;
    }

    const instance = this.#instances.get(job.behaviour.instanceId);
    if (
      !instance ||
      (job.refineOf && this.#resolveRefinement(world, job, job.refineOf) !== instance.instanceId)
    ) {
      job.phase = 'failed';
      job.reason = 'unknown-instance';
      this.#emitState(job, emitted);
      this.#active = null;
      return false;
    }
    const planned = planModifyOps(world, instance, job.behaviour.step, job.ownerId, job.id, {
      ...this.#siteOptions(job.id, world),
      sharedWorld: this.#isSharedWorld(world),
    });
    if (!planned.ok) {
      job.phase = 'failed';
      job.reason = planned.reason;
      this.#emitState(job, emitted);
      this.#active = null;
      return false;
    }
    const removedSet = new Set(planned.removes);
    job.removeQueue = [...planned.removes];
    job.placeQueue = [...planned.places];
    job.retainedPartIds = instance.partIds.filter((id) => !removedSet.has(id));
    job.nextBlueprint = planned.targetBlueprint;
    job.preflightDone = true;
    job.phase = 'building';
    this.#emitState(job, emitted);
    return true;
  }

  #finalizeCompletedJob(
    job: QueuedBuildJob,
    emitted: SidekickJobStateMessage[],
    delta?: CommitDelta,
  ): void {
    if (job.behaviour.kind === 'build') {
      const instanceId = this.#nextInstanceId++;
      this.#instances.set(instanceId, {
        instanceId,
        ownerId: job.ownerId,
        jobId: job.id,
        anchor: { ...job.anchor },
        partIds: [...job.placedPartIds],
        blueprint: cloneBlueprint(job.behaviour.blueprint),
      });
      this.#undoRecords.set(job.id, { kind: 'build', instanceId });
      job.instanceId = instanceId;
    } else {
      const instance = this.#instances.get(job.behaviour.instanceId);
      if (instance && job.nextBlueprint) {
        this.#undoRecords.set(job.id, {
          kind: 'modify',
          instanceId: instance.instanceId,
          prevBlueprint: cloneBlueprint(instance.blueprint),
          prevPartIds: [...instance.partIds],
        });
        instance.blueprint = cloneBlueprint(job.nextBlueprint);
        instance.partIds = [...job.retainedPartIds, ...job.placedPartIds];
        job.instanceId = instance.instanceId;
      }
    }
    job.phase = 'done';
    this.#emitState(job, emitted, delta);
    this.#active = null;
  }

  step(world: World, dt: number, drone?: SidekickBuildDronePose): BuildStepOutcome {
    const emitted: SidekickJobStateMessage[] = [];
    if (
      !world.ring ||
      !world.flags.has('sidekick') ||
      !world.flags.has(SIDEKICK_BUILD_FLAG) ||
      !buildingEnabled(world) ||
      !Number.isFinite(dt) ||
      dt <= 0
    ) {
      return stepResult(this.#active?.id ?? null, this.#active?.phase ?? 'idle', 0, false, emitted);
    }

    const shared = this.#isSharedWorld(world);
    if (shared) {
      const burst = this.config.rateLimit?.burstParts ?? SIDEKICK_SHARED_AGENT_BURST_PARTS;
      const ppm = this.config.rateLimit?.partsPerMinute ?? SIDEKICK_SHARED_AGENT_PARTS_PER_MINUTE;
      this.#bucketTokens = Math.min(burst, this.#bucketTokens + (dt * ppm) / 60);
    }

    if (!this.#active) {
      const next = this.#pending.shift();
      if (!next) return stepResult(null, 'idle', 0, false, emitted);
      this.#active = next;
      next.phase = 'checking';
      this.#emitState(next, emitted);
    }

    const job = this.#active;
    if (!job.preflightDone) {
      if (drone) {
        const travel = advanceDroneTowardSite(drone, job.anchor, world.ring.circumferenceM, dt);
        if (travel !== 'ready') return stepResult(job.id, job.phase, 0, false, emitted);
      }
      if (!this.#runPreflight(world, job, emitted)) {
        return stepResult(null, job.phase, 0, false, emitted);
      }
    }

    const remaining =
      job.removeQueue.length - job.removeIndex + (job.placeQueue.length - job.placeIndex);
    if (remaining === 0) {
      this.#finalizeCompletedJob(job, emitted);
      return stepResult(null, 'done', 0, false, emitted);
    }

    let tickBudget = SIDEKICK_BUILD_MAX_PARTS_PER_TICK;
    if (shared) {
      const available = Math.floor(this.#bucketTokens);
      if (available <= 0) return stepResult(job.id, job.phase, 0, true, emitted);
      tickBudget = Math.min(tickBudget, available);
    }

    const removedPartIds: number[] = [];
    const parts: CommitDelta['parts'][number][] = [];
    const delta = { ringKey: ringKey(world.ring), parts, removedPartIds };
    let opsThisTick = 0;
    while (opsThisTick < tickBudget) {
      if (job.removeIndex < job.removeQueue.length) {
        const partId = job.removeQueue[job.removeIndex++] as number;
        const ok = removeWorldBuildingPart(world, partId, {
          author: job.author,
          authorKind: 'agent',
          tick: world.tick,
        });
        if (!ok) {
          job.stepsSkipped++;
          job.reason = 'remove-failed';
          job.phase = job.partsPlaced > 0 || opsThisTick > 0 ? 'partial' : 'failed';
          this.#emitState(job, emitted, delta);
          this.#active = null;
          return stepResult(null, job.phase, opsThisTick, false, emitted);
        }
        removedPartIds.push(partId);
        opsThisTick++;
        if (shared) this.#bucketTokens = Math.max(0, this.#bucketTokens - 1);
        continue;
      }

      if (job.placeIndex < job.placeQueue.length) {
        const req = job.placeQueue[job.placeIndex++] as BuildingPlaceRequest;
        const placed = placeWorldBuildingPart(world, req);
        if (!placed.placed || !placed.part) {
          job.stepsSkipped++;
          job.reason = placed.reason;
          job.phase = job.partsPlaced > 0 ? 'partial' : 'failed';
          this.#emitState(job, emitted, delta);
          this.#active = null;
          return stepResult(null, job.phase, opsThisTick, false, emitted);
        }
        parts.push(committedSphere(placed.part));
        job.placedPartIds.push(placed.part.id);
        job.partsPlaced++;
        opsThisTick++;
        if (shared) this.#bucketTokens = Math.max(0, this.#bucketTokens - 1);
        continue;
      }
      break;
    }

    if (job.removeIndex >= job.removeQueue.length && job.placeIndex >= job.placeQueue.length) {
      this.#finalizeCompletedJob(job, emitted, delta);
      return stepResult(null, 'done', opsThisTick, false, emitted);
    }
    this.#emitState(job, emitted, delta);
    return stepResult(job.id, job.phase, opsThisTick, false, emitted);
  }

  stopJob(ownerId: string, sidekick: string, jobId: string): boolean {
    if (ownerId !== this.config.ownerId || sidekick !== this.config.sidekick) return false;
    if (this.#active && this.#active.id === jobId) {
      const job = this.#active;
      this.#active = null;
      if (job.behaviour.kind === 'build' && job.placedPartIds.length > 0) {
        const instanceId = this.#nextInstanceId++;
        this.#instances.set(instanceId, {
          instanceId,
          ownerId: job.ownerId,
          jobId: job.id,
          anchor: { ...job.anchor },
          partIds: [...job.placedPartIds],
          blueprint: cloneBlueprint(job.behaviour.blueprint),
        });
        this.#undoRecords.set(job.id, { kind: 'build', instanceId });
        job.instanceId = instanceId;
      }
      job.phase = 'stopped';
      this.#emitState(job, []);
      return true;
    }
    const idx = this.#pending.findIndex((j) => j.id === jobId);
    if (idx >= 0) {
      const [removed] = this.#pending.splice(idx, 1);
      if (removed) {
        removed.phase = 'stopped';
        this.#emitState(removed, []);
        return true;
      }
    }
    return false;
  }

  undoJob(world: World, ownerId: string, sidekick: string, jobId: string): BuildUndoOutcome {
    let before: number[] = [];
    const result = executeBuildJobUndo(
      world,
      this.config.ownerId,
      this.config.sidekick,
      ownerId,
      sidekick,
      jobId,
      () => {
        before = getBuildingLog(world).parts.map((part) => part.id);
        if (this.#active?.id === jobId || this.#pending.some((j) => j.id === jobId)) {
          this.stopJob(ownerId, sidekick, jobId);
        }
        // Undoing a build also stops and rolls back every modify of it: running, queued,
        // stopped part-way or finished, newest first, so nothing is left floating.
        const rec = this.#undoRecords.get(jobId);
        if (rec?.kind !== 'build') return;
        const modifies = [...this.#modifyAuthors].filter(
          ([id, m]) => id !== jobId && m.instanceId === rec.instanceId,
        );
        for (const [id, { author }] of modifies.reverse()) {
          if (this.#active?.id === id || this.#pending.some((j) => j.id === id)) {
            this.stopJob(ownerId, sidekick, id);
          }
          rollbackWorldBuildingByAuthor(world, author);
          this.#undoRecords.delete(id);
          this.#modifyAuthors.delete(id);
        }
      },
      this.#instances,
      this.#undoRecords,
    );
    // Diff the whole rollback, including cascaded modifies. Restored parts are not
    // new placements by the undone job and cannot authorize capture for it.
    const job = this.#history.get(jobId);
    if (world.ring && before.length && job && 'behaviour' in job) {
      const live = new Set(getBuildingLog(world).parts.map((part) => part.id));
      const removedPartIds = before.filter((id) => !live.has(id));
      if (removedPartIds.length) {
        this.#emitState(job, [], { ringKey: ringKey(world.ring), parts: [], removedPartIds });
      }
    }
    return result;
  }

  drainStates(): SidekickJobStateMessage[] {
    return this.#stateOutbox.splice(0, this.#stateOutbox.length);
  }

  getJobState(jobId: string): BuildJobStatus | undefined {
    const job = this.#history.get(jobId);
    return job && { ...job };
  }

  getInstance(instanceId: number): BuildInstance | undefined {
    return this.#instances.get(instanceId);
  }

  getLiveBuildsMap(world: World): ReadonlyMap<number, readonly BuildingPartRecord[]> {
    const byId = new Map<number, BuildingPartRecord>();
    for (const part of getBuildingLog(world).parts) byId.set(part.id, part);
    const result = new Map<number, readonly BuildingPartRecord[]>();
    for (const [instanceId, inst] of this.#instances) {
      const liveParts: BuildingPartRecord[] = [];
      for (const id of inst.partIds) {
        const part = byId.get(id);
        if (part) liveParts.push(part);
      }
      if (liveParts.length > 0) result.set(instanceId, liveParts);
    }
    return result;
  }
}
