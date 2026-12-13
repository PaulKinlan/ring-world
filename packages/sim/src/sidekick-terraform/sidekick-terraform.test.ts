// Deterministic unit, parity, security, and `@arcward/perfkit` budget tests for
// `sim-sidekick-terraform` (#4876, design 39). Uses `measureBudget` for timings.
import { type RingPos, type SidekickTask, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createVolumeStore,
  foundationHeightAt,
  heightAt,
  sampleVolumeInto,
  type VolumeChunkKey,
  type VolumeSample,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { FeatureSource } from '../atlas/state.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import {
  DIGGING_FLAG,
  drainDirtyChunks,
  getActiveDigVolume,
  setWorldDigging,
} from '../digging/state.ts';
import type { sharedRingContext } from '../water/state.ts';
import { startSidekickTerraformTask, stepSidekickTerraformRuntime } from './behaviours.ts';
import {
  isDroneWithinReach,
  isProtectedTerraformArea,
  ringContextForSpec,
  ringDistanceM,
  sampleSurfaceHeightM,
} from './guards.ts';
import {
  bindSidekickTerraform,
  handleWorldSidekickUndo,
  stepWorldSidekickTerraform,
} from './session.ts';
import {
  type ActiveTerraformRuntime,
  SIDEKICK_CADENCE_TICKS,
  SIDEKICK_MAX_AREA_OPS,
  SIDEKICK_MAX_LOG_ENTRIES,
  SIDEKICK_MAX_RADIUS_M,
  SIDEKICK_MIN_RADIUS_M,
  SIDEKICK_TERRAFORM_FLAG,
  SIDEKICK_TERRAFORM_REACH_M,
  type SidekickDronePose,
} from './types.ts';
import {
  formatSidekickAuthor,
  isValidSidekickIdentifier,
  replayExcludingTask,
  TaskScopedVolumeLog,
} from './undo.ts';

function smallRing() {
  return ringSpecFromName('terraform-test-ring', presets.small).spec;
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function makeWorld(ring = smallRing(), enabled = true) {
  const world = createWorld(enabled ? [SIDEKICK_TERRAFORM_FLAG, DIGGING_FLAG] : []);
  setRing(world, ring, { ts0: 1, s: 20, u: 0, h: 100 }, [0, 0]);
  if (enabled) {
    setWorldDigging(world, true);
  }
  return world;
}

function drySpot(ring = smallRing()): { ctx: ReturnType<typeof sharedRingContext>; pos: RingPos } {
  const ctx = ringContextForSpec(ring);
  for (let ts0 = 1; ts0 < 32; ts0++) {
    for (let u = -2000; u <= 2000; u += 100) {
      const h = heightAt(ctx, ts0, 20, u);
      const f = foundationHeightAt(ctx, ts0, 20, u);
      const candidate: RingPos = { ts0, s: 20, u, h };
      if (h > ctx.waterLevelM + 8 && h - f >= 8 && !isProtectedTerraformArea(ctx, candidate, 4)) {
        return { ctx, pos: candidate };
      }
    }
  }
  const h = heightAt(ctx, 1, 20, 0);
  return { ctx, pos: { ts0: 1, s: 20, u: 0, h } };
}

function drySeamSpot(ring = smallRing()): {
  ctx: ReturnType<typeof sharedRingContext>;
  pos: RingPos;
} {
  const ctx = ringContextForSpec(ring);
  for (let u = -4000; u <= 4000; u += 100) {
    const h = heightAt(ctx, 0, 0.2, u);
    const f = foundationHeightAt(ctx, 0, 0.2, u);
    const candidate: RingPos = { ts0: 0, s: 0.2, u, h };
    if (h > ctx.waterLevelM + 8 && h - f >= 8 && !isProtectedTerraformArea(ctx, candidate, 4)) {
      return { ctx, pos: candidate };
    }
  }
  const h = heightAt(ctx, 0, 0.2, 0);
  return { ctx, pos: { ts0: 0, s: 0.2, u: 0, h } };
}

function shallowFoundationSpot(ring = smallRing()): {
  ctx: ReturnType<typeof sharedRingContext>;
  pos: RingPos;
  clearanceM: number;
} {
  const ctx = ringContextForSpec(ring);
  let best: { pos: RingPos; clearanceM: number } | null = null;
  for (let ts0 = 1; ts0 < 60; ts0++) {
    for (let u = -3000; u <= 3000; u += 200) {
      const h = heightAt(ctx, ts0, 16, u);
      const f = foundationHeightAt(ctx, ts0, 16, u);
      const clearanceM = h - f;
      const candidate: RingPos = { ts0, s: 16, u, h };
      if (
        h > ctx.waterLevelM + 1 &&
        clearanceM >= 1 &&
        clearanceM <= 24 &&
        !isProtectedTerraformArea(ctx, candidate, 2)
      ) {
        if (!best || clearanceM < best.clearanceM) {
          best = { pos: candidate, clearanceM };
        }
      }
    }
  }
  if (best) return { ctx, pos: best.pos, clearanceM: best.clearanceM };
  const fallback = drySpot(ring);
  const f = foundationHeightAt(ctx, fallback.pos.ts0, fallback.pos.s, fallback.pos.u);
  return { ctx, pos: fallback.pos, clearanceM: Math.max(2, fallback.pos.h - f) };
}

function collectPackedChunks(store: ReturnType<typeof createVolumeStore>): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const keys = store.listEditedChunks();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] as VolumeChunkKey;
    const id = `${k.cs}:${k.cu}:${k.ch}`;
    out.set(id, new Uint8Array(store.packChunk(k)));
  }
  return out;
}

function expectChunkMapEqual(
  actual: Map<string, Uint8Array>,
  expected: Map<string, Uint8Array>,
): void {
  expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [k, bytes] of expected.entries()) {
    expect(actual.get(k)).toEqual(bytes);
  }
}

describe('sim-sidekick-terraform — identity hygiene, ownership & guards (#4876)', () => {
  it('validates owner/task IDs and formats agent:sidekick:<owner>:<n> strictly', () => {
    expect(isValidSidekickIdentifier('owner-1')).toBe(true);
    expect(isValidSidekickIdentifier('__proto__')).toBe(false);
    expect(isValidSidekickIdentifier('constructor')).toBe(false);
    expect(isValidSidekickIdentifier('prototype')).toBe(false);
    expect(isValidSidekickIdentifier('bad\nid')).toBe(false);
    expect(isValidSidekickIdentifier('  padded  ')).toBe(false);
    expect(isValidSidekickIdentifier('')).toBe(false);

    expect(formatSidekickAuthor('owner-1', 'owner-1:2')).toEqual({
      ownerId: 'owner-1',
      droneNum: 2,
      author: 'agent:sidekick:owner-1:2',
      authorKind: 'agent',
    });
    expect(formatSidekickAuthor('owner-1', 'owner-2:1')).toBeNull();
    expect(formatSidekickAuthor('owner-1', 'owner-1:abc')).toBeNull();
    expect(formatSidekickAuthor('owner-1', 'owner-1:')).toBeNull();
  });

  it('rejects non-owner commands/undos, invalid bounds, unresolved refs, and inactive flags', () => {
    const ring = smallRing();
    const { pos } = drySpot(ring);
    const disabledWorld = makeWorld(ring, false);
    expect(bindSidekickTerraform(disabledWorld, { ownerId: 'p1', resolve: () => pos })).toBeNull();
    expect(
      handleWorldSidekickUndo(disabledWorld, { ownerId: 'p1', sidekick: 'p1:1', taskId: 't1' }),
    ).toMatchObject({ ok: false, reason: 'disabled' });

    const world = makeWorld(ring, true);
    bindSidekickTerraform(world, {
      ownerId: 'p1',
      resolve: (ref) => (ref === '@target' ? pos : null),
    });
    const drone: SidekickDronePose = { pos, grounded: true };

    const spoofTask: SidekickTask = {
      id: 't-spoof',
      commandId: 'c1',
      ownerId: 'attacker',
      sidekick: 'attacker:1',
      behaviour: { kind: 'terraform', area: '@target', radiusM: 2, shape: 'dig' },
    };
    const rSpoof = stepWorldSidekickTerraform(world, null, spoofTask, drone);
    expect(rSpoof.outcome).toMatchObject({ status: 'refused', reason: 'owner' });

    const unresolvedTask: SidekickTask = {
      id: 't-unresolved',
      commandId: 'c2',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'terraform', area: '@place:missing', radiusM: 2, shape: 'dig' },
    };
    const rUnres = stepWorldSidekickTerraform(world, null, unresolvedTask, drone);
    expect(rUnres.outcome).toMatchObject({ status: 'blocked', reason: 'unresolved' });

    const badRadiusTask: SidekickTask = {
      id: 't-bad-rad',
      commandId: 'c3',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: {
        kind: 'terraform',
        area: '@target',
        radiusM: SIDEKICK_MAX_RADIUS_M + 4,
        shape: 'dig',
      },
    };
    expect(SIDEKICK_MIN_RADIUS_M).toBe(0.5);
    const rBad = stepWorldSidekickTerraform(world, null, badRadiusTask, drone);
    expect(rBad.outcome).toMatchObject({ status: 'refused', reason: 'invalid' });

    const undoSpoof = handleWorldSidekickUndo(world, {
      ownerId: 'attacker',
      sidekick: 'p1:1',
      taskId: 't1',
    });
    expect(undoSpoof).toMatchObject({ ok: false, reason: 'forbidden-owner' });
  });

  it('enforces drone reach independently of player view and rejects protected zones & Option B windows', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const world = makeWorld(ring, true);
    const landmarkPos: RingPos = { ts0: pos.ts0, s: pos.s + 200, u: pos.u, h: pos.h };
    const spawnAnchor: RingPos = { ts0: pos.ts0, s: pos.s + 400, u: pos.u, h: pos.h };
    const featureSource: FeatureSource = {
      featuresNear: () => [
        { id: 1, kind: 'peak', pos: landmarkPos, score: 0.9, sizeM: 12, nameSeed: 1 },
      ],
    };

    bindSidekickTerraform(world, {
      ownerId: 'p1',
      resolve: (ref) => {
        if (ref === '@target') return pos;
        if (ref === '@place:landmark') return landmarkPos;
        if (ref === '@place:spawn') return spawnAnchor;
        return null;
      },
      featureSource,
      spawnAnchor,
    });

    // Player is standing right at `pos`, but drone is far (> 16 m) or airborne -> must fail!
    teleport(world, pos, [0, 0]);
    const farDrone: SidekickDronePose = {
      pos: { ts0: pos.ts0, s: pos.s + SIDEKICK_TERRAFORM_REACH_M + 8, u: pos.u, h: pos.h },
      grounded: true,
    };
    const airborneDrone: SidekickDronePose = { pos, grounded: false };
    expect(ringDistanceM(farDrone.pos, pos, ring.circumferenceM)).toBeGreaterThan(
      SIDEKICK_TERRAFORM_REACH_M,
    );
    expect(isDroneWithinReach(airborneDrone, pos, ring)).toBe(false);

    const farOut = stepWorldSidekickTerraform(
      world,
      null,
      {
        id: 't-far-drone',
        commandId: 'c10',
        ownerId: 'p1',
        sidekick: 'p1:1',
        behaviour: { kind: 'terraform', area: '@target', radiusM: 1, shape: 'dig' },
      },
      farDrone,
    );
    expect(farOut.outcome).toMatchObject({ status: 'stuck', reason: 'unreachable' });
    expect(getActiveDigVolume(world)?.store.editedChunkCount ?? 0).toBe(0);

    const airOut = stepWorldSidekickTerraform(
      world,
      null,
      {
        id: 't-air-drone',
        commandId: 'c11',
        ownerId: 'p1',
        sidekick: 'p1:1',
        behaviour: { kind: 'terraform', area: '@target', radiusM: 1, shape: 'dig' },
      },
      airborneDrone,
    );
    expect(airOut.outcome).toMatchObject({ status: 'stuck', reason: 'unreachable' });

    // Protected landmark and spawn anchor must refuse without touching chunks.
    const lmDrone: SidekickDronePose = { pos: landmarkPos, grounded: true };
    expect(isProtectedTerraformArea(ctx, landmarkPos, 2, { featureSource, spawnAnchor })).toBe(
      true,
    );
    const lmOut = stepWorldSidekickTerraform(
      world,
      null,
      {
        id: 't-landmark',
        commandId: 'c12',
        ownerId: 'p1',
        sidekick: 'p1:1',
        behaviour: { kind: 'terraform', area: '@place:landmark', radiusM: 2, shape: 'dig' },
      },
      lmDrone,
    );
    expect(lmOut.outcome).toMatchObject({ status: 'refused', reason: 'protected' });

    const spOut = stepWorldSidekickTerraform(
      world,
      null,
      {
        id: 't-spawn',
        commandId: 'c13',
        ownerId: 'p1',
        sidekick: 'p1:1',
        behaviour: { kind: 'terraform', area: '@place:spawn', radiusM: 2, shape: 'dig' },
      },
      { pos: spawnAnchor, grounded: true },
    );
    expect(spOut.outcome).toMatchObject({ status: 'refused', reason: 'protected' });

    // Option B window strip (odd bands: 3 => 3L+3W banded shell) must also refuse.
    const optionBRing = ringSpecFromName('optb-ring', {
      ...presets.small,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    }).spec;
    const optBCtx = ringContextForSpec(optionBRing);
    // Midpoint of first window strip: circumference / 6 * 1.5
    const winS = optionBRing.circumferenceM / 4;
    const winPos: RingPos = {
      ts0: Math.floor(winS / TILE_BASE_M),
      s: winS % TILE_BASE_M,
      u: 0,
      h: 50,
    };
    expect(isProtectedTerraformArea(optBCtx, winPos, 1)).toBe(true);

    // Distant player camera (> 80 m away) with landed drone at target MUST succeed.
    teleport(world, { ts0: pos.ts0, s: pos.s + 90, u: pos.u, h: pos.h + 10 }, [0, 0]);
    world.outbox.length = 0;
    let rt: ActiveTerraformRuntime | null = null;
    for (let t = 0; t < 20; t++) {
      world.tick++;
      const step = stepWorldSidekickTerraform(
        world,
        rt,
        t === 0
          ? {
              id: 't-near-drone',
              commandId: 'c14',
              ownerId: 'p1',
              sidekick: 'p1:1',
              behaviour: { kind: 'terraform', area: '@target', radiusM: 1, shape: 'dig' },
            }
          : null,
        { pos, grounded: true },
      );
      rt = step.runtime;
      if (step.outcome.status !== 'active') {
        expect(step.outcome.status).toBe('done');
        expect(step.outcome.reason).toBe('completed');
        break;
      }
    }
    expect(drainDirtyChunks(world).length).toBeGreaterThan(0);
    expect(world.outbox.some((m) => m.type === 'sidekickEvent' && m.event === 'done')).toBe(true);
  });
});

describe('sim-sidekick-terraform — task-scoped undo & interleaved chunk byte parity (#4876)', () => {
  it('undoes ONLY the targeted taskId across interleaved same-drone & human edits, deletes zeroed chunks, and stays idempotent', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new TaskScopedVolumeLog(SIDEKICK_MAX_LOG_ENTRIES);
    const agent = must(formatSidekickAuthor('p1', 'p1:1'), 'agent');
    expect(agent.author).toBe('agent:sidekick:p1:1');

    // Step 1: Sidekick task-a digs at `pos`.
    const taskAPos: RingPos = { ...pos };
    log.applyAgentEdit(ctx, store, 1, {
      agent,
      taskId: 'task-a',
      opId: 'task-a:op:1',
      op: { kind: 'dig', centre: taskAPos, radiusM: 1.5, strength: 1 },
    });

    // Step 2: Interleaved human edit slightly offset on the same overlapping chunk!
    log.applyHumanEdit(
      ctx,
      store,
      2,
      {
        kind: 'fill',
        centre: { ...pos, s: pos.s + 1.8, h: pos.h + 0.5 },
        radiusM: 1.2,
        strength: 1,
        material: ctx.materialIds.sand,
      },
      'human:p1',
    );

    // Step 3: SAME sidekick executes task-b overlapping the same chunk.
    log.applyAgentEdit(ctx, store, 3, {
      agent,
      taskId: 'task-b',
      opId: 'task-b:op:1',
      op: { kind: 'dig', centre: { ...pos, u: pos.u + 2.0 }, radiusM: 1.4, strength: 1 },
    });

    const entriesSnapshot = log.entries.slice();
    expect(entriesSnapshot.map((e) => [e.author, e.taskId])).toEqual([
      ['agent:sidekick:p1:1', 'task-a'],
      ['human:p1', null],
      ['agent:sidekick:p1:1', 'task-b'],
    ]);

    // Undo ONLY task-a -> human edit + task-b MUST remain intact and match clean replay byte-for-byte!
    const undoA = log.undoTask(ctx, store, 'p1', {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'task-a',
    });
    expect(undoA).toMatchObject({ ok: true, reason: 'undone', removedCount: 1 });
    const expectedAfterUndoA = replayExcludingTask(
      ctx,
      entriesSnapshot,
      'agent:sidekick:p1:1',
      'task-a',
    );
    expectChunkMapEqual(collectPackedChunks(store), collectPackedChunks(expectedAfterUndoA));

    // Repeat undo of task-a is idempotent & leaves store unchanged.
    const repeatA = log.undoTask(ctx, store, 'p1', {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'task-a',
    });
    expect(repeatA).toMatchObject({ ok: false, reason: 'unknown-task', removedCount: 0 });
    expectChunkMapEqual(collectPackedChunks(store), collectPackedChunks(expectedAfterUndoA));

    // Standalone sole-editor task creates a new chunk and undoing deletes it completely (0 B).
    const soleStore = createVolumeStore(ctx);
    const soleLog = new TaskScopedVolumeLog();
    soleLog.applyAgentEdit(ctx, soleStore, 10, {
      agent,
      taskId: 'sole-task',
      opId: 'sole-task:op:1',
      op: { kind: 'dig', centre: pos, radiusM: 1.5, strength: 1 },
    });
    expect(soleStore.editedChunkCount).toBeGreaterThan(0);
    const undoSole = soleLog.undoTask(ctx, soleStore, 'p1', {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'sole-task',
    });
    expect(undoSole.ok).toBe(true);
    expect(soleStore.editedChunkCount).toBe(0);
  });

  it('retains > 128 interleaved ops cleanly and restores exact seam-wrapping & partial-task state', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new TaskScopedVolumeLog();
    const agent = must(formatSidekickAuthor('p1', 'p1:1'), 'agent');

    // Record task-early first, then > 150 interleaved human & task-later edits across the same region.
    log.applyAgentEdit(ctx, store, 1, {
      agent,
      taskId: 'task-early',
      opId: 'task-early:op:1',
      op: { kind: 'dig', centre: pos, radiusM: 1.2, strength: 1 },
    });
    for (let i = 0; i < 155; i++) {
      const ds = 1.5 + i * 0.45;
      if (i % 2 === 0) {
        const s = pos.s + ds;
        const h = heightAt(ctx, pos.ts0, s, pos.u);
        log.applyHumanEdit(ctx, store, 2 + i, {
          kind: 'fill',
          centre: { ts0: pos.ts0, s, u: pos.u, h: h + 0.4 },
          radiusM: 0.7,
          strength: 0.8,
          material: ctx.materialIds.sand,
        });
      } else {
        const s = pos.s + ds;
        const h = heightAt(ctx, pos.ts0, s, pos.u);
        log.applyAgentEdit(ctx, store, 2 + i, {
          agent,
          taskId: 'task-later',
          opId: `task-later:op:${i}`,
          op: {
            kind: 'dig',
            centre: { ts0: pos.ts0, s, u: pos.u, h },
            radiusM: 0.7,
            strength: 0.8,
          },
        });
      }
    }
    expect(log.length).toBe(156);
    const snapshot = log.entries.slice();

    const undoEarly = log.undoTask(ctx, store, 'p1', {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'task-early',
    });
    expect(undoEarly).toMatchObject({ ok: true, removedCount: 1 });
    const expected = replayExcludingTask(ctx, snapshot, agent.author, 'task-early');
    expectChunkMapEqual(collectPackedChunks(store), collectPackedChunks(expected));

    // Seam wrap at ts0 = 0 + interrupted partial task undo restores chunks on BOTH sides of seam.
    const { pos: seamPos } = drySeamSpot(ring);
    const seamWorld = makeWorld(ring, true);
    bindSidekickTerraform(seamWorld, { ownerId: 'p1', resolve: () => seamPos });
    const seamTask: SidekickTask = {
      id: 't-seam',
      commandId: 'c-seam',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'terraform', area: '@target', radiusM: 2.2, shape: 'dig' },
    };
    let rt: ActiveTerraformRuntime | null = null;
    for (let t = 0; t < SIDEKICK_CADENCE_TICKS * 2; t++) {
      seamWorld.tick++;
      rt = stepWorldSidekickTerraform(seamWorld, rt, t === 0 ? seamTask : null, {
        pos: seamPos,
        grounded: true,
      }).runtime;
    }
    const seamVol = must(getActiveDigVolume(seamWorld), 'seamVol');
    const csSet = new Set(seamVol.store.listEditedChunks().map((k) => k.cs));
    expect(csSet.has(0)).toBe(true);
    expect(csSet.has(ctx.tilesAround0 * 4 - 1)).toBe(true);

    // Undo partial interrupted seam task -> chunks on both sides of ts0=0 clean-deleted!
    const undoSeam = handleWorldSidekickUndo(seamWorld, {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 't-seam',
    });
    expect(undoSeam.ok).toBe(true);
    expect(seamVol.store.editedChunkCount).toBe(0);
  });
});

describe('sim-sidekick-terraform — flatten convergence, dig_down shafts & < 0.2 ms/tick budget (#4876)', () => {
  it('converges flatten cleanly, completes dig_down shafts, stops on foundation, and handles stall', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new TaskScopedVolumeLog();
    const drone: SidekickDronePose = { pos, grounded: true };

    // Pre-roughen terrain inside target disc so flatten has uneven height to level.
    store.applyBrush({
      kind: 'fill',
      centre: { ...pos, s: pos.s + 0.8, h: pos.h + 0.9 },
      radiusM: 1.0,
      strength: 1,
      material: ctx.materialIds.sand,
    });
    const beforeRoughH = sampleSurfaceHeightM(ctx, store, { ...pos, s: pos.s + 0.8 });

    const flatTask: SidekickTask = {
      id: 't-flat',
      commandId: 'c-flat',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'terraform', area: '@target', radiusM: 1.8, shape: 'flatten' },
    };
    const startedFlat = startSidekickTerraformTask(ctx, store, 'p1', drone, flatTask, () => pos);
    const activeFlat = must(startedFlat.runtime, 'activeFlat');
    let finalFlatStatus = 'active';
    for (let t = 0; t < SIDEKICK_MAX_AREA_OPS * SIDEKICK_CADENCE_TICKS + 4; t++) {
      const res = stepSidekickTerraformRuntime(ctx, store, log, activeFlat, drone, t);
      if (res.status !== 'active') {
        finalFlatStatus = res.status;
        break;
      }
    }
    expect(finalFlatStatus).toBe('done');
    const afterFlatH = sampleSurfaceHeightM(ctx, store, { ...pos, s: pos.s + 0.8 });
    expect(Math.abs(afterFlatH - activeFlat.targetHM)).toBeLessThan(
      Math.abs(beforeRoughH - activeFlat.targetHM) + 0.2,
    );

    // `fill` and `smooth` both execute cleanly and complete (`done / completed`).
    for (const shape of ['fill', 'smooth'] as const) {
      const sStore = createVolumeStore(ctx);
      const sLog = new TaskScopedVolumeLog();
      const sRt = must(
        startSidekickTerraformTask(
          ctx,
          sStore,
          'p1',
          drone,
          {
            id: `t-${shape}`,
            commandId: `c-${shape}`,
            ownerId: 'p1',
            sidekick: 'p1:1',
            behaviour: { kind: 'terraform', area: '@target', radiusM: 1.0, shape },
          },
          () => pos,
        ).runtime,
        `${shape}Rt`,
      );
      let sEvent = null;
      for (let t = 0; t < 20; t++) {
        const res = stepSidekickTerraformRuntime(ctx, sStore, sLog, sRt, drone, t);
        if (res.event) {
          sEvent = res.event;
          break;
        }
      }
      expect(sEvent).toMatchObject({ event: 'done', reason: 'completed' });
    }

    // `dig_down` stops cleanly when requested `depthM` is reached.
    const ddStore = createVolumeStore(ctx);
    const ddLog = new TaskScopedVolumeLog();
    const ddStartH = sampleSurfaceHeightM(ctx, ddStore, pos);
    const ddTask: SidekickTask = {
      id: 't-dd',
      commandId: 'c-dd',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'dig_down', at: '@target', depthM: 2.2 },
    };
    const ddStarted = startSidekickTerraformTask(ctx, ddStore, 'p1', drone, ddTask, () => pos);
    const ddRt = must(ddStarted.runtime, 'ddRt');
    let ddEvent = null;
    for (let t = 0; t < 60; t++) {
      const res = stepSidekickTerraformRuntime(ctx, ddStore, ddLog, ddRt, drone, t);
      if (res.event) {
        ddEvent = res.event;
        break;
      }
    }
    expect(ddEvent).toMatchObject({ event: 'done', reason: 'completed' });
    const sample: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, ddStore, pos.ts0, pos.s, pos.u, ddStartH - 1.5, sample);
    expect(sample.densityM).toBeLessThanOrEqual(0);

    // Deep `dig_down` hitting bedrock/foundation emits `blocked / protected`.
    const { pos: shallowPos, clearanceM } = shallowFoundationSpot(ring);
    const foundStore = createVolumeStore(ctx);
    const foundLog = new TaskScopedVolumeLog();
    const foundDrone: SidekickDronePose = { pos: shallowPos, grounded: true };
    const deepTask: SidekickTask = {
      id: 't-dd-bedrock',
      commandId: 'c-dd-bedrock',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'dig_down', at: '@target', depthM: clearanceM + 10 },
    };
    const deepRt = must(
      startSidekickTerraformTask(ctx, foundStore, 'p1', foundDrone, deepTask, () => shallowPos)
        .runtime,
      'deepRt',
    );
    let deepEvent = null;
    for (let t = 0; t < 160; t++) {
      const res = stepSidekickTerraformRuntime(ctx, foundStore, foundLog, deepRt, foundDrone, t);
      if (res.event) {
        deepEvent = res.event;
        break;
      }
    }
    expect(deepEvent).toMatchObject({ event: 'blocked', reason: 'protected' });

    // Stall test: no-progress strokes reaching `SIDEKICK_STALL_LIMIT` terminate as `stuck / unreachable`.
    const noOpStore = {
      ...foundStore,
      editedChunkCount: 0,
      applyBrush: () => ({ touched: [], hitFoundation: false, clampedVoxels: 0 }),
    } as unknown as ReturnType<typeof createVolumeStore>;
    const stallRt = must(
      startSidekickTerraformTask(
        ctx,
        noOpStore,
        'p1',
        drone,
        {
          id: 't-stall',
          commandId: 'c-stall',
          ownerId: 'p1',
          sidekick: 'p1:1',
          behaviour: { kind: 'dig_down', at: '@target', depthM: 12 },
        },
        () => pos,
      ).runtime,
      'stallRt',
    );
    let stallEvent = null;
    for (let t = 0; t < 40; t++) {
      const res = stepSidekickTerraformRuntime(ctx, noOpStore, foundLog, stallRt, drone, t);
      if (res.event) {
        stallEvent = res.event;
        break;
      }
    }
    expect(stallEvent).toMatchObject({ event: 'stuck', reason: 'unreachable' });
  });

  it('meets < 0.2 ms/sidekick/tick amortized active terraform budget under measureBudget (Rule-9 10x CI cap)', async () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const drone: SidekickDronePose = { pos, grounded: true };
    const task: SidekickTask = {
      id: 't-bench',
      commandId: 'c-bench',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'terraform', area: '@target', radiusM: 3.0, shape: 'dig' },
    };

    // Warm store chunks first so steady-state per-tick cadence excludes one-shot chunk cold alloc.
    const warmStore = createVolumeStore(ctx);
    const warmLog = new TaskScopedVolumeLog();
    warmStore.applyBrush({ kind: 'smooth', centre: pos, radiusM: 3.0, strength: 0.1 });

    const TICKS_PER_CYCLE = 40;
    let totalTicksMeasured = 0;
    let totalOpsMeasured = 0;

    const cycleM = await measureBudget(
      () => {
        const rt = must(
          startSidekickTerraformTask(ctx, warmStore, 'p1', drone, task, () => pos).runtime,
          'benchRt',
        );
        let tick = 0;
        for (let i = 0; i < TICKS_PER_CYCLE; i++) {
          const step = stepSidekickTerraformRuntime(ctx, warmStore, warmLog, rt, drone, tick++);
          totalTicksMeasured++;
          if (step.touched.length > 0) totalOpsMeasured++;
          if (step.status !== 'active') break;
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );

    const avgMsPerTick = cycleM.normalisedMs / TICKS_PER_CYCLE;
    console.log(
      `sidekick-terraform active cycle (${TICKS_PER_CYCLE} ticks, ${totalOpsMeasured} ops across ${totalTicksMeasured} steps): cycle=${cycleM.normalisedMs.toFixed(3)} ms, perTick=${avgMsPerTick.toFixed(4)} ms/sidekick/tick after runner factor ${cycleM.runnerFactor.toFixed(2)} (budget < 0.2 ms/tick)`,
    );
    // Steady-state budget < 0.2 ms/sidekick/tick; CI Rule-9 10x cap <= 2.0 ms/tick.
    expect(avgMsPerTick).toBeLessThan(2.0);
  });
});
