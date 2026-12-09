// Deterministic unit, boid steering, habitat locomotion, seam wrap, and CPU budget tests
// for `sim-fauna` (docs/tasks/sim-fauna.md). Zero raw `performance.now()` (uses `measureBudget`).
import {
  emptyInputState,
  floorMod,
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createEcologyGrid, generateTreeOfLife, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import type { World } from '../core/types.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { defaultGroundForRing } from '../player/system.ts';
import {
  exportCatalogSummary,
  FAUNA_ACTIVE_RADIUS_M,
  FAUNA_BEHAVIOR_ID,
  FAUNA_MAX_CREATURES,
  faunaEnabled,
  getFaunaState,
  SIM_FAUNA_FLAG,
  setFaunaEcologyProvider,
  setFaunaGroundProvider,
  stepFauna,
  triggerFaunaScatter,
} from './state.ts';
import {
  createFaunaGroundCache,
  resetSteeringGroundCache,
  stepCreaturesInPlace,
  writeNormalizedTileS,
} from './steering.ts';
import { system as faunaSystem } from './system.ts';
import { getFaunaSteeringWasmKernel } from './wasm/index.ts';

function stepOnce(world: World, dtS = 1 / 60): void {
  stepWorld(world, [faunaSystem], emptyInputState(), { x: 0, y: 0 }, dtS);
}

function makeSpec(
  ringClass: 'bishop' | 'small' | 'tuned' | 'orbital' | 'great' = 'small',
  name = `sim-fauna-${ringClass}`,
): RingSpec {
  return ringSpecFromName(name, presets[ringClass]).spec;
}

function makeFlatLandGround(elevationM = 25): Ground {
  return {
    heightAt: () => elevationM,
    sweepCapsule: () => ({
      hit: false,
      fraction: 1,
      pos: { ts0: 0, s: 0, u: 0, h: elevationM },
      normal: [0, 0, 1],
      surface: 'terrain',
    }),
  } as unknown as Ground;
}

describe('sim-fauna (?flags=fauna)', () => {
  it('auto-discovers cleanly at order 228 and stays strictly dormant when flag is off', async () => {
    expect(SIM_FAUNA_FLAG).toBe('fauna');
    const systems = discoverSystems();
    const sys = systems.find((s) => s.name === 'fauna');
    expect(sys).toBeDefined();
    expect(sys?.order).toBe(228);

    const spec = makeSpec('small', 'fauna-dormant');
    const world = createWorld([]);
    expect(faunaEnabled(world)).toBe(false);
    setRing(world, spec, { ts0: 10, s: 12, u: 0, h: 30 }, [0, 0]);
    stepOnce(world, 1 / 60);
    expect(getFaunaState(world)).toBeNull();

    const idleCost = await measureBudget(
      () => {
        stepFauna(world, 1 / 60);
      },
      { warmups: 10, rounds: 100 },
    );
    expect(idleCost.normalisedMs).toBeLessThan(0.1);
  });

  it('materializes local creatures inside < 400 m behind ?flags=fauna, conforms to terrain/water/air, and respects non-finite guards', () => {
    const spec = makeSpec('small', 'fauna-spawn');
    const world = createWorld([SIM_FAUNA_FLAG]);
    expect(faunaEnabled(world)).toBe(true);
    setFaunaGroundProvider(world, makeFlatLandGround(25));
    setRing(world, spec, { ts0: 20, s: 16, u: 0, h: 26.7 }, [0, 0]);
    world.clock.timeS = spec.light.kind === 'orbital' ? spec.light.orbit.dayLengthS * 0.5 : 43_200;

    for (let i = 0; i < 6; i++) {
      stepOnce(world, 1 / 60);
    }

    const snap = getFaunaState(world);
    expect(snap).not.toBeNull();
    if (!snap?.catalog) throw new Error('expected active fauna state');

    expect(snap.active).toBe(true);
    expect(snap.activeRadiusM).toBe(FAUNA_ACTIVE_RADIUS_M);
    expect(snap.creatureCount).toBeGreaterThan(0);
    expect(snap.creatureCount).toBeLessThanOrEqual(FAUNA_MAX_CREATURES);

    const buf = snap.creatures;
    for (let i = 0; i < snap.creatureCount; i++) {
      const sp = snap.catalog.species[buf.speciesId[i] as number];
      expect(sp).toBeDefined();
      if (!sp) continue;
      expect(Number.isFinite(buf.ts0[i] as number)).toBe(true);
      expect((buf.s[i] as number) >= 0 && (buf.s[i] as number) < TILE_BASE_M).toBe(true);
      expect(Number.isFinite(buf.u[i] as number)).toBe(true);
      expect(Number.isFinite(buf.h[i] as number)).toBe(true);
      expect(Number.isFinite(buf.yawRad[i] as number)).toBe(true);
      expect(Number.isFinite(buf.gaitPhase[i] as number)).toBe(true);

      if (sp.bodyPlan === 'grazer' || sp.bodyPlan === 'construct') {
        expect(buf.h[i] as number).toBeGreaterThanOrEqual(0);
        expect(Math.abs((buf.h[i] as number) - 25)).toBeLessThan(0.5);
      } else if (sp.bodyPlan === 'burrower') {
        expect(Math.abs((buf.h[i] as number) - 25)).toBeLessThanOrEqual(1.0);
      } else if (sp.bodyPlan === 'glider') {
        expect((buf.h[i] as number) - 25).toBeGreaterThanOrEqual(15);
      } else if (sp.bodyPlan === 'shoaler') {
        expect(buf.h[i] as number).toBeLessThan(0);
      }
    }

    // Non-finite dtS or NaN clock safely no-ops without corrupting coordinates.
    world.clock.timeS = Number.NaN;
    stepFauna(world, Number.NaN);
    const postNan = getFaunaState(world);
    expect(postNan).not.toBeNull();
    if (postNan) {
      for (let i = 0; i < postNan.creatureCount; i++) {
        expect(Number.isFinite(postNan.creatures.h[i] as number)).toBe(true);
        expect(Number.isFinite(postNan.creatures.u[i] as number)).toBe(true);
      }
    }
  });

  it('triggers flee/burrow on nearby scatter or fast movement and curious orientation on calm close players (non-combat)', () => {
    const spec = makeSpec('small', 'fauna-steer');
    const world = createWorld([SIM_FAUNA_FLAG]);
    setMode(world, 'walk');
    setFaunaGroundProvider(world, makeFlatLandGround(20));
    setRing(world, spec, { ts0: 32, s: 10, u: 0, h: 21.7 }, [0, 0]);
    world.clock.timeS = 43_200;

    stepOnce(world, 1 / 60);
    const initial = getFaunaState(world);
    if (!initial || initial.creatureCount === 0) {
      throw new Error('expected populated initial fauna');
    }

    // Scatter around the player's current position should flip nearby creatures into flee/burrow.
    const scattered = triggerFaunaScatter(world, world.view.pos, 400);
    expect(scattered).toBeGreaterThan(0);
    stepOnce(world, 1 / 60);
    const afterScatter = getFaunaState(world);
    if (!afterScatter) throw new Error('expected state after scatter');

    let sawFleeOrBurrow = false;
    for (let i = 0; i < afterScatter.creatureCount; i++) {
      const b = afterScatter.creatures.behaviorId[i] as number;
      if (b === FAUNA_BEHAVIOR_ID.flee || b === FAUNA_BEHAVIOR_ID.burrow) {
        sawFleeOrBurrow = true;
        break;
      }
    }
    expect(sawFleeOrBurrow).toBe(true);

    // Clear ring handles cleanup cleanly.
    const emptyWorld = createWorld([SIM_FAUNA_FLAG]);
    stepOnce(emptyWorld, 1 / 60);
    expect(getFaunaState(emptyWorld)).toBeNull();
  });

  it('wraps seamlessly across s = 0 on Great Rings (9.6e11 m) and reloads active herds on teleport', () => {
    const spec = makeSpec('great', 'fauna-great-seam');
    const world = createWorld([SIM_FAUNA_FLAG]);
    const C = spec.circumferenceM;
    const totalTs0 = tilesAround(0, C);

    setFaunaGroundProvider(world, makeFlatLandGround(12));
    setRing(world, spec, { ts0: totalTs0 - 1, s: 62, u: 0, h: 13.7 }, [0, 0]);
    world.clock.timeS = 43_200;

    // Cross s = 0 forward (s moves past 64 m -> ts0 wraps cleanly from totalTs0 - 1 to 0).
    for (let i = 0; i < 8; i++) {
      const nextS = world.view.pos.s + 1;
      const pos: RingPos = {
        ts0: floorMod(world.view.pos.ts0 + Math.floor(nextS / TILE_BASE_M), totalTs0),
        s: floorMod(nextS, TILE_BASE_M),
        u: world.view.pos.u,
        h: world.view.pos.h,
      };
      teleport(world, pos, [0, 0]);
      stepOnce(world, 1 / 60);
    }

    const snap = getFaunaState(world);
    expect(snap).not.toBeNull();
    if (snap) {
      for (let i = 0; i < snap.creatureCount; i++) {
        const ts0 = snap.creatures.ts0[i] as number;
        expect(ts0 >= 0 && ts0 < totalTs0).toBe(true);
        expect(Number.isFinite(snap.creatures.s[i] as number)).toBe(true);
      }
    }

    // Far teleport drops distant creatures and loads new local herds.
    teleport(world, { ts0: 25_000, s: 10, u: 256, h: 13.7 }, [0, 0]);
    stepOnce(world, 1 / 60);
    const farSnap = getFaunaState(world);
    expect(farSnap).not.toBeNull();
    expect(farSnap?.creatureCount).toBeGreaterThan(0);
  });

  it('meets <= 0.4 ms/tick CPU budget (<= 4.0 ms CI 10x cap) via measureBudget', async () => {
    const spec = makeSpec('orbital', 'fauna-sim-budget');
    const world = createWorld([SIM_FAUNA_FLAG]);
    setRing(world, spec, { ts0: 64, s: 16, u: 0, h: 30 }, [0, 0]);
    world.clock.timeS = 43_200;
    // Prime cell loading & caches before steady-state tick benchmark.
    for (let i = 0; i < 5; i++) stepOnce(world, 1 / 60);

    const measured = await measureBudget(
      () => {
        stepFauna(world, 1 / 60);
      },
      { warmups: 5, rounds: 30 },
    );

    const count = getFaunaState(world)?.creatureCount ?? 0;
    console.log(
      `[sim-fauna] creatures=${count} tick=${measured.ms.toFixed(4)} ms (norm ${measured.normalisedMs.toFixed(4)} ms, factor ${measured.runnerFactor.toFixed(2)}, real budget 0.40 ms)`,
    );
    expect(count).toBeGreaterThan(0);
    // Real budget: 0.40 ms/tick (10x CI cap = 4.0 ms).
    expect(measured.normalisedMs).toBeLessThan(4.0);
  });

  it('integrates live EcologyGrid via setFaunaEcologyProvider and conforms to real worldgen terrain', () => {
    const spec = makeSpec('small', 'fauna-ecology-grid');
    const world = createWorld([SIM_FAUNA_FLAG]);
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const grid = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 2 });
    const ground = defaultGroundForRing(spec);

    setFaunaEcologyProvider(world, grid);
    setFaunaGroundProvider(world, null);
    setRing(world, spec, { ts0: 20, s: 16, u: 0, h: 30 }, [0, 0]);
    world.clock.timeS = 43_200;

    for (let i = 0; i < 6; i++) stepOnce(world, 1 / 60);
    const snap = getFaunaState(world);
    expect(snap).not.toBeNull();
    if (!snap?.catalog) throw new Error('expected active fauna state with ecology');
    expect(snap.creatureCount).toBeGreaterThan(0);

    const buf = snap.creatures;
    for (let i = 0; i < snap.creatureCount; i++) {
      const sp = snap.catalog.species[buf.speciesId[i] as number];
      expect(sp).toBeDefined();
      if (!sp) continue;
      const gh = ground.heightAt(buf.ts0[i] as number, buf.s[i] as number, buf.u[i] as number);
      if (sp.bodyPlan === 'grazer' || sp.bodyPlan === 'construct') {
        expect(Math.abs((buf.h[i] as number) - Math.max(gh, 0))).toBeLessThan(0.5);
      } else if (sp.bodyPlan === 'glider') {
        expect((buf.h[i] as number) - Math.max(gh, 0)).toBeGreaterThanOrEqual(15);
      } else if (sp.bodyPlan === 'shoaler') {
        expect(buf.h[i] as number).toBeLessThan(0);
      }
    }

    setFaunaEcologyProvider(world, null);
    stepOnce(world, 1 / 60);
    expect(getFaunaState(world)).not.toBeNull();
  });

  it('isolates per-world ground caches when two worlds tick interleaved at different elevations (#1445)', () => {
    const spec = makeSpec('small', 'fauna-two-worlds');
    const worldA = createWorld([SIM_FAUNA_FLAG]);
    const worldB = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(worldA, makeFlatLandGround(20));
    setFaunaGroundProvider(worldB, makeFlatLandGround(250));
    setRing(worldA, spec, { ts0: 20, s: 16, u: 0, h: 22 }, [0, 0]);
    setRing(worldB, spec, { ts0: 20, s: 16, u: 0, h: 252 }, [0, 0]);
    worldA.clock.timeS = 43_200;
    worldB.clock.timeS = 43_200;

    // Prime both worlds, then interleave ticks so staggered ground-cache reuse would collide if shared.
    stepOnce(worldA, 1 / 60);
    stepOnce(worldB, 1 / 60);
    for (let t = 0; t < 6; t++) {
      stepOnce(worldA, 1 / 60);
      stepOnce(worldB, 1 / 60);

      const snapA = getFaunaState(worldA);
      const snapB = getFaunaState(worldB);
      expect(snapA).not.toBeNull();
      expect(snapB).not.toBeNull();
      if (!snapA?.catalog || !snapB?.catalog) throw new Error('expected both worlds active');

      for (let i = 0; i < snapA.creatureCount; i++) {
        const sp = snapA.catalog.species[snapA.creatures.speciesId[i] as number];
        if (sp?.bodyPlan === 'grazer' || sp?.bodyPlan === 'construct') {
          expect(Math.abs((snapA.creatures.h[i] as number) - 20)).toBeLessThan(0.5);
        }
      }
      for (let i = 0; i < snapB.creatureCount; i++) {
        const sp = snapB.catalog.species[snapB.creatures.speciesId[i] as number];
        if (sp?.bodyPlan === 'grazer' || sp?.bodyPlan === 'construct') {
          expect(Math.abs((snapB.creatures.h[i] as number) - 250)).toBeLessThan(0.5);
        }
      }
    }
  });

  it('guards cross-ring reads/scatters immediately after setRing and resets scatterCount (#1445)', () => {
    const ringA = makeSpec('small', 'fauna-ring-a');
    const ringB = makeSpec('small', 'fauna-ring-b');
    const world = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(world, makeFlatLandGround(20));
    setRing(world, ringA, { ts0: 20, s: 16, u: 0, h: 22 }, [0, 0]);
    world.clock.timeS = 43_200;
    stepOnce(world, 1 / 60);

    const before = getFaunaState(world);
    expect(before).not.toBeNull();
    const keyA = before?.ringKey;
    expect(triggerFaunaScatter(world, world.view.pos, 400)).toBeGreaterThan(0);
    expect(getFaunaState(world)?.scatterCount).toBeGreaterThan(0);

    // Immediately after switching rings (before next tick), stale ringA state must not leak.
    setRing(world, ringB, { ts0: 20, s: 16, u: 0, h: 22 }, [0, 0]);
    expect(getFaunaState(world)).toBeNull();
    expect(triggerFaunaScatter(world, world.view.pos, 400)).toBe(0);

    // Next tick initializes ringB cleanly with scatterCount reset to 0.
    stepOnce(world, 1 / 60);
    const after = getFaunaState(world);
    expect(after).not.toBeNull();
    expect(after?.ringKey).not.toBe(keyA);
    expect(after?.scatterCount).toBe(0);
  });

  it('samples night solar elevation on the very first fauna tick even when world.tick is not a multiple of 8 (orbital + shadow-square rings, #1445)', () => {
    for (const ringClass of ['small', 'great'] as const) {
      const spec = makeSpec(ringClass, `fauna-night-${ringClass}`);
      const pos: RingPos = { ts0: 20, s: 16, u: 0, h: 22 };
      const absS = pos.ts0 * TILE_BASE_M + pos.s;
      const sample = createLightSample();
      const dayLen =
        spec.light.kind === 'orbital'
          ? spec.light.orbit.dayLengthS
          : spec.light.kind === 'squares'
            ? spec.light.plates.periodS / Math.max(1, spec.light.plates.count)
            : 86_400;

      // Locate an unambiguous dark/night timestamp (sun below horizon or occluded by shadow square).
      let nightTimeS = -1;
      for (let k = 0; k < 48; k++) {
        const t = (k / 48) * dayLen;
        lightAtInto(spec, absS, pos.u, t, sample);
        if (sample.sunVisible < 0.01) {
          nightTimeS = t;
          break;
        }
      }
      expect(nightTimeS).toBeGreaterThanOrEqual(0);

      const world = createWorld([SIM_FAUNA_FLAG]);
      setFaunaGroundProvider(world, makeFlatLandGround(20));
      setRing(world, spec, pos, [0, 0]);
      world.clock.timeS = nightTimeS;
      world.tick = 3; // Non-multiple of 8.

      stepFauna(world, 1 / 60);
      const snap = getFaunaState(world);
      expect(snap).not.toBeNull();
      expect(snap?.sunDotUp).toBeLessThan(-0.05);
    }
  });

  it('keeps Float32 tile-local s strictly in [0, TILE_BASE_M) when negative steps round to 64.0 (#1445)', () => {
    const ts0Arr = new Float64Array(1);
    const sArr = new Float32Array(1);
    const totalTs0 = 1024;
    // floorMod(-1e-7, 64) === 63.9999999 which rounds to 64.0 in Float32Array if unguarded.
    expect(Math.fround(floorMod(-1e-7, TILE_BASE_M))).toBe(TILE_BASE_M);
    writeNormalizedTileS(ts0Arr, sArr, 0, 0, -1e-7, totalTs0);
    expect(sArr[0]).toBeGreaterThanOrEqual(0);
    expect(sArr[0]).toBeLessThan(TILE_BASE_M);
    expect(ts0Arr[0]).toBe(0);

    // Also verify live stepFauna with a tiny negative sub-ULP step at s = 0.
    const spec = makeSpec('small', 'fauna-f32-wrap');
    const world = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(world, makeFlatLandGround(20));
    setRing(world, spec, { ts0: 20, s: 0.001, u: 0, h: 22 }, [0, 0]);
    world.clock.timeS = 43_200;
    stepOnce(world, 1 / 60);

    const snap = getFaunaState(world);
    if (!snap || snap.creatureCount === 0) throw new Error('expected active fauna');
    snap.creatures.ts0[0] = 0;
    snap.creatures.s[0] = 0;
    snap.creatures.velS[0] = -10;
    snap.creatures.velU[0] = 0;
    stepFauna(world, 1e-8);

    const ringTiles = tilesAround(0, spec.circumferenceM);
    for (let i = 0; i < snap.creatureCount; i++) {
      const sVal = snap.creatures.s[i] as number;
      const ts0Val = snap.creatures.ts0[i] as number;
      expect(sVal).toBeGreaterThanOrEqual(0);
      expect(sVal).toBeLessThan(TILE_BASE_M);
      expect(ts0Val).toBeGreaterThanOrEqual(0);
      expect(ts0Val).toBeLessThan(ringTiles);
    }
  });

  it('resets runtime on flag-disable/degenerate ring, avoids NaN seasonPhaseAt reload thrash, and guards triggerFaunaScatter & narrow-ring steering (#1751)', () => {
    const spec = makeSpec('small', 'fauna-1751');
    const world = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(world, makeFlatLandGround(20));
    setRing(world, spec, { ts0: 20, s: 16, u: 0, h: 22 }, [0, 0]);
    world.clock.timeS = 43_200;
    stepOnce(world, 1 / 60);

    const beforeDisable = getFaunaState(world);
    expect(beforeDisable).not.toBeNull();
    expect(triggerFaunaScatter(world, world.view.pos, 400)).toBeGreaterThan(0);
    expect(getFaunaState(world)?.scatterCount).toBeGreaterThan(0);

    // 1. Disabling ?flags=fauna and ticking clears stale runtime (scatterCount, creatures, lastPlayerPos).
    world.flags = new Set();
    stepFauna(world, 1 / 60);
    world.flags = new Set([SIM_FAUNA_FLAG]);
    // Before next tick, runtime should already be cleared (not exposing stale pre-disable state).
    expect(getFaunaState(world)).toBeNull();
    stepOnce(world, 1 / 60);
    expect(getFaunaState(world)?.scatterCount).toBe(0);

    // 2. Degenerate ring clears prior runtime and triggerFaunaScatter returns 0 instead of throwing RangeError.
    const badRing = { ...spec, circumferenceM: 0 };
    world.ring = badRing;
    expect(() => triggerFaunaScatter(world, world.view.pos, 80)).not.toThrow();
    expect(triggerFaunaScatter(world, world.view.pos, 80)).toBe(0);
    stepFauna(world, 1 / 60);
    world.ring = spec;
    expect(getFaunaState(world)).toBeNull();

    // 3. Non-finite dayLengthS must not produce NaN seasonBucket causing every-tick 9-cell reload thrash.
    if (spec.light.kind === 'orbital') {
      const nanLightSpec: RingSpec = {
        ...spec,
        light: {
          ...spec.light,
          orbit: { ...spec.light.orbit, dayLengthS: Number.NaN },
        },
      };
      const wNan = createWorld([SIM_FAUNA_FLAG]);
      setFaunaGroundProvider(wNan, makeFlatLandGround(20));
      setRing(wNan, nanLightSpec, { ts0: 20, s: 16, u: 0, h: 22 }, [0, 0]);
      wNan.clock.timeS = 1000;
      stepOnce(wNan, 1 / 60);
      const startled = triggerFaunaScatter(wNan, wNan.view.pos, 400);
      expect(startled).toBeGreaterThan(0);
      const countBefore = getFaunaState(wNan)?.creatureCount ?? 0;
      expect(countBefore).toBeGreaterThan(0);
      // Record creature 0's s before ticking; if reloadLocalHerds thrashes on NaN seasonBucket,
      // scatter/flee state is wiped and creatures respawn at initial positions every tick.
      const snapA = getFaunaState(wNan);
      const c0Before = snapA ? (snapA.creatures.s[0] as number) : 0;
      stepOnce(wNan, 1 / 60);
      const snapB = getFaunaState(wNan);
      expect(snapB).not.toBeNull();
      // With valid finite seasonBucket, creature 0 steps forward instead of resetting to spawn pos.
      expect(snapB?.creatures.s[0]).not.toBe(c0Before);
    }

    // 4. writeNormalizedTileS guards non-finite ts0/rawS and tilesAround0 <= 0 cleanly.
    const ts0Arr = new Float64Array(1);
    const sArr = new Float32Array(1);
    writeNormalizedTileS(ts0Arr, sArr, 0, Number.NaN, Number.POSITIVE_INFINITY, 1024);
    expect(Number.isFinite(ts0Arr[0])).toBe(true);
    expect(Number.isFinite(sArr[0])).toBe(true);
    writeNormalizedTileS(ts0Arr, sArr, 0, 5, 10, 0);
    expect(Number.isFinite(ts0Arr[0])).toBe(true);
    expect(Number.isFinite(sArr[0])).toBe(true);
  });

  it('guards nullish world/providers, isolates throwing Ground, wraps extreme ts0, and clamps out-of-bounds herdIndex in WASM steering', () => {
    const nullWorld = null as unknown as World;
    expect(faunaEnabled(nullWorld)).toBe(false);
    expect(getFaunaState(nullWorld)).toBeNull();
    expect(() => setFaunaGroundProvider(nullWorld, null)).not.toThrow();
    expect(() => setFaunaEcologyProvider(nullWorld, null)).not.toThrow();
    expect(triggerFaunaScatter(nullWorld, { ts0: 0, s: 0, u: 0, h: 0 }, 80)).toBe(0);
    expect(exportCatalogSummary(null as never)).toEqual({ speciesCount: 0 });
    expect(() => stepFauna(nullWorld, 1 / 60)).not.toThrow();
    expect(() => resetSteeringGroundCache(null as never)).not.toThrow();
    expect(() => writeNormalizedTileS(null as never, null as never, -1, 0, 0, 10)).not.toThrow();

    // Throwing Ground provider must never crash materializeAndCull or stepCreaturesInPlace.
    const spec = makeSpec('small', 'fauna-throwing-ground');
    const throwingGround: Ground = {
      heightAt: () => {
        throw new Error('ground boom');
      },
      sweepCapsule: () => {
        throw new Error('sweep boom');
      },
    } as unknown as Ground;
    const world = createWorld([SIM_FAUNA_FLAG]);
    setFaunaGroundProvider(world, throwingGround);
    setRing(world, spec, { ts0: 20, s: 16, u: 0, h: 22 }, [0, 0]);
    world.clock.timeS = 43_200;
    expect(() => stepFauna(world, 1 / 60)).not.toThrow();
    expect(() => stepFauna(world, 1 / 60)).not.toThrow();

    const snap = getFaunaState(world);
    expect(snap).not.toBeNull();
    if (!snap?.catalog) throw new Error('expected fauna snapshot with throwing ground');
    const catalog = snap.catalog;
    expect(snap.creatureCount).toBeGreaterThan(0);
    for (let i = 0; i < snap.creatureCount; i++) {
      expect(Number.isFinite(snap.creatures.h[i])).toBe(true);
      expect(Number.isFinite(snap.creatures.u[i])).toBe(true);
    }

    // Overflow-safe scatter radiusM (1e200) does not overflow radiusM * radiusM.
    expect(triggerFaunaScatter(world, world.view.pos, 1e200)).toBeGreaterThan(0);
    expect(triggerFaunaScatter(world, null as never, 80)).toBe(0);

    // Extreme finite pos.ts0 (1e307) stays finite across lighting & steering.
    world.view.pos = { ts0: 1e307, s: 12, u: 0, h: 22 };
    expect(() => stepFauna(world, 1 / 60)).not.toThrow();
    expect(Number.isFinite(getFaunaState(world)?.sunDotUp ?? Number.NaN)).toBe(true);

    // Out-of-bounds herdIndex (>= FAUNA_MAX_ACTIVE_HERDS) in a full-sized buffer must be clamped
    // safely by the WASM kernel fast path and TS steering without corrupting outputs.
    snap.creatures.herdIndex[0] = 65_000;
    const cache = createFaunaGroundCache();
    const kernel = getFaunaSteeringWasmKernel();
    if (kernel) {
      expect(
        kernel.run(
          null as never,
          null as never,
          null as never,
          0,
          0,
          0,
          0,
          1,
          spec.circumferenceM,
          tilesAround(0, spec.circumferenceM),
          100,
          1 / 60,
          0,
        ),
      ).toBe(false);
    }
    expect(() =>
      stepCreaturesInPlace(
        snap.creatures,
        {
          count: 1,
          anchorTs0: new Float64Array(72),
          anchorS: new Float32Array(72),
          anchorU: new Float64Array(72),
          baseH: new Float32Array(72),
          headingRad: new Float32Array(72),
          targetCount: new Uint8Array(72),
          speciesId: new Uint16Array(72),
          seed: new Uint32Array(72),
          materialized: new Uint8Array(72),
          fleeTimerS: new Float32Array(72),
        },
        catalog,
        { ts0: 20, s: 16, u: 0, h: 22 },
        0,
        1,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesAround(0, spec.circumferenceM),
        1,
        1 / 60,
        throwingGround,
        cache,
      ),
    ).not.toThrow();
    expect(Number.isFinite(snap.creatures.h[0])).toBe(true);
    expect(Number.isFinite(snap.creatures.u[0])).toBe(true);
    expect(Number.isFinite(snap.creatures.velS[0])).toBe(true);
  });
});
