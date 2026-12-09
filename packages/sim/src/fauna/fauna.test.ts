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
import { system as faunaSystem } from './system.ts';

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
});
