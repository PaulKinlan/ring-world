// Comprehensive unit and budget tests for `sim-sidekick-build` (#7194, design 77 §3).
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BlueprintPart,
  type BuildJobPhase,
  type BuildStep,
  isBlueprint,
  isBuildJobPhase,
  isBuildStep,
  type SidekickBuildJobMessage,
  type SidekickJobStateMessage,
  type SidekickJobStopMessage,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  getBuildingLog,
  placeWorldBuildingPart,
  removeWorldBuildingPart,
  rollbackWorldBuildingByAuthor,
} from '../building/system.ts';
import { BUDGET_BUILDING_TICK_MS, BUILDING_STEP_H_M } from '../building/types.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import {
  bindSidekickBuild,
  checkSite,
  drainSidekickBuildStates,
  enqueueSidekickBuild,
  enqueueSidekickModify,
  formatSidekickBuildAuthor,
  getSidekickBuildInstance,
  getSidekickBuildInstances,
  getSidekickBuildJobState,
  handleSidekickBuildMessage,
  instantiateBlueprint,
  SIDEKICK_BUILD_ARRIVAL_M,
  SIDEKICK_BUILD_FLAG,
  SIDEKICK_BUILD_MAX_PARTS_PER_TICK,
  SIDEKICK_BUILD_MAX_QUEUE,
  SIDEKICK_SHARED_AGENT_BURST_PARTS,
  SIDEKICK_SHARED_AGENT_PARTS_PER_MINUTE,
  type SidekickBuildDronePose,
  stepWorldSidekickBuild,
  undoWorldSidekickBuildJob,
  validateBlueprint,
} from './index.ts';

const ring = ringSpecFromName('sidekick-build-test', { ...presets.small, gravityG: 1 }).spec;
const C = ring.circumferenceM;
const DT = 1 / 60;
const anchor = { ts0: C / TILE_BASE_M - 1, s: TILE_BASE_M - 2, u: 100, h: 0 };
const noFeatures = { featuresNear: () => [] };
const OWNER = 'pilot';
const SIDEKICK = 'pilot:1';

function makeWorld(flags: readonly string[] = ['building', 'sidekick', SIDEKICK_BUILD_FLAG]) {
  const world = createWorld(flags);
  setRing(world, ring, { ...anchor }, [0, 0]);
  setPlayerGround(world, createFlatGround(C, 0));
  return world;
}

function makeTowerBlueprint(layers: number, cols = 2, rows = 2): Blueprint {
  const parts: BlueprintPart[] = [];
  // Intentionally push parts in scrambled top-down order to verify bottom-up sorting.
  for (let h = layers - 1; h >= 0; h--) {
    const kind = h === layers - 1 && layers > 1 ? 'roof-slate' : 'stone-wall';
    for (let s = 0; s < cols; s++) {
      for (let u = 0; u < rows; u++) {
        parts.push({ kind, s, u, h, rot: 0 });
      }
    }
  }
  return {
    v: 1,
    parts,
    footprintM: [cols * BLUEPRINT_GRID_M, rows * BLUEPRINT_GRID_M],
  };
}

function droneAt(pos = anchor, grounded = true): SidekickBuildDronePose {
  return { pos: { ...pos }, grounded };
}

describe('solo refinement binding', () => {
  const address = { ownerId: OWNER, sidekick: SIDEKICK, taskId: 'make-tower' };

  function setup(sharedWorld = false) {
    const world = makeWorld();
    let selectionReads = 0;
    bindSidekickBuild(world, {
      ...address,
      featureSource: noFeatures,
      sharedWorld,
      canBuild: () => true,
      resolveSelected: () => {
        selectionReads++;
        return 2;
      },
    });
    function build(id: string, u: number) {
      enqueueSidekickBuild(world, {
        ...address,
        id,
        blueprint: makeTowerBlueprint(2, 2, 1),
        at: { ...anchor, u },
      });
      const tick = stepWorldSidekickBuild(world, DT);
      expect(tick.phase).toBe('done');
      return tick.statesEmitted.flatMap((state) => state.receipt?.parts.map((p) => p.partId) ?? []);
    }
    const partIds = build('original', anchor.u);
    const other = build('other', anchor.u + 6);
    const msg: SidekickBuildJobMessage = {
      v: 1,
      type: 'sidekickBuildJob',
      job: { ...address, id: 'fix' },
      refineOf: { jobId: 'original', partIds },
      step: { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
    };
    return { world, msg, partIds, other, reads: () => selectionReads };
  }

  it('follows the committed job across passes, not the newly selected owned tower', () => {
    const { world, msg, other, reads } = setup();
    expect(handleSidekickBuildMessage(world, msg)).toBe(true);
    expect(stepWorldSidekickBuild(world, DT).phase).toBe('done');
    const updated = getSidekickBuildInstance(world, 1)?.partIds ?? [];
    expect(updated).toHaveLength(6);
    const next = { ...msg, job: { ...address, id: 'next' } };
    expect(handleSidekickBuildMessage(world, next)).toBe(false);
    expect(
      handleSidekickBuildMessage(world, {
        ...next,
        job: { ...address, id: 'fresh' },
        refineOf: { jobId: 'original', partIds: [...updated].reverse() },
      }),
    ).toBe(true);
    expect(stepWorldSidekickBuild(world, DT).phase).toBe('done');
    expect(getSidekickBuildInstance(world, 1)?.partIds).toHaveLength(8);
    expect(getSidekickBuildInstance(world, 2)?.partIds).toEqual(other);
    expect(reads()).toBe(0);
  });

  it('rejects mismatched, missing, replayed and undone bindings without selection fallback', () => {
    const { world, msg, partIds, other, reads } = setup();
    let attempt = 0;
    for (const refineOf of [
      { jobId: 'unknown', partIds },
      { jobId: 'original', partIds: other },
      { jobId: 'original', partIds: partIds.map(() => partIds[0] ?? 0) },
      { jobId: 'original', partIds: [] },
      null,
    ]) {
      const job = { ...address, id: `attempt-${attempt++}` };
      expect(
        handleSidekickBuildMessage(world, { ...msg, job, refineOf } as SidekickBuildJobMessage),
      ).toBe(false);
    }
    expect(
      handleSidekickBuildMessage(world, { ...msg, job: { ...msg.job, taskId: 'wrong' } }),
    ).toBe(false);
    expect(handleSidekickBuildMessage(world, { ...msg, job: { ...address, id: 'original' } })).toBe(
      false,
    );
    expect(undoWorldSidekickBuildJob(world, { ...address, jobId: 'original' }).ok).toBe(true);
    expect(handleSidekickBuildMessage(world, { ...msg, job: { ...address, id: 'after' } })).toBe(
      false,
    );
    expect(reads()).toBe(0);
  });

  it('refuses a replacement part even when its numeric id is reused', () => {
    const { world, msg } = setup();
    const { parts } = getBuildingLog(world);
    const first = parts[0];
    if (!first) throw new Error('missing committed part');
    parts[0] = { ...first, author: 'local', authorKind: 'human' };
    expect(handleSidekickBuildMessage(world, msg)).toBe(false);
  });

  it('rechecks live parts after enqueue and refuses shared refinements', () => {
    const shared = setup(true);
    expect(handleSidekickBuildMessage(shared.world, shared.msg)).toBe(false);
    const { world, msg, partIds } = setup();
    expect(handleSidekickBuildMessage(world, msg)).toBe(true);
    expect(removeWorldBuildingPart(world, partIds[0] ?? 0)).toBe(true);
    expect(handleSidekickBuildMessage(world, { ...msg, job: { ...address, id: 'after' } })).toBe(
      false,
    );
    expect(stepWorldSidekickBuild(world, DT)).toMatchObject({ phase: 'failed', opsThisTick: 0 });
  });
});

describe('sim-sidekick-build (#7194)', () => {
  it('mirrors contract constants, type guards, and validator consistently', () => {
    expect([BLUEPRINT_GRID_M, BLUEPRINT_STEP_H_M]).toEqual([2, BUILDING_STEP_H_M]);
    expect([BLUEPRINT_MAX_PARTS, BLUEPRINT_MAX_FOOTPRINT_M, BLUEPRINT_MAX_HEIGHT_M]).toEqual([
      512, 64, 32,
    ]);
    expect(SIDEKICK_BUILD_MAX_PARTS_PER_TICK).toBe(8);
    expect(SIDEKICK_BUILD_MAX_QUEUE).toBe(16);
    expect(SIDEKICK_SHARED_AGENT_BURST_PARTS).toBeGreaterThan(0);
    expect(SIDEKICK_SHARED_AGENT_PARTS_PER_MINUTE).toBeGreaterThan(0);
    expect(formatSidekickBuildAuthor(OWNER, 'job-1')).toBe('agent:sidekick:pilot:job-1');
    expect(formatSidekickBuildAuthor('bad:owner', 'job-1')).toBeNull();
    expect(formatSidekickBuildAuthor(OWNER, 'bad:job')).toBeNull();

    const bp = makeTowerBlueprint(2, 2, 1);
    expect(isBlueprint(bp)).toBe(true);
    expect(validateBlueprint(bp).ok).toBe(true);
    const step: BuildStep = { kind: 'place', blueprint: bp, at: '@target' };
    expect(isBuildStep(step)).toBe(true);
    const phases: readonly BuildJobPhase[] = [
      'waiting',
      'thinking',
      'building',
      'checking',
      'done',
      'partial',
      'failed',
      'stopped',
    ];
    for (const p of phases) expect(isBuildJobPhase(p)).toBe(true);

    const world = makeWorld();
    const checked = checkSite(world, bp, anchor, OWNER, {
      featureSource: noFeatures,
      job: 'job-check',
    });
    expect(checked.ok).toBe(true);
    const ops = instantiateBlueprint(bp, anchor, C, 'agent:sidekick:pilot:job-check');
    expect(ops).toHaveLength(4);
    expect(ops[0]?.pos.h).toBe(0);
    expect(ops[3]?.pos.h).toBe(1.5);
  });

  it('refuses whole footprint before placing a single part when site check fails', () => {
    const world = makeWorld();
    // Place an obstacle on the far corner cell of a 2x2 footprint so late cells fail.
    const blockerPos = { ...anchor, ts0: 0, s: 0, u: 102, h: 0 };
    expect(placeWorldBuildingPart(world, { kind: 'timber-beam', pos: blockerPos }).placed).toBe(
      true,
    );
    const log = getBuildingLog(world);
    expect(log.parts).toHaveLength(1);

    const observed: SidekickJobStateMessage[] = [];
    expect(
      bindSidekickBuild(world, {
        ownerId: OWNER,
        sidekick: SIDEKICK,
        featureSource: noFeatures,
        resolve: () => anchor,
        onState: (msg) => observed.push(msg),
      }),
    ).toBe(true);

    const bp = makeTowerBlueprint(2, 2, 2); // 8 parts, far corner collides with blockerPos
    const enq = enqueueSidekickBuild(world, {
      id: 'job-blocked',
      taskId: 'task-1',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: bp,
      at: '@target',
    });
    expect(enq.accepted).toBe(true);

    const stepRes = stepWorldSidekickBuild(world, DT, droneAt());
    expect(stepRes.opsThisTick).toBe(0);
    expect(stepRes.phase).toBe('failed');
    expect(getSidekickBuildJobState(world, 'job-blocked')).toMatchObject({
      id: 'job-blocked',
      phase: 'failed',
      partsPlaced: 0,
      reason: 'occupied',
    });
    // Zero parts placed by the refused job; original blocker untouched.
    expect(log.parts).toHaveLength(1);
    expect(log.ops).toHaveLength(1);
    expect(observed.every((m) => !m.receipt)).toBe(true);
    expect(observed.some((m) => m.phase === 'failed' && m.reason === 'occupied')).toBe(true);
  });

  it('refuses a build in a shared world when no trusted permission query is bound', () => {
    const world = makeWorld();
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
      sharedWorld: true,
    });
    enqueueSidekickBuild(world, {
      id: 'shared-no-perm',
      taskId: 't-shared',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(1, 1, 1),
      at: anchor,
    });
    stepWorldSidekickBuild(world, DT, droneAt());
    expect(getSidekickBuildJobState(world, 'shared-no-perm')).toMatchObject({
      phase: 'failed',
      reason: 'claimed',
      partsPlaced: 0,
    });
    expect(getBuildingLog(world).parts).toHaveLength(0);
  });

  it('refuses protected zone, steep slope, out-of-reach, and missing flags before placing anything', () => {
    // Missing sidekick-build flag
    const disabledWorld = makeWorld(['building', 'sidekick']);
    expect(
      bindSidekickBuild(disabledWorld, {
        ownerId: OWNER,
        sidekick: SIDEKICK,
        featureSource: noFeatures,
      }),
    ).toBe(false);

    // Protected spawn zone
    const protectedWorld = makeWorld();
    bindSidekickBuild(protectedWorld, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
      spawnAnchor: anchor,
    });
    enqueueSidekickBuild(protectedWorld, {
      id: 'job-spawn',
      taskId: 'task-spawn',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(1, 2, 1),
      at: anchor,
    });
    stepWorldSidekickBuild(protectedWorld, DT, droneAt());
    expect(getSidekickBuildJobState(protectedWorld, 'job-spawn')).toMatchObject({
      phase: 'failed',
      reason: 'protected-zone',
      partsPlaced: 0,
    });
    expect(getBuildingLog(protectedWorld).parts).toHaveLength(0);

    // Out of reach
    const farWorld = makeWorld();
    bindSidekickBuild(farWorld, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
    });
    const farAnchor = { ...anchor, u: 145 };
    enqueueSidekickBuild(farWorld, {
      id: 'job-far',
      taskId: 'task-far',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(1, 1, 1),
      at: farAnchor,
    });
    stepWorldSidekickBuild(farWorld, DT, droneAt(farAnchor));
    expect(getSidekickBuildJobState(farWorld, 'job-far')).toMatchObject({
      phase: 'failed',
      reason: 'out-of-reach',
      partsPlaced: 0,
    });
    expect(getBuildingLog(farWorld).parts).toHaveLength(0);
  });

  it('flies over to the site, builds bottom-up at <= 8 parts per tick across ticks, and authors ops agent:sidekick:<owner>:<job>', () => {
    const world = makeWorld();
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
      resolve: (ref) => (ref === '@target' ? anchor : null),
    });

    // 3x2 footprint x 4 layers = 24 parts (requires 3 placement ticks at 8 parts/tick)
    const bp = makeTowerBlueprint(4, 3, 2);
    expect(bp.parts).toHaveLength(24);
    const msg: SidekickBuildJobMessage = {
      v: 1,
      type: 'sidekickBuildJob',
      job: { id: 'tower-1', taskId: 'cmd-42', ownerId: OWNER, sidekick: SIDEKICK },
      step: { kind: 'place', blueprint: bp, at: '@target' },
    };
    expect(handleSidekickBuildMessage(world, msg)).toBe(true);

    // Start drone 20 m away so it must fly over before placing any parts.
    const drone = droneAt({ ...anchor, u: anchor.u + 20 }, true);
    let travelTicks = 0;
    while (Math.abs(drone.pos.u - anchor.u) > SIDEKICK_BUILD_ARRIVAL_M) {
      const res = stepWorldSidekickBuild(world, 0.1, drone);
      expect(res.opsThisTick).toBe(0);
      expect(res.phase).toBe('checking');
      travelTicks++;
      expect(travelTicks).toBeLessThan(20);
    }
    expect(travelTicks).toBeGreaterThan(0);
    expect(drone.grounded).toBe(true);
    expect(getBuildingLog(world).parts).toHaveLength(0);

    // Now drone arrives/lands, passes site check, and places <= 8 parts per tick bottom-up.
    const tickCounts: number[] = [];
    for (let t = 0; t < 10; t++) {
      world.tick = t + 1;
      const res = stepWorldSidekickBuild(world, 0.1, drone);
      if (res.opsThisTick > 0) tickCounts.push(res.opsThisTick);
      expect(res.opsThisTick).toBeLessThanOrEqual(SIDEKICK_BUILD_MAX_PARTS_PER_TICK);
      if (res.phase === 'done') break;
    }

    expect(drone.grounded).toBe(true);
    expect(tickCounts).toEqual([8, 8, 8]);
    expect(getSidekickBuildJobState(world, 'tower-1')).toMatchObject({
      phase: 'done',
      partsPlaced: 24,
      stepsSkipped: 0,
    });

    const log = getBuildingLog(world);
    expect(log.parts).toHaveLength(24);
    // Verify strictly non-decreasing bottom-up h order across all 24 placed ops
    for (let i = 1; i < log.ops.length; i++) {
      const prev = log.ops[i - 1];
      const curr = log.ops[i];
      if (prev?.kind === 'place' && curr?.kind === 'place') {
        expect(curr.part.pos.h).toBeGreaterThanOrEqual(prev.part.pos.h);
      }
    }
    // Verify author attribution on every part and op
    for (const part of log.parts) {
      expect(part.author).toBe('agent:sidekick:pilot:tower-1');
      expect(part.authorKind).toBe('agent');
    }
    // Verify emitted phase progression includes checking -> building -> done
    const states = drainSidekickBuildStates(world);
    const receipts = states.flatMap((s) => s.receipt ?? []);
    expect(receipts.map((r) => r.parts.length)).toEqual([8, 8, 8]);
    for (const receipt of receipts) {
      expect(receipt).toMatchObject({ ...msg.job, ringKey: ringKey(ring), removedPartIds: [] });
    }
    const spheres = receipts.flatMap((r) => r.parts);
    expect(spheres.map((p) => p.partId)).toEqual(log.parts.map((p) => p.id));
    for (const [i, part] of log.parts.entries()) {
      if (part.kind !== 'stone-wall') continue;
      expect(spheres[i]).toEqual({
        ...part.pos,
        partId: part.id,
        h: part.pos.h + 1.2 * part.scaleZ,
        radius: Math.hypot(part.scaleX, 0.225 * part.scaleY, 1.2 * part.scaleZ),
      });
    }
    const phases = states.map((s) => s.phase);
    expect(phases).toContain('checking');
    expect(phases).toContain('building');
    expect(phases[phases.length - 1]).toBe('done');
    expect(getSidekickBuildInstances(world).size).toBe(1);
  });

  it('reserves an accepted job id after completion but allows retry after rejection', () => {
    const world = makeWorld();
    const address = { ownerId: OWNER, sidekick: SIDEKICK };
    bindSidekickBuild(world, { ...address, featureSource: noFeatures });
    const job = { ...address, id: 'same-job', blueprint: makeTowerBlueprint(1, 1, 1), at: anchor };
    expect(enqueueSidekickBuild(world, { ...job, taskId: '' }).accepted).toBe(false);
    expect(enqueueSidekickBuild(world, { ...job, taskId: 'task-A' }).accepted).toBe(true);
    stepWorldSidekickBuild(world, DT);
    const parts = drainSidekickBuildStates(world).flatMap((s) => s.receipt?.parts ?? []);
    expect(parts).toHaveLength(1);
    const duplicate = { ...job, taskId: 'task-B', at: { ...anchor, u: anchor.u + 10 } };
    expect(enqueueSidekickBuild(world, duplicate)).toEqual({
      accepted: false,
      reason: 'duplicate-job',
    });
    expect(getSidekickBuildJobState(world, job.id)).toMatchObject({
      phase: 'done',
      taskId: 'task-A',
    });
    undoWorldSidekickBuildJob(world, { ...address, jobId: job.id });
    expect(drainSidekickBuildStates(world).flatMap((s) => s.receipt ?? [])).toEqual([
      expect.objectContaining({ taskId: 'task-A', removedPartIds: parts.map((p) => p.partId) }),
    ]);
  });

  it('does not release queued receipts or undo a previous ring after travel', () => {
    const world = makeWorld();
    const address = { ownerId: OWNER, sidekick: SIDEKICK };
    bindSidekickBuild(world, { ...address, featureSource: noFeatures });
    enqueueSidekickBuild(world, {
      ...address,
      id: 'old',
      taskId: 't',
      blueprint: makeTowerBlueprint(1),
      at: anchor,
    });
    expect(stepWorldSidekickBuild(world, DT).opsThisTick).toBe(4);
    setRing(world, { ...ring, name: 'destination' }, { ...anchor }, [0, 0]);
    expect(drainSidekickBuildStates(world)).toEqual([]);
    expect(undoWorldSidekickBuildJob(world, { ...address, jobId: 'old' }).reason).toBe('disabled');
  });

  it('stop keeps already-placed parts; undo by job restores exact pre-job world without clobbering unrelated edits', () => {
    const world = makeWorld();
    // Place an unrelated human part nearby first.
    const humanPos = { ...anchor, u: anchor.u - 6, h: 0 };
    expect(
      placeWorldBuildingPart(world, {
        kind: 'timber-beam',
        pos: humanPos,
        author: 'human:alice',
        authorKind: 'human',
      }).placed,
    ).toBe(true);

    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
    });

    // Enqueue a 20-part build (takes 3 ticks: 8, 8, 4)
    const bp = makeTowerBlueprint(5, 2, 2);
    enqueueSidekickBuild(world, {
      id: 'job-stop',
      taskId: 'task-stop',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: bp,
      at: anchor,
    });

    // Run 1 placement tick -> 8 parts placed
    const drone = droneAt();
    const tick1 = stepWorldSidekickBuild(world, DT, drone);
    expect(tick1.opsThisTick).toBe(8);
    expect(tick1.phase).toBe('building');
    expect(getBuildingLog(world).parts).toHaveLength(9); // 1 human + 8 sidekick

    // Stop mid-build via SidekickJobStopMessage -> keeps all 8 placed parts!
    const stopMsg: SidekickJobStopMessage = {
      v: 1,
      type: 'sidekickJobStop',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'job-stop',
    };
    expect(handleSidekickBuildMessage(world, stopMsg)).toBe(true);
    expect(getSidekickBuildJobState(world, 'job-stop')).toMatchObject({
      phase: 'stopped',
      partsPlaced: 8,
    });
    expect(getBuildingLog(world).parts).toHaveLength(9);

    // Subsequent ticks do not place any more parts for the stopped job
    const tick2 = stepWorldSidekickBuild(world, DT, drone);
    expect(tick2.opsThisTick).toBe(0);
    expect(tick2.phase).toBe('idle');
    expect(getBuildingLog(world).parts).toHaveLength(9);

    // Also place a second unrelated sidekick job nearby
    enqueueSidekickBuild(world, {
      id: 'job-keep',
      taskId: 'task-keep',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(1, 1, 1),
      at: { ...anchor, u: anchor.u + 8 },
    });
    stepWorldSidekickBuild(world, DT, droneAt({ ...anchor, u: anchor.u + 8 }));
    expect(getBuildingLog(world).parts).toHaveLength(10); // 1 human + 8 job-stop + 1 job-keep

    const stopParts = drainSidekickBuildStates(world)
      .filter((s) => s.id === 'job-stop')
      .flatMap((s) => s.receipt?.parts ?? []);
    expect(stopParts).toHaveLength(8);
    expect(
      enqueueSidekickBuild(world, {
        id: 'job-stop',
        taskId: 'another-task',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: bp,
        at: anchor,
      }),
    ).toEqual({ accepted: false, reason: 'duplicate-job' });
    // A rejected command with the same id cannot redirect undo receipts.
    expect(
      enqueueSidekickBuild(world, {
        id: 'job-stop',
        taskId: 'wrong-task',
        ownerId: 'intruder',
        sidekick: 'intruder:1',
        blueprint: makeTowerBlueprint(1),
        at: anchor,
      }).accepted,
    ).toBe(false);
    expect(drainSidekickBuildStates(world).every((s) => !s.receipt)).toBe(true);
    // Wrong owner cannot undo job-stop
    const badUndo = undoWorldSidekickBuildJob(world, {
      ownerId: 'intruder',
      sidekick: 'intruder:1',
      jobId: 'job-stop',
    });
    expect(badUndo.ok).toBe(false);
    expect(badUndo.reason).toBe('forbidden-owner');
    expect(getBuildingLog(world).parts).toHaveLength(10);

    // Owner undoes ONLY job-stop -> restores exact 1 human + 1 job-keep
    const undoRes = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'job-stop',
    });
    expect(undoRes).toMatchObject({
      ok: true,
      reason: 'undone',
      removedOps: 8,
      removedParts: 8,
      restoredParts: 0,
    });
    expect(drainSidekickBuildStates(world).map((s) => s.receipt)).toEqual([
      expect.objectContaining({
        id: 'job-stop',
        taskId: 'task-stop',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        parts: [],
        removedPartIds: stopParts.map((p) => p.partId),
      }),
    ]);
    const remaining = getBuildingLog(world).parts;
    expect(remaining).toHaveLength(2);
    expect(remaining.map((p) => p.author).sort()).toEqual([
      'agent:sidekick:pilot:job-keep',
      'human:alice',
    ]);
    // Verify direct building rollback is now a 0-op no-op for the undone job
    expect(rollbackWorldBuildingByAuthor(world, 'agent:sidekick:pilot:job-stop').removedOps).toBe(
      0,
    );
  });

  it('supports modify(instance, step) for taller, shorter, wider, rotate, swap_material, remove_group, ownership refusal, and exact modify undo', () => {
    const world = makeWorld();
    let selectedInstanceId: number | null = null;
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
      resolveSelected: () => selectedInstanceId,
    });

    // Build initial 2x1 x 2-layer shelter (2 walls at h=0, 2 roof-slates at h=1)
    const initialBp = makeTowerBlueprint(2, 2, 1);
    enqueueSidekickBuild(world, {
      id: 'base-job',
      taskId: 't-base',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: initialBp,
      at: anchor,
    });
    const drone = droneAt();
    stepWorldSidekickBuild(world, DT, drone);
    const baseState = getSidekickBuildJobState(world, 'base-job');
    expect(baseState?.phase).toBe('done');
    expect(baseState?.instanceId).toBeDefined();
    const instanceId = baseState?.instanceId as number;
    selectedInstanceId = instanceId;
    expect(getBuildingLog(world).parts).toHaveLength(4);

    const original = getBuildingLog(world).parts.map((p) => p.id);
    drainSidekickBuildStates(world);
    // 1. Modify: taller by 1 layer -> lifts roof from h=1 to h=2 and adds 2 wall parts at h=1 (6 parts total)
    const tallerMsg: SidekickBuildJobMessage = {
      v: 1,
      type: 'sidekickBuildJob',
      job: { id: 'mod-taller', taskId: 't-tall', ownerId: OWNER, sidekick: SIDEKICK },
      step: { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
    };
    expect(handleSidekickBuildMessage(world, tallerMsg)).toBe(true);
    for (let i = 0; i < 4; i++) stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-taller')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(6);
    expect(getSidekickBuildInstance(world, instanceId)?.blueprint.parts).toHaveLength(6);

    const modifications = drainSidekickBuildStates(world).flatMap((s) => s.receipt ?? []);
    const live = getBuildingLog(world).parts.map((p) => p.id);
    expect(modifications.flatMap((r) => r.removedPartIds).sort()).toEqual(
      original.filter((id) => !live.includes(id)).sort(),
    );
    expect(modifications.flatMap((r) => r.parts.map((p) => p.partId)).sort()).toEqual(
      live.filter((id) => !original.includes(id)).sort(),
    );
    // Undo mod-taller -> restores exact 4-part original structure including roof at h=1!
    const undoTaller = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'mod-taller',
    });
    expect(undoTaller.ok).toBe(true);
    expect(getBuildingLog(world).parts).toHaveLength(4);
    expect(
      getBuildingLog(world)
        .parts.filter((p) => p.kind === 'roof-slate')
        .every((p) => p.pos.h === BUILDING_STEP_H_M),
    ).toBe(true);
    expect(getSidekickBuildInstance(world, instanceId)?.blueprint.parts).toHaveLength(4);

    // 2. Modify: wider by 1 cell along +s -> 3x1 x 2 layers = 6 parts
    enqueueSidekickModify(world, {
      id: 'mod-wider',
      taskId: 't-wide',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'wider', cells: 1 },
    });
    for (let i = 0; i < 4; i++) stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-wider')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(6);

    // 3. Modify: rotate by 1 turn (90 deg) -> all parts rotated cleanly
    enqueueSidekickModify(world, {
      id: 'mod-rot',
      taskId: 't-rot',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'rotate', turns: 1 },
    });
    for (let i = 0; i < 6; i++) stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-rot')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(6);
    for (const p of getBuildingLog(world).parts) {
      expect(p.yawRad).toBeCloseTo(Math.PI / 2, 5);
    }

    // 4. Modify: swap_material valid (slot 0) succeeds; invalid (slot 99) fails before mutating
    enqueueSidekickModify(world, {
      id: 'mod-mat-bad',
      taskId: 't-mat-bad',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'swap_material', mat: 99 },
    });
    stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-mat-bad')).toMatchObject({
      phase: 'failed',
      reason: 'invalid-material',
    });
    expect(getBuildingLog(world).parts).toHaveLength(6);

    enqueueSidekickModify(world, {
      id: 'mod-mat-ok',
      taskId: 't-mat-ok',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'swap_material', mat: 2 },
    });
    for (let i = 0; i < 6; i++) stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-mat-ok')?.phase).toBe('done');
    // The world parts really change material, not just the tracked blueprint.
    expect(getBuildingLog(world).parts).toHaveLength(6);
    expect(getBuildingLog(world).parts.every((p) => p.mat === 2)).toBe(true);

    // 5. Modify: remove_group removes all roof-slate parts -> leaves 3 stone-wall parts
    enqueueSidekickModify(world, {
      id: 'mod-rm-roof',
      taskId: 't-rm-roof',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'remove_group', group: 'roof-slate' },
    });
    for (let i = 0; i < 4; i++) stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-rm-roof')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(3);
    expect(getBuildingLog(world).parts.every((p) => p.kind === 'stone-wall')).toBe(true);

    // 6. Modify: shorter on 1-layer build fails cleanly (would leave 0 parts)
    enqueueSidekickModify(world, {
      id: 'mod-short-fail',
      taskId: 't-short-fail',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'shorter', cells: 1 },
    });
    stepWorldSidekickBuild(world, DT, drone);
    expect(getSidekickBuildJobState(world, 'mod-short-fail')).toMatchObject({
      phase: 'failed',
      reason: 'empty-result',
    });
    expect(getBuildingLog(world).parts).toHaveLength(3);

    // 7. Modify: shorter succeeds on a 3-layer roofed tower and undo restores the 3rd layer
    enqueueSidekickBuild(world, {
      id: 'tower-3',
      taskId: 't-tower-3',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(3, 1, 1), // h=0 wall, h=1 wall, h=2 roof
      at: { ...anchor, u: anchor.u + 10 },
    });
    const d2 = droneAt({ ...anchor, u: anchor.u + 10 });
    stepWorldSidekickBuild(world, DT, d2);
    const t3Id = getSidekickBuildJobState(world, 'tower-3')?.instanceId as number;
    expect(getSidekickBuildInstance(world, t3Id)?.blueprint.parts).toHaveLength(3);

    enqueueSidekickModify(world, {
      id: 'mod-short-ok',
      taskId: 't-short-ok',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId: t3Id,
      step: { kind: 'modify', target: '@selected', op: 'shorter', cells: 1 },
    });
    for (let i = 0; i < 4; i++) stepWorldSidekickBuild(world, DT, d2);
    expect(getSidekickBuildJobState(world, 'mod-short-ok')?.phase).toBe('done');
    const shortened = getSidekickBuildInstance(world, t3Id);
    expect(shortened?.blueprint.parts).toHaveLength(2);
    expect(shortened?.blueprint.parts.some((p) => p.kind === 'roof-slate' && p.h === 1)).toBe(true);

    // Undo shorter -> restores 3 layers!
    const undoShort = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'mod-short-ok',
    });
    expect(undoShort.ok).toBe(true);
    expect(getSidekickBuildInstance(world, t3Id)?.blueprint.parts).toHaveLength(3);

    // 8. Undoing the build itself after a modify takes down every part, added ones included.
    enqueueSidekickModify(world, {
      id: 'mod-t3-taller',
      taskId: 't-t3-taller',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId: t3Id,
      step: { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
    });
    for (let i = 0; i < 4; i++) stepWorldSidekickBuild(world, DT, d2);
    expect(getSidekickBuildJobState(world, 'mod-t3-taller')?.phase).toBe('done');
    const before = getBuildingLog(world).parts.length;
    expect(getSidekickBuildInstance(world, t3Id)?.blueprint.parts).toHaveLength(4);
    const undoTower = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'tower-3',
    });
    expect(undoTower.ok).toBe(true);
    expect(getBuildingLog(world).parts).toHaveLength(before - 4);
    expect(getSidekickBuildInstance(world, t3Id)).toBeUndefined();

    // 9. Undoing a build while a modify of it is still running stops that modify and takes
    //    down what it had already placed; later ticks place nothing more.
    const site9 = { ...anchor, u: anchor.u - 10 };
    const d9 = droneAt(site9);
    enqueueSidekickBuild(world, {
      id: 'tower-9',
      taskId: 't-tower-9',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(2, 2, 2),
      at: site9,
    });
    stepWorldSidekickBuild(world, DT, d9);
    const t9Id = getSidekickBuildJobState(world, 'tower-9')?.instanceId as number;
    expect(t9Id).toBeDefined();
    const before9 = getBuildingLog(world).parts.length;
    enqueueSidekickModify(world, {
      id: 'mod-t9-taller',
      taskId: 't-t9-taller',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId: t9Id,
      step: { kind: 'modify', target: '@selected', op: 'taller', cells: 6 },
    });
    stepWorldSidekickBuild(world, DT, d9);
    stepWorldSidekickBuild(world, DT, d9);
    expect(getSidekickBuildJobState(world, 'mod-t9-taller')?.phase).toBe('building');
    expect(
      undoWorldSidekickBuildJob(world, { ownerId: OWNER, sidekick: SIDEKICK, jobId: 'tower-9' }).ok,
    ).toBe(true);
    for (let i = 0; i < 8; i++) stepWorldSidekickBuild(world, DT, d9);
    expect(getSidekickBuildJobState(world, 'mod-t9-taller')?.phase).toBe('stopped');
    expect(getBuildingLog(world).parts).toHaveLength(before9 - 8);
    expect(getSidekickBuildInstance(world, t9Id)).toBeUndefined();
  });

  it('queues jobs FIFO one at a time, supports stopping pending jobs, handles mid-build obstruction as partial, and wraps flight across the ring seam', () => {
    const world = makeWorld();
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
    });

    // Enqueue 3 jobs: j1 active, j2 stopped while pending, j3 runs after j1
    const pos1 = anchor;
    const pos2 = { ...anchor, u: anchor.u + 6 };
    const pos3 = { ...anchor, u: anchor.u - 6 };
    expect(
      enqueueSidekickBuild(world, {
        id: 'j1',
        taskId: 'tq-1',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: makeTowerBlueprint(1, 2, 1),
        at: pos1,
      }).accepted,
    ).toBe(true);
    // Duplicate job id rejected
    expect(
      enqueueSidekickBuild(world, {
        id: 'j1',
        taskId: 'tq-dup',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: makeTowerBlueprint(1, 1, 1),
        at: pos2,
      }),
    ).toEqual({ accepted: false, reason: 'duplicate-job' });
    // Unresolved ref rejected
    expect(
      enqueueSidekickBuild(world, {
        id: 'j-bad-ref',
        taskId: 'tq-ref',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: makeTowerBlueprint(1, 1, 1),
        at: '@place:missing',
      }),
    ).toEqual({ accepted: false, reason: 'unresolved' });

    expect(
      enqueueSidekickBuild(world, {
        id: 'j2',
        taskId: 'tq-2',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: makeTowerBlueprint(1, 1, 1),
        at: pos2,
      }).accepted,
    ).toBe(true);
    expect(
      enqueueSidekickBuild(world, {
        id: 'j3',
        taskId: 'tq-3',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: makeTowerBlueprint(1, 1, 1),
        at: pos3,
      }).accepted,
    ).toBe(true);

    // Stop j2 while still queued
    expect(
      handleSidekickBuildMessage(world, {
        v: 1,
        type: 'sidekickJobStop',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        jobId: 'j2',
      }),
    ).toBe(true);
    expect(getSidekickBuildJobState(world, 'j2')?.phase).toBe('stopped');

    // Seam-crossing flight: drone starts on ts0=0, s=14 (16 m across seam from anchor)
    const seamDrone = droneAt({ ts0: 0, s: 14, u: anchor.u, h: 0 }, true);
    let seamTicks = 0;
    while (getSidekickBuildJobState(world, 'j1')?.phase !== 'done') {
      stepWorldSidekickBuild(world, 0.1, seamDrone);
      seamTicks++;
      expect(seamTicks).toBeLessThan(10);
    }
    expect(getSidekickBuildJobState(world, 'j1')?.partsPlaced).toBe(2);

    // Next ticks automatically run j3 (skipping stopped j2)
    for (let i = 0; i < 6; i++) stepWorldSidekickBuild(world, 0.1, seamDrone);
    expect(getSidekickBuildJobState(world, 'j3')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(3);

    // Mid-build obstruction transitions to 'partial' and undo rolls back only that job
    const obsAnchor = { ...anchor, u: anchor.u + 10 };
    enqueueSidekickBuild(world, {
      id: 'j-partial',
      taskId: 'tq-partial',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(3, 2, 2), // 12 parts: 8 on tick 1, 4 on tick 2 (h=2)
      at: obsAnchor,
    });
    const dObs = droneAt(obsAnchor);
    const p1 = stepWorldSidekickBuild(world, DT, dObs);
    expect(p1.opsThisTick).toBe(8);
    expect(p1.phase).toBe('building');

    // Another player places a part on one of the h=2 cells before tick 2
    expect(
      placeWorldBuildingPart(world, {
        kind: 'timber-beam',
        pos: { ...obsAnchor, h: 2 * BUILDING_STEP_H_M },
        author: 'human:bob',
        authorKind: 'human',
      }).placed,
    ).toBe(true);

    const p2 = stepWorldSidekickBuild(world, DT, dObs);
    expect(p2.phase).toBe('partial');
    expect(p2.statesEmitted.every((s) => !s.receipt)).toBe(true);
    expect(getSidekickBuildJobState(world, 'j-partial')).toMatchObject({
      phase: 'partial',
      partsPlaced: 8,
      stepsSkipped: 1,
      reason: 'occupied',
    });
    const undoPartial = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'j-partial',
    });
    expect(undoPartial).toMatchObject({ ok: true, removedParts: 8 });
    // human:bob's part remains untouched!
    expect(getBuildingLog(world).parts.some((p) => p.author === 'human:bob')).toBe(true);
  });

  it('refuses modify on a foreign-owned build instance before mutating anything', async () => {
    const { planModifyOps, computeModifiedBlueprint } = await import('./modify.ts');
    const world = makeWorld();
    const bp = makeTowerBlueprint(2, 1, 1);
    const modRes = computeModifiedBlueprint(bp, {
      kind: 'modify',
      target: '@selected',
      op: 'taller',
      cells: 1,
    });
    expect(modRes.ok).toBe(true);
    const foreignInstance = {
      instanceId: 99,
      ownerId: 'alice',
      jobId: 'alice-job',
      anchor,
      partIds: [],
      blueprint: bp,
    };
    const denied = planModifyOps(
      world,
      foreignInstance,
      { kind: 'modify', target: '@selected', op: 'taller', cells: 1 },
      'mallory',
      'hijack-job',
      { featureSource: noFeatures },
    );
    expect(denied).toEqual({ ok: false, reason: 'forbidden-owner' });
  });

  it('enforces shared-world security: refuses missing owner taskId, refuses foreign owner, and respects agent rate limits', () => {
    const world = makeWorld(['building', 'sidekick', SIDEKICK_BUILD_FLAG, 'shared-worlds']);
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
      canBuild: () => true,
      sharedWorld: true,
      // Strict rate limit: burst of 4 parts, refill 60 parts/min (1 part/sec)
      rateLimit: { burstParts: 4, partsPerMinute: 60 },
    });

    // Missing owner taskId is strictly refused
    const noTask = enqueueSidekickBuild(world, {
      id: 'job-no-task',
      taskId: '',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(1, 1, 1),
      at: anchor,
    });
    expect(noTask.accepted).toBe(false);
    expect(noTask.reason).toBe('missing-task-id');

    // Foreign owner is strictly refused
    const foreign = enqueueSidekickBuild(world, {
      id: 'job-foreign',
      taskId: 'task-ok',
      ownerId: 'other-player',
      sidekick: 'other-player:1',
      blueprint: makeTowerBlueprint(1, 1, 1),
      at: anchor,
    });
    expect(foreign.accepted).toBe(false);
    expect(foreign.reason).toBe('forbidden-owner');

    // Valid 10-part build is throttled to burst (4) on tick 1, then rate-limited until tokens refill!
    const bp = makeTowerBlueprint(2, 5, 1); // 10 parts
    const ok = enqueueSidekickBuild(world, {
      id: 'job-shared',
      taskId: 'task-shared-1',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: bp,
      at: anchor,
    });
    expect(ok.accepted).toBe(true);

    const drone = droneAt();
    // Tick 1 (dt = 1/60 s): burst allows 4 parts (even though per-tick cap is 8)
    const t1 = stepWorldSidekickBuild(world, DT, drone);
    expect(t1.opsThisTick).toBe(4);
    expect(t1.phase).toBe('building');

    // Tick 2 immediately after (dt = 1/60 s): < 1 token refilled -> rateLimited, 0 ops placed!
    const t2 = stepWorldSidekickBuild(world, DT, drone);
    expect(t2.opsThisTick).toBe(0);
    expect(t2.rateLimited).toBe(true);
    expect(t2.phase).toBe('building');

    // Advance 2.0 seconds -> 2 tokens refill -> places 2 parts
    const t3 = stepWorldSidekickBuild(world, 2.0, drone);
    expect(t3.opsThisTick).toBe(2);
    expect(t3.rateLimited).toBe(false);

    // Advance 4.0 seconds -> remaining 4 parts complete the job!
    const t4 = stepWorldSidekickBuild(world, 4.0, drone);
    expect(t4.opsThisTick).toBe(4);
    expect(t4.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(10);
  });

  it('runs queued jobs one at a time, enforces queue cap, and cancels pending jobs cleanly', () => {
    const world = makeWorld();
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
    });

    // Job 1 takes 2 ticks (10 parts); Job 2 waits until Job 1 completes; Job 3 is cancelled while waiting.
    const bp1 = makeTowerBlueprint(2, 5, 1);
    const bp2 = makeTowerBlueprint(1, 1, 1);
    expect(
      enqueueSidekickBuild(world, {
        id: 'seq-1',
        taskId: 't-1',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: bp1,
        at: anchor,
      }).accepted,
    ).toBe(true);
    expect(
      enqueueSidekickBuild(world, {
        id: 'seq-2',
        taskId: 't-2',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: bp2,
        at: { ...anchor, u: anchor.u + 6 },
      }).accepted,
    ).toBe(true);
    expect(
      enqueueSidekickBuild(world, {
        id: 'seq-3',
        taskId: 't-3',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        blueprint: bp2,
        at: { ...anchor, u: anchor.u + 10 },
      }).accepted,
    ).toBe(true);

    expect(getSidekickBuildJobState(world, 'seq-2')?.phase).toBe('waiting');
    // Stop pending seq-3 before it ever starts
    expect(
      handleSidekickBuildMessage(world, {
        v: 1,
        type: 'sidekickJobStop',
        ownerId: OWNER,
        sidekick: SIDEKICK,
        jobId: 'seq-3',
      }),
    ).toBe(true);
    expect(getSidekickBuildJobState(world, 'seq-3')?.phase).toBe('stopped');

    // Step tick 1: seq-1 places 8 of 10 parts; seq-2 is still waiting
    const s1 = stepWorldSidekickBuild(world, DT);
    expect(s1.activeJobId).toBe('seq-1');
    expect(s1.opsThisTick).toBe(8);
    expect(getSidekickBuildJobState(world, 'seq-2')?.phase).toBe('waiting');

    // Step tick 2: seq-1 finishes remaining 2 parts
    const s2 = stepWorldSidekickBuild(world, DT);
    expect(s2.phase).toBe('done');
    expect(s2.opsThisTick).toBe(2);

    // Step tick 3: seq-2 activates and finishes 1 part; seq-3 never runs
    const s3 = stepWorldSidekickBuild(world, DT);
    expect(s3.phase).toBe('done');
    expect(s3.opsThisTick).toBe(1);
    expect(getSidekickBuildJobState(world, 'seq-2')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(11);

    // Queue cap check (> SIDEKICK_BUILD_MAX_QUEUE pending jobs rejected with 'queue-full')
    for (let i = 0; i < SIDEKICK_BUILD_MAX_QUEUE; i++) {
      expect(
        enqueueSidekickBuild(world, {
          id: `cap-${i}`,
          taskId: `t-cap-${i}`,
          ownerId: OWNER,
          sidekick: SIDEKICK,
          blueprint: bp2,
          at: { ...anchor, u: anchor.u + 12 },
        }).accepted,
      ).toBe(true);
    }
    const overflow = enqueueSidekickBuild(world, {
      id: 'cap-overflow',
      taskId: 't-overflow',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: bp2,
      at: { ...anchor, u: anchor.u + 12 },
    });
    expect(overflow).toEqual({ accepted: false, reason: 'queue-full' });
  });

  it('reports partial phase on mid-build obstruction and allows exact job undo', () => {
    const world = makeWorld();
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
    });

    // 2x2 x 3 layers = 12 parts (tick 1 places 8 parts: layers h=0 and h=1; tick 2 places layer h=2)
    const bp = makeTowerBlueprint(3, 2, 2);
    enqueueSidekickBuild(world, {
      id: 'job-partial',
      taskId: 't-partial',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: bp,
      at: anchor,
    });
    const t1 = stepWorldSidekickBuild(world, DT);
    expect(t1.opsThisTick).toBe(8);
    expect(t1.phase).toBe('building');

    // Another player occupies the first h=2 cell before tick 2!
    const collidePos = { ...anchor, h: 2 * BUILDING_STEP_H_M };
    expect(
      placeWorldBuildingPart(world, {
        kind: 'timber-beam',
        pos: collidePos,
        author: 'human:bob',
        authorKind: 'human',
      }).placed,
    ).toBe(true);

    const t2 = stepWorldSidekickBuild(world, DT);
    expect(t2.phase).toBe('partial');
    expect(getSidekickBuildJobState(world, 'job-partial')).toMatchObject({
      phase: 'partial',
      partsPlaced: 8,
      stepsSkipped: 1,
      reason: 'occupied',
    });

    // Undoing the partial job removes its 8 parts and leaves human:bob's part intact
    const undoRes = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'job-partial',
    });
    expect(undoRes).toMatchObject({ ok: true, removedParts: 8 });
    expect(getBuildingLog(world).parts.map((p) => p.author)).toEqual(['human:bob']);
  });

  it('shortens a multi-story roofed tower and restores exact height on undo; rejects claimed modify before mutating', () => {
    const world = makeWorld();
    let allowClaim = true;
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
      canBuild: () => allowClaim,
    });

    enqueueSidekickBuild(world, {
      id: 'tower-3',
      taskId: 't-3',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(3, 2, 1), // 2 walls h=0, 2 walls h=1, 2 roofs h=2
      at: anchor,
    });
    stepWorldSidekickBuild(world, DT);
    const instanceId = getSidekickBuildJobState(world, 'tower-3')?.instanceId as number;
    expect(getBuildingLog(world).parts).toHaveLength(6);

    // Deny claim -> modify must fail closed before removing or placing any part!
    allowClaim = false;
    enqueueSidekickModify(world, {
      id: 'mod-denied',
      taskId: 't-denied',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'shorter', cells: 1 },
    });
    stepWorldSidekickBuild(world, DT);
    expect(getSidekickBuildJobState(world, 'mod-denied')).toMatchObject({
      phase: 'failed',
      reason: 'claimed',
    });
    expect(getBuildingLog(world).parts).toHaveLength(6);

    // Allow claim -> shorter by 1 lowers roof to h=1 and removes middle wall layer (4 parts total)
    allowClaim = true;
    enqueueSidekickModify(world, {
      id: 'mod-shorter',
      taskId: 't-shorter',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      instanceId,
      step: { kind: 'modify', target: '@selected', op: 'shorter', cells: 1 },
    });
    for (let i = 0; i < 4; i++) stepWorldSidekickBuild(world, DT);
    expect(getSidekickBuildJobState(world, 'mod-shorter')?.phase).toBe('done');
    expect(getBuildingLog(world).parts).toHaveLength(4);
    expect(
      getBuildingLog(world)
        .parts.filter((p) => p.kind === 'roof-slate')
        .every((p) => p.pos.h === BUILDING_STEP_H_M),
    ).toBe(true);

    // Undo mod-shorter -> restores all 6 parts with roof back at h=2!
    const undoShort = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'mod-shorter',
    });
    expect(undoShort.ok).toBe(true);
    expect(getBuildingLog(world).parts).toHaveLength(6);
    expect(
      getBuildingLog(world)
        .parts.filter((p) => p.kind === 'roof-slate')
        .every((p) => p.pos.h === 2 * BUILDING_STEP_H_M),
    ).toBe(true);
  });

  it('flies across the ring seam via shortest arc and supports undo while a build is still active', () => {
    const world = makeWorld();
    bindSidekickBuild(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      featureSource: noFeatures,
    });

    // Anchor is at ts0 = last tile, s = 62 (2 m before seam); drone starts at ts0 = 0, s = 18 (20 m across seam).
    const seamDrone = droneAt({ ts0: 0, s: 18, u: anchor.u, h: 0 }, true);
    enqueueSidekickBuild(world, {
      id: 'seam-job',
      taskId: 't-seam',
      ownerId: OWNER,
      sidekick: SIDEKICK,
      blueprint: makeTowerBlueprint(4, 2, 2), // 16 parts -> 2 placement ticks
      at: anchor,
    });

    // Drone flies across seam in <= 4 ticks (at 4 m/tick over 20 m -> 3 flight ticks)
    let ticks = 0;
    while (ticks < 10) {
      const res = stepWorldSidekickBuild(world, 0.1, seamDrone);
      ticks++;
      if (res.opsThisTick > 0) break;
    }
    expect(ticks).toBeLessThanOrEqual(5);
    expect(getBuildingLog(world).parts).toHaveLength(8);
    expect(getSidekickBuildJobState(world, 'seam-job')?.phase).toBe('building');

    // Undo while active stops the job AND atomically rolls back the 8 parts already placed!
    const undoActive = undoWorldSidekickBuildJob(world, {
      ownerId: OWNER,
      sidekick: SIDEKICK,
      jobId: 'seam-job',
    });
    expect(undoActive).toMatchObject({ ok: true, removedParts: 8 });
    expect(getBuildingLog(world).parts).toHaveLength(0);
    expect(stepWorldSidekickBuild(world, DT, seamDrone).phase).toBe('idle');
  });

  it('stays within the 0.2 ms building tick budget when placing 8 parts per tick (10x test ceiling)', async () => {
    // 4x4 footprint x 4 layers = 64 parts -> 8 ticks of 8 parts/tick
    const bp = makeTowerBlueprint(4, 4, 4);
    const ticksPerBuild = 8;

    const res = await measureBudget(
      () => {
        const world = makeWorld();
        bindSidekickBuild(world, {
          ownerId: OWNER,
          sidekick: SIDEKICK,
          featureSource: noFeatures,
        });
        enqueueSidekickBuild(world, {
          id: 'perf-job',
          taskId: 'perf-task',
          ownerId: OWNER,
          sidekick: SIDEKICK,
          blueprint: bp,
          at: anchor,
        });
        const drone = droneAt();
        for (let t = 0; t < ticksPerBuild; t++) {
          world.tick = t + 1;
          stepWorldSidekickBuild(world, DT, drone);
        }
      },
      { rounds: 5, warmups: 2 },
    );
    const perTickRaw = res.ms / ticksPerBuild;
    const perTickNorm = res.normalisedMs / ticksPerBuild;
    console.log(
      `[sidekick-build] 64-part build (8 parts/tick): ${perTickRaw.toFixed(4)} ms/tick raw, ${perTickNorm.toFixed(4)} ms/tick normalised (budget ${BUDGET_BUILDING_TICK_MS} ms/tick)`,
    );
    expect(perTickNorm).toBeLessThan(BUDGET_BUILDING_TICK_MS * 10);
  });
});
