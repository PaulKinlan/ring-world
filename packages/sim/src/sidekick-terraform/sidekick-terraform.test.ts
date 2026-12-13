// Deterministic unit, parity, security, and `@arcward/perfkit` budget tests for
// `sim-sidekick-terraform` (#4876, design 39). Uses `measureBudget` for timings.
import { type RingPos, type SidekickState, type SidekickTask, TILE_BASE_M } from '@arcward/core';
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
  DEFAULT_MAX_EDIT_HISTORY,
  DIG_MAX_AUTHOR_LEN,
  DigEditLog,
  replayEdits,
} from '../digging/edit-log.ts';
import {
  DIGGING_FLAG,
  drainDirtyChunks,
  getActiveDigVolume,
  getDiggingState,
  setWorldDigging,
} from '../digging/state.ts';
import { applyDigOp } from '../digging/system.ts';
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
  dronePoseFromSidekickState,
  SIDEKICK_CADENCE_TICKS,
  SIDEKICK_MAX_AREA_OPS,
  SIDEKICK_MAX_RADIUS_M,
  SIDEKICK_MIN_RADIUS_M,
  SIDEKICK_TERRAFORM_FLAG,
  SIDEKICK_TERRAFORM_REACH_M,
  type SidekickDronePose,
} from './types.ts';
import { formatSidekickAuthor, isValidSidekickIdentifier } from './undo.ts';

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
  it('validates owner/task IDs, formats agent:sidekick:<owner>:<n>, and bridges SidekickState pose', () => {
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

    // Reject overlong ownerIds whose `agent:sidekick:<owner>:<n>` would truncate at DIG_MAX_AUTHOR_LEN.
    const maxSafeOwner = 'o'.repeat(DIG_MAX_AUTHOR_LEN - 'agent:sidekick::1'.length);
    expect(formatSidekickAuthor(maxSafeOwner, `${maxSafeOwner}:1`)?.author.length).toBe(
      DIG_MAX_AUTHOR_LEN,
    );
    const overlongOwner = `${maxSafeOwner}x`;
    expect(formatSidekickAuthor(overlongOwner, `${overlongOwner}:1`)).toBeNull();

    const pos: RingPos = { ts0: 1, s: 10, u: 0, h: 42 };
    const walkState: SidekickState = {
      ownerId: 'owner-1',
      sidekick: 'owner-1:1',
      pose: { pos, look: { yaw: 0, pitch: 0 } },
      mode: 'walk',
      queue: [],
      status: 'idle',
    };
    expect(dronePoseFromSidekickState(walkState)).toEqual({ pos, grounded: true });
    expect(dronePoseFromSidekickState({ ...walkState, mode: 'fly' })).toEqual({
      pos,
      grounded: false,
    });
  });

  it('rejects non-owner commands/undos, invalid bounds, unresolved refs, and inactive flags', () => {
    const ring = smallRing();
    const { pos } = drySpot(ring);
    const disabledWorld = makeWorld(ring, false);
    expect(bindSidekickTerraform(disabledWorld, { ownerId: 'p1', resolve: () => pos })).toBe(false);
    expect(
      handleWorldSidekickUndo(disabledWorld, { ownerId: 'p1', sidekick: 'p1:1', taskId: 't1' }),
    ).toMatchObject({ ok: false, reason: 'forbidden-owner' });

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
    expect(stepWorldSidekickTerraform(world, null, spoofTask, drone).outcome).toMatchObject({
      status: 'refused',
      reason: 'owner',
    });

    const unresolvedTask: SidekickTask = {
      id: 't-unresolved',
      commandId: 'c2',
      ownerId: 'p1',
      sidekick: 'p1:1',
      behaviour: { kind: 'terraform', area: '@place:missing', radiusM: 2, shape: 'dig' },
    };
    expect(stepWorldSidekickTerraform(world, null, unresolvedTask, drone).outcome).toMatchObject({
      status: 'blocked',
      reason: 'unresolved',
    });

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
    expect(stepWorldSidekickTerraform(world, null, badRadiusTask, drone).outcome).toMatchObject({
      status: 'refused',
      reason: 'invalid',
    });

    expect(
      handleWorldSidekickUndo(world, { ownerId: 'attacker', sidekick: 'p1:1', taskId: 't1' }),
    ).toMatchObject({ ok: false, reason: 'forbidden-owner' });
  });

  it('enforces drone reachOrigin via applyDigOp independently of player view and blocks protected areas', () => {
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

    // Player view is right at `pos`, but drone is distant (> 16 m) or airborne -> must fail!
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

    expect(
      stepWorldSidekickTerraform(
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
      ).outcome,
    ).toMatchObject({ status: 'stuck', reason: 'unreachable' });
    expect(getActiveDigVolume(world)?.store.editedChunkCount ?? 0).toBe(0);

    expect(
      stepWorldSidekickTerraform(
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
      ).outcome,
    ).toMatchObject({ status: 'stuck', reason: 'unreachable' });

    // Protected landmark and spawn anchor must refuse without touching chunks.
    expect(isProtectedTerraformArea(ctx, landmarkPos, 2, { featureSource, spawnAnchor })).toBe(
      true,
    );
    expect(
      stepWorldSidekickTerraform(
        world,
        null,
        {
          id: 't-landmark',
          commandId: 'c12',
          ownerId: 'p1',
          sidekick: 'p1:1',
          behaviour: { kind: 'terraform', area: '@place:landmark', radiusM: 2, shape: 'dig' },
        },
        { pos: landmarkPos, grounded: true },
      ).outcome,
    ).toMatchObject({ status: 'refused', reason: 'protected' });

    expect(
      stepWorldSidekickTerraform(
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
      ).outcome,
    ).toMatchObject({ status: 'refused', reason: 'protected' });

    // Option B window strip (bands: 6 => 3L+3W shell) must also refuse.
    const optionBRing = ringSpecFromName('optb-ring', {
      ...presets.small,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    }).spec;
    const optBCtx = ringContextForSpec(optionBRing);
    const winS = optionBRing.circumferenceM / 4;
    const winPos: RingPos = {
      ts0: Math.floor(winS / TILE_BASE_M),
      s: winS % TILE_BASE_M,
      u: 0,
      h: 50,
    };
    expect(isProtectedTerraformArea(optBCtx, winPos, 1)).toBe(true);

    // Distant player camera (> 90 m away) with landed drone at target MUST succeed via `applyDigOp`!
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
    const digState = must(getDiggingState(world), 'digState');
    expect(digState.log.entries.every((e) => e.author === 'agent:sidekick:p1:1')).toBe(true);
    expect(
      digState.log.entries.every((e) => e.authorKind === 'agent' && e.taskId === 't-near-drone'),
    ).toBe(true);
  });
});

describe('sim-sidekick-terraform — World task-scoped rollback & >128 interleaved parity (#4876, #5774)', () => {
  it('undoes ONLY task-a across interleaved human + same-drone task-b in applyDigOp & rollbackWorldDigByTask', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const world = makeWorld(ring, true);
    const posB: RingPos = { ...pos, u: pos.u + 2.0 };
    bindSidekickTerraform(world, {
      ownerId: 'p1',
      resolve: (ref) => (ref === '@place:a' ? pos : ref === '@place:b' ? posB : null),
    });

    // Step 1: Drone runs task-a on `pos`.
    let rtA: ActiveTerraformRuntime | null = null;
    for (let t = 0; t < 16; t++) {
      world.tick++;
      const step = stepWorldSidekickTerraform(
        world,
        rtA,
        t === 0
          ? {
              id: 'task-a',
              commandId: 'c-a',
              ownerId: 'p1',
              sidekick: 'p1:1',
              behaviour: { kind: 'terraform', area: '@place:a', radiusM: 1.0, shape: 'dig' },
            }
          : null,
        { pos, grounded: true },
      );
      rtA = step.runtime;
      if (step.outcome.status !== 'active') break;
    }

    // Step 2: Interleaved human `applyDigOp` on the same overlapping chunk!
    teleport(world, { ...pos, s: pos.s + 1.8, h: pos.h + 2 }, [0, 0]);
    world.tick++;
    const humanRes = applyDigOp(
      world,
      {
        kind: 'fill',
        centre: { ...pos, s: pos.s + 1.8, h: pos.h + 0.5 },
        radiusM: 1.2,
        strength: 1,
        material: ctx.materialIds.sand,
      },
      { ignoreCadence: true, author: 'human:p1', authorKind: 'human' },
    );
    expect(humanRes.applied).toBe(true);

    // Step 3: Same drone runs task-b on overlapping `posB`.
    let rtB: ActiveTerraformRuntime | null = null;
    for (let t = 0; t < 16; t++) {
      world.tick++;
      const step = stepWorldSidekickTerraform(
        world,
        rtB,
        t === 0
          ? {
              id: 'task-b',
              commandId: 'c-b',
              ownerId: 'p1',
              sidekick: 'p1:1',
              behaviour: { kind: 'terraform', area: '@place:b', radiusM: 1.0, shape: 'dig' },
            }
          : null,
        { pos: posB, grounded: true },
      );
      rtB = step.runtime;
      if (step.outcome.status !== 'active') break;
    }

    const digState = must(getDiggingState(world), 'digState');
    const entriesSnapshot = digState.log.entries.slice();
    expect(entriesSnapshot.map((e) => [e.author, e.taskId])).toEqual([
      ['agent:sidekick:p1:1', 'task-a'],
      ['human:p1', undefined],
      ['agent:sidekick:p1:1', 'task-b'],
    ]);

    // Undo ONLY task-a -> preserves human edit & task-b and matches clean `replayEdits` byte-for-byte!
    const undoA = handleWorldSidekickUndo(world, {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'task-a',
    });
    expect(undoA).toMatchObject({ ok: true, reason: 'undone', removedCount: 1 });

    const surviving = entriesSnapshot.filter(
      (e) => !(e.author === 'agent:sidekick:p1:1' && e.taskId === 'task-a'),
    );
    const expectedStore = replayEdits(ctx, surviving);
    const liveVol = must(getActiveDigVolume(world), 'liveVol');
    expectChunkMapEqual(collectPackedChunks(liveVol.store), collectPackedChunks(expectedStore));

    // Repeat undo of task-a is idempotent (`unknown-task`) and changes zero chunks.
    const repeatA = handleWorldSidekickUndo(world, {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'task-a',
    });
    expect(repeatA).toMatchObject({ ok: false, reason: 'unknown-task', removedCount: 0 });
    expectChunkMapEqual(collectPackedChunks(liveVol.store), collectPackedChunks(expectedStore));

    // Sole-editor task creates chunks and undoing deletes them back to 0 B.
    const soleWorld = makeWorld(ring, true);
    bindSidekickTerraform(soleWorld, { ownerId: 'p1', resolve: () => pos });
    stepWorldSidekickTerraform(
      soleWorld,
      null,
      {
        id: 'sole-task',
        commandId: 'c-sole',
        ownerId: 'p1',
        sidekick: 'p1:1',
        behaviour: { kind: 'terraform', area: '@target', radiusM: 1.0, shape: 'dig' },
      },
      { pos, grounded: true },
    );
    const soleVol = must(getActiveDigVolume(soleWorld), 'soleVol');
    expect(soleVol.store.editedChunkCount).toBeGreaterThan(0);
    const undoSole = handleWorldSidekickUndo(soleWorld, {
      ownerId: 'p1',
      sidekick: 'p1:1',
      taskId: 'sole-task',
    });
    expect(undoSole.ok).toBe(true);
    expect(soleVol.store.editedChunkCount).toBe(0);
  });

  it('retains > 128 interleaved ops via DigEditLog (512) and restores seam-wrap & partial tasks', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new DigEditLog();
    expect(DEFAULT_MAX_EDIT_HISTORY).toBeGreaterThanOrEqual(512);
    const agent = must(formatSidekickAuthor('p1', 'p1:1'), 'agent');

    log.applyEdit(ctx, store, { kind: 'dig', centre: pos, radiusM: 1.2, strength: 1 }, 1, {
      author: agent.author,
      authorKind: 'agent',
      taskId: 'task-early',
      opId: 'task-early:op:1',
    });
    for (let i = 0; i < 160; i++) {
      const s = pos.s + 1.5 + i * 0.45;
      const h = heightAt(ctx, pos.ts0, s, pos.u);
      if (i % 2 === 0) {
        log.applyEdit(
          ctx,
          store,
          {
            kind: 'fill',
            centre: { ts0: pos.ts0, s, u: pos.u, h: h + 0.4 },
            radiusM: 0.7,
            strength: 0.8,
            material: ctx.materialIds.sand,
          },
          2 + i,
          { author: 'human:p1', authorKind: 'human' },
        );
      } else {
        log.applyEdit(
          ctx,
          store,
          { kind: 'dig', centre: { ts0: pos.ts0, s, u: pos.u, h }, radiusM: 0.7, strength: 0.8 },
          2 + i,
          {
            author: agent.author,
            authorKind: 'agent',
            taskId: 'task-later',
            opId: `task-later:op:${i}`,
          },
        );
      }
    }
    expect(log.length).toBe(161);
    const snapshot = log.entries.slice();

    const rb = log.rollbackByTask(ctx, store, agent.author, 'task-early');
    expect(rb.removedCount).toBe(1);
    const expected = replayEdits(
      ctx,
      snapshot.filter((e) => !(e.author === agent.author && e.taskId === 'task-early')),
    );
    expectChunkMapEqual(collectPackedChunks(store), collectPackedChunks(expected));

    // Seam wrap at ts0 = 0 + interrupted partial task undo cleans chunks on BOTH sides of seam.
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
  it('converges flatten cleanly, completes fill/smooth/dig_down, stops on foundation, and handles stall', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new DigEditLog();
    const drone: SidekickDronePose = { pos, grounded: true };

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
    const activeFlat = must(
      startSidekickTerraformTask(ctx, store, 'p1', drone, flatTask, () => pos).runtime,
      'activeFlat',
    );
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

    for (const shape of ['fill', 'smooth'] as const) {
      const sStore = createVolumeStore(ctx);
      const sLog = new DigEditLog();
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
    const ddLog = new DigEditLog();
    const ddStartH = sampleSurfaceHeightM(ctx, ddStore, pos);
    const ddRt = must(
      startSidekickTerraformTask(
        ctx,
        ddStore,
        'p1',
        drone,
        {
          id: 't-dd',
          commandId: 'c-dd',
          ownerId: 'p1',
          sidekick: 'p1:1',
          behaviour: { kind: 'dig_down', at: '@target', depthM: 2.2 },
        },
        () => pos,
      ).runtime,
      'ddRt',
    );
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
    const foundLog = new DigEditLog();
    const foundDrone: SidekickDronePose = { pos: shallowPos, grounded: true };
    const deepRt = must(
      startSidekickTerraformTask(
        ctx,
        foundStore,
        'p1',
        foundDrone,
        {
          id: 't-dd-bedrock',
          commandId: 'c-dd-bedrock',
          ownerId: 'p1',
          sidekick: 'p1:1',
          behaviour: { kind: 'dig_down', at: '@target', depthM: clearanceM + 10 },
        },
        () => shallowPos,
      ).runtime,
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

    const warmStore = createVolumeStore(ctx);
    const warmLog = new DigEditLog();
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
    expect(avgMsPerTick).toBeLessThan(2.0);
  });
});
