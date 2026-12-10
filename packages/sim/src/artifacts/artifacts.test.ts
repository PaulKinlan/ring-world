// Deterministic TDD unit, advection, spatial-query, and budget tests for `physical-artifacts`
// (`docs/tasks/physical-artifacts.md`, #194).
import {
  CIRC_QUANTUM_M,
  type Feature,
  fromAbsS,
  type RingPos,
  TILE_BASE_M,
  type Water,
  type WaterSample,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createWater, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { FeatureSource } from '../atlas/state.ts';
import { DEFAULT_CAIRN_PHRASE } from '../cairns/phrases.ts';
import { stepWorld, TICK_S } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { setWorldWater } from '../water/state.ts';
import { stepRiverBottle } from './advect.ts';
import {
  computeArtifactPatina,
  RingArtifactLog,
  replayArtifactOps,
  validateChimePlacement,
} from './log.ts';
import {
  isArtifactPosOnOptionBWindow,
  isArtifactRingVacuum,
  normaliseArtifactPosSafe,
  resolveArtifactOptionBBandPairs,
  snapArtifactPosToLandStripInto,
  wrapArtifactAbsS,
} from './option-b.ts';
import {
  artifactsEnabled,
  exportWorldArtifactSnapshot,
  importWorldArtifactSnapshot,
  listWorldArtifacts,
  placeWorldBottle,
  placeWorldChime,
  queryAudibleWorldChimes,
  queryVisibleWorldArtifacts,
  removeWorldArtifact,
  setWorldArtifactSpawnAnchor,
  setWorldArtifactsFeatureSource,
  stepArtifacts,
} from './state.ts';
import {
  ARTIFACT_AUTHOR_LOCAL,
  ARTIFACT_COOLDOWN_TICKS,
  ARTIFACT_MAX_OP_HISTORY,
  ARTIFACT_PROTECTED_RADIUS_M,
  ARTIFACT_WEATHERING_WINDOW_S,
  BOTTLE_CATCHUP_MAX_S,
  BOTTLE_DRIFT_FACTOR,
  BOTTLE_MAX_STEP_SPEED_MPS,
  BOTTLE_MIN_LAUNCH_DEPTH_M,
  BOTTLE_VISIBLE_RANGE_M,
  type BottleRecord,
  CHIME_AUDIBLE_RANGE_M,
  CHIME_MATERIALS,
  CHIME_SCALES,
  CHIME_VISIBLE_RANGE_M,
  isValidChimeMaterial,
  isValidChimeScale,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
  PHYSICAL_ARTIFACTS_FLAG,
} from './types.ts';

const C = 16 * CIRC_QUANTUM_M;
const LARGE_C = 20_000 * CIRC_QUANTUM_M;

const EMPTY_SOURCE: FeatureSource = {
  featuresNear() {
    return [];
  },
};

function makeFlowingRiverWater(
  opts: {
    flowS?: number;
    flowU?: number;
    depthM?: number;
    surfaceM?: number;
    kind?: WaterSample['kind'];
  } = {},
): Water {
  const { flowS = 1.2, flowU = 0, depthM = 0.8, surfaceM = 12, kind = 'river' } = opts;
  return {
    waterAt() {
      return { kind, surfaceM, depthM, flowS, flowU };
    },
  };
}

function makeWorld(circumferenceM = C, enabled = true, water: Water | null = null) {
  const ring = testRing(circumferenceM);
  const world = createWorld(enabled ? [PHYSICAL_ARTIFACTS_FLAG] : []);
  setRing(world, ring, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]);
  setWorldArtifactsFeatureSource(world, EMPTY_SOURCE);
  if (water) setWorldWater(world, water);
  return { world, ring };
}

describe('physical-artifacts — closed enums & auto-discovered system (#194)', () => {
  it('validates closed chime scales and materials while rejecting free text and prototype keys', () => {
    for (const s of CHIME_SCALES) expect(isValidChimeScale(s)).toBe(true);
    for (const m of CHIME_MATERIALS) expect(isValidChimeMaterial(m)).toBe(true);

    for (const bad of [
      '',
      'free-text',
      '__proto__',
      'constructor',
      'toString',
      null,
      0,
      undefined,
    ]) {
      expect(isValidChimeScale(bad)).toBe(false);
      expect(isValidChimeMaterial(bad)).toBe(false);
    }
  });

  it('auto-discovers artifacts system at order 216 (after cairns at 215) and stays inert when flag is off', () => {
    const systems = discoverSystems();
    const artSys = systems.find((s) => s.name === 'artifacts');
    const cairnsSys = systems.find((s) => s.name === 'cairns');
    expect(artSys).toBeDefined();
    expect(cairnsSys).toBeDefined();
    expect(artSys?.order).toBe(216);
    expect((artSys?.order ?? 0) > (cairnsSys?.order ?? 0)).toBe(true);

    const { world } = makeWorld(C, false, makeFlowingRiverWater());
    expect(artifactsEnabled(world)).toBe(false);
    const outBottle = placeWorldBottle(world, {
      pos: { ts0: 0, s: 12, u: 0, h: 12 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(outBottle.ok).toBe(false);
    expect(outBottle.reason).toBe('disabled');
    const outChime = placeWorldChime(world, {
      pos: { ts0: 0, s: 12, u: 0, h: 0 },
      scale: 'pentatonic',
      material: 'brass',
    });
    expect(outChime.ok).toBe(false);
    expect(outChime.reason).toBe('disabled');
    expect(listWorldArtifacts(world)).toEqual([]);
  });
});

describe('physical-artifacts — bottle & chime placement validation (#194)', () => {
  it('enforces bottle launch water requirements, protected zones across s=0, reach, cooldown, and 32-cap', () => {
    // 1. Rejects no water / dry ground / lake / sea / shallow stream.
    const dry: Water = {
      waterAt() {
        return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    };
    const { world, ring } = makeWorld(C, true, dry);
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 0 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('not-in-water');

    setWorldWater(world, makeFlowingRiverWater({ kind: 'lake', depthM: 2, flowS: 0 }));
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('not-in-water');

    setWorldWater(
      world,
      makeFlowingRiverWater({
        kind: 'stream',
        depthM: BOTTLE_MIN_LAUNCH_DEPTH_M - 0.02,
      }),
    );
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('shallow-water');

    // Accepts flowing stream >= 0.15 m.
    setWorldWater(world, makeFlowingRiverWater({ kind: 'stream', depthM: 0.25 }));

    // 2. Protected zone around spawn anchor across s = 0 seam.
    const lastTile = ring.circumferenceM / TILE_BASE_M - 1;
    setWorldArtifactSpawnAnchor(world, { ts0: lastTile, s: 60, u: 0, h: 0 });
    teleport(world, { ts0: 0, s: 5, u: 0, h: 1.65 }, [0, 0]);
    expect(ARTIFACT_PROTECTED_RADIUS_M).toBe(35);
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 6, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('protected-zone');

    // Protected zone around landmark FeatureSource across s = 0 seam.
    setWorldArtifactSpawnAnchor(world, null);
    setWorldArtifactsFeatureSource(world, {
      featuresNear() {
        return [
          {
            id: 1,
            kind: 'waterfall',
            pos: { ts0: lastTile, s: 55, u: 0, h: 0 },
            score: 0.9,
            sizeM: 40,
            nameSeed: 1,
          } satisfies Feature,
        ];
      },
    });
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 6, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('protected-zone');

    // Clear zones, verify reach, invalid phrase, out-of-bounds, cooldown, and 32 capacity.
    setWorldArtifactsFeatureSource(world, EMPTY_SOURCE);
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 50, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('out-of-reach');
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 6, u: ring.widthM, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('out-of-bounds');
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 6, u: 0, h: 2 },
        phrase: { ...DEFAULT_CAIRN_PHRASE, glyph: 'free-text' as never },
      }).reason,
    ).toBe('invalid-phrase');

    const first = placeWorldBottle(world, {
      pos: { ts0: 0, s: 6, u: 0, h: 2 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(first.ok).toBe(true);
    expect(first.artifact?.author).toBe(ARTIFACT_AUTHOR_LOCAL);
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 7, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('cooldown');

    world.tick += ARTIFACT_COOLDOWN_TICKS;
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 7, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);

    for (let i = 2; i < MAX_BOTTLES_PER_RING; i++) {
      expect(
        placeWorldBottle(world, {
          pos: { ts0: 0, s: 6 + (i % 5), u: 0, h: 2 },
          phrase: DEFAULT_CAIRN_PHRASE,
          ignoreCooldown: true,
        }).ok,
      ).toBe(true);
    }
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 7, u: 0, h: 2 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      }).reason,
    ).toBe('capacity');
  });

  it('enforces chime dry/shallow placement, closed enums, protected zones, and separate 32-chime cap', () => {
    const { world } = makeWorld(C, true, makeFlowingRiverWater({ kind: 'river', depthM: 1.5 }));
    expect(
      placeWorldChime(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 1.5 },
        scale: 'pentatonic',
        material: 'brass',
      }).reason,
    ).toBe('in-water');

    setWorldWater(world, {
      waterAt() {
        return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    });
    expect(
      placeWorldChime(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 0 },
        scale: 'bad' as never,
        material: 'brass',
      }).reason,
    ).toBe('invalid-scale');
    expect(
      placeWorldChime(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 0 },
        scale: 'dorian',
        material: 'titanium' as never,
      }).reason,
    ).toBe('invalid-material');

    for (let i = 0; i < MAX_CHIMES_PER_RING; i++) {
      const scale = CHIME_SCALES[i % CHIME_SCALES.length] ?? 'pentatonic';
      const material = CHIME_MATERIALS[i % CHIME_MATERIALS.length] ?? 'brass';
      expect(
        placeWorldChime(world, {
          pos: { ts0: 0, s: 11, u: (i - 16) * 0.2, h: 0 },
          scale,
          material,
          ignoreCooldown: true,
        }).ok,
      ).toBe(true);
    }
    expect(
      placeWorldChime(world, {
        pos: { ts0: 0, s: 11, u: 0, h: 0 },
        scale: 'lydian',
        material: 'glass',
        ignoreCooldown: true,
      }).reason,
    ).toBe('capacity');
  });
});

describe('physical-artifacts — deterministic RK2 river advection & real worldgen rivers (#194)', () => {
  it('wraps cleanly across s=0, clamps speed & width u, reproduces bit-for-bit, and bounds catch-up', () => {
    const spec = testRing(C);
    const fastWater = makeFlowingRiverWater({ flowS: 50, flowU: 20, surfaceM: 9.5, depthM: 2 });
    const lastTile = C / TILE_BASE_M - 1;
    const makeRec = (): BottleRecord => ({
      id: 'b:1',
      kind: 'bottle',
      originPos: { ts0: lastTile, s: 60, u: spec.widthM * 0.5 - 1, h: 9.5 },
      pos: { ts0: lastTile, s: 60, u: spec.widthM * 0.5 - 1, h: 9.5 },
      phrase: DEFAULT_CAIRN_PHRASE,
      state: 'drifting',
      traveledM: 0,
      author: ARTIFACT_AUTHOR_LOCAL,
      createdSimS: 0,
      lastSimS: 0,
      seq: 1,
    });

    const b1 = makeRec();
    const b2 = makeRec();
    for (let i = 0; i < 6; i++) {
      expect(stepRiverBottle(b1, spec, fastWater, 1)).toBe(true);
      expect(stepRiverBottle(b2, spec, fastWater, 1)).toBe(true);
    }
    expect(b1).toEqual(b2);
    expect(b1.pos.ts0).toBe(0);
    expect(b1.pos.s).toBeGreaterThan(0);
    expect(b1.pos.u).toBeLessThanOrEqual(spec.widthM * 0.5);
    expect(b1.pos.h).toBe(9.5);
    // Clamped to <= BOTTLE_MAX_STEP_SPEED_MPS (6.0 m/s) * 6 s = 36 m.
    expect(b1.traveledM).toBeGreaterThan(30);
    expect(b1.traveledM).toBeLessThanOrEqual(BOTTLE_MAX_STEP_SPEED_MPS * 6 + 1e-6);

    // Sub-step catch-up passes are capped at BOTTLE_CATCHUP_MAX_S (3600 s).
    const gentleWater = makeFlowingRiverWater({ flowS: 1 / BOTTLE_DRIFT_FACTOR, flowU: 0 });
    const catchup = makeRec();
    catchup.pos = { ts0: 0, s: 0, u: 0, h: 12 };
    expect(stepRiverBottle(catchup, spec, gentleWater, 25_000)).toBe(true);
    expect(catchup.traveledM).toBeCloseTo(BOTTLE_CATCHUP_MAX_S, 3);
    expect(catchup.lastSimS).toBeCloseTo(BOTTLE_CATCHUP_MAX_S, 6);
  });

  it('beaches cleanly on dry ground (without NaN height), shallow bar, sea, and two consecutive still steps', () => {
    const spec = testRing(C);
    const makeBottle = (pos: RingPos): BottleRecord => ({
      id: 'b:beach',
      kind: 'bottle',
      originPos: { ...pos },
      pos: { ...pos },
      phrase: DEFAULT_CAIRN_PHRASE,
      state: 'drifting',
      traveledM: 0,
      author: ARTIFACT_AUTHOR_LOCAL,
      createdSimS: 0,
      lastSimS: 0,
      seq: 1,
    });

    // 1. Transitions into dry shore (surfaceM NaN) without corrupting pos.h.
    const shoreWater: Water = {
      waterAt(ts0, s) {
        const x = ts0 * TILE_BASE_M + s;
        if (x < 12) return { kind: 'river', surfaceM: 7.25, depthM: 0.9, flowS: 2, flowU: 0 };
        return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    };
    const dryB = makeBottle({ ts0: 0, s: 10, u: 0, h: 7.25 });
    expect(stepRiverBottle(dryB, spec, shoreWater, 2)).toBe(true);
    expect(dryB.state).toBe('beached');
    expect(Number.isFinite(dryB.pos.h)).toBe(true);
    expect(dryB.pos.h).toBe(7.25);
    expect(stepRiverBottle(dryB, spec, shoreWater, 2)).toBe(false);

    // 2. Requires two consecutive still steps (< 0.05 m/s) to beach, resetting if flow resumes.
    let speed = 0.01;
    const variablePool: Water = {
      waterAt() {
        return { kind: 'river', surfaceM: 5, depthM: 1, flowS: speed, flowU: 0 };
      },
    };
    const stallB = makeBottle({ ts0: 0, s: 10, u: 0, h: 5 });
    expect(stepRiverBottle(stallB, spec, variablePool, 1)).toBe(true);
    expect(stallB.state).toBe('drifting');
    speed = 1.0; // Flow resumes before 2nd step -> clears consecutive stall count.
    expect(stepRiverBottle(stallB, spec, variablePool, 1)).toBe(true);
    expect(stallB.state).toBe('drifting');
    speed = 0.02;
    expect(stepRiverBottle(stallB, spec, variablePool, 1)).toBe(true);
    expect(stallB.state).toBe('drifting');
    expect(stepRiverBottle(stallB, spec, variablePool, 1)).toBe(true);
    expect(stallB.state).toBe('beached');

    // 3. Reaching sea settles immediately.
    const seaWater: Water = {
      waterAt(ts0, s) {
        const x = ts0 * TILE_BASE_M + s;
        if (x < 11) return { kind: 'river', surfaceM: 1, depthM: 1, flowS: 2, flowU: 0 };
        return { kind: 'sea', surfaceM: 0, depthM: 10, flowS: 0, flowU: 0 };
      },
    };
    const seaB = makeBottle({ ts0: 0, s: 10, u: 0, h: 1 });
    expect(stepRiverBottle(seaB, spec, seaWater, 1)).toBe(true);
    expect(seaB.state).toBe('beached');
    expect(seaB.pos.h).toBe(0);
  });

  it('advects deterministically inside a real @arcward/worldgen river channel', () => {
    const { spec } = ringSpecFromName('amber-reach', presets.small);
    const ctx = ringContext(spec);
    const water = createWater(ctx);
    const sCenter = Math.floor(spec.circumferenceM / 3);
    const uCenter = ctx.halfWidthM * 0.15;
    let found: { pos: RingPos; sample: WaterSample } | null = null;
    for (let ds = -40_000; ds <= 40_000 && !found; ds += 100) {
      for (let du = -40_000; du <= 40_000 && !found; du += 100) {
        const p = fromAbsS(sCenter + ds, spec.circumferenceM, uCenter + du, 0);
        const sample = water.waterAt(p.ts0, p.s, p.u);
        if (
          (sample.kind === 'river' || sample.kind === 'stream') &&
          sample.depthM >= BOTTLE_MIN_LAUNCH_DEPTH_M &&
          Math.hypot(sample.flowS, sample.flowU) >= 0.2
        ) {
          found = { pos: { ts0: p.ts0, s: p.s, u: p.u, h: sample.surfaceM }, sample };
        }
      }
    }
    expect(found).not.toBeNull();
    if (!found) return;

    const worldA = createWorld([PHYSICAL_ARTIFACTS_FLAG]);
    const worldB = createWorld([PHYSICAL_ARTIFACTS_FLAG]);
    for (const w of [worldA, worldB]) {
      setRing(w, spec, found.pos, [0, 0]);
      setWorldArtifactsFeatureSource(w, EMPTY_SOURCE);
      setWorldWater(w, water);
      const placed = placeWorldBottle(w, {
        pos: found.pos,
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
      expect(placed.ok).toBe(true);
    }

    const artSys = discoverSystems().filter((s) => s.name === 'artifacts');
    const cA = { x: 0, y: 0 };
    const cB = { x: 0, y: 0 };
    for (let t = 0; t < 180; t++) {
      stepWorld(worldA, artSys, input(), cA, TICK_S);
      stepWorld(worldB, artSys, input(), cB, TICK_S);
    }

    const listA = listWorldArtifacts(worldA);
    const listB = listWorldArtifacts(worldB);
    expect(listA).toEqual(listB);
    expect(listA[0]?.kind).toBe('bottle');
    if (listA[0]?.kind === 'bottle') {
      expect(listA[0].traveledM).toBeGreaterThan(0.1);
      expect(Number.isFinite(listA[0].pos.h)).toBe(true);
    }
  });
});

describe('physical-artifacts — spatial queries, snapshots, replay & CPU budgets (#194)', () => {
  it('queries visible artifacts and stereo audible chimes accurately across yaw and s=0 seam', () => {
    const { world, ring } = makeWorld(LARGE_C, true, {
      waterAt() {
        return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      },
    });
    const lastTile = ring.circumferenceM / TILE_BASE_M - 1;
    teleport(world, { ts0: lastTile, s: 60, u: 0, h: 0 }, [0, 0]);
    expect(
      placeWorldChime(world, {
        pos: { ts0: lastTile, s: 60, u: 10, h: 0 },
        scale: 'lydian',
        material: 'glass',
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    teleport(world, { ts0: 0, s: 6, u: 0, h: 0 }, [0, 0]);
    expect(
      placeWorldChime(world, {
        pos: { ts0: 0, s: 6, u: -10, h: 0 },
        scale: 'dorian',
        material: 'stone',
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    // Third chime at u = +505 m -> outside 180 m audible range, inside 6 km visible.
    teleport(world, { ts0: 0, s: 6, u: 500, h: 0 }, [0, 0]);
    expect(
      placeWorldChime(world, {
        pos: { ts0: 0, s: 6, u: 505, h: 0 },
        scale: 'harmonic',
        material: 'reed',
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);

    // Place listener on s = 0 tile at u = 0, facing +s (yaw = 0).
    // Chime 1 is at ds = -10, du = +10 (right); Chime 2 is at ds = 0, du = -10 (hard left).
    teleport(world, { ts0: 0, s: 6, u: 0, h: 0 }, [0, 0]);
    const audible = queryAudibleWorldChimes(world);
    expect(audible).toHaveLength(2);
    expect(audible[0]?.chime.scale).toBe('dorian');
    expect(audible[0]?.distanceM).toBeCloseTo(10, 5);
    expect(audible[0]?.pan).toBeCloseTo(-1, 5);
    expect(audible[0]?.gain).toBeCloseTo((1 - 10 / CHIME_AUDIBLE_RANGE_M) ** 2, 5);
    expect(audible[1]?.pan).toBeGreaterThan(0);

    // Turn right toward +u (yaw = +pi/2): Chime 1 (at +u, behind along s) has pan shifted toward +s/left;
    // Chime 2 at (ds=0, du=-10) is behind and centered -> pan ~ 0!
    teleport(world, { ts0: 0, s: 6, u: 0, h: 0 }, [Math.PI * 0.5, 0]);
    const turned = queryAudibleWorldChimes(world);
    expect(turned[0]?.pan).toBeCloseTo(0, 5);

    expect(BOTTLE_VISIBLE_RANGE_M).toBe(4_000);
    expect(CHIME_VISIBLE_RANGE_M).toBe(6_000);
    world.clock.timeS = ARTIFACT_WEATHERING_WINDOW_S * 0.5;
    const vis = queryVisibleWorldArtifacts(world);
    expect(vis).toHaveLength(3);
    expect(vis[0]?.patina).toBeCloseTo(0.5, 5);
    expect(computeArtifactPatina({ createdSimS: 0 }, Number.NaN)).toBe(0);

    // Atomic importSnapshot and op replay verification.
    const snap = exportWorldArtifactSnapshot(world);
    expect(snap).not.toBeNull();
    if (!snap) return;

    const replayed = replayArtifactOps(snap.ringKey, snap.ops, ring.circumferenceM);
    expect(replayed.list()).toEqual(listWorldArtifacts(world));

    const firstChime = snap.chimes[0];
    if (!firstChime) throw new Error('expected first chime');

    const log2 = new RingArtifactLog(snap.ringKey);
    expect(log2.importSnapshot(snap, ring.circumferenceM)).toBe(true);
    expect(log2.importSnapshot({ ...snap, ringKey: 'other-ring' }, ring.circumferenceM)).toBe(
      false,
    );
    expect(
      log2.importSnapshot(
        {
          ...snap,
          chimes: [{ ...firstChime, scale: 'bad-scale' as never }],
        },
        ring.circumferenceM,
      ),
    ).toBe(false);
    expect(log2.list()).toEqual(listWorldArtifacts(world));

    const { world: w2 } = makeWorld(LARGE_C, true);
    expect(importWorldArtifactSnapshot(w2, snap)).toBe(true);
    expect(removeWorldArtifact(w2, firstChime.id)).not.toBeNull();
    expect(listWorldArtifacts(w2)).toHaveLength(2);
  });

  it('meets idle (< 0.005 ms) and active 32-bottle (< 0.10 ms) per-tick CPU budgets (10x CI cap)', async () => {
    const { world } = makeWorld(LARGE_C, false);
    const systems = discoverSystems().filter((s) => s.name === 'artifacts');
    const consumed = { x: 0, y: 0 };

    const idleN = 5_000;
    const idleM = await measureBudget(
      () => {
        for (let i = 0; i < idleN; i++) stepWorld(world, systems, input(), consumed);
      },
      { rounds: 3, pauseMs: 5 },
    );
    const idleMs = idleM.normalisedMs / idleN;

    const { world: activeWorld } = makeWorld(LARGE_C, true, makeFlowingRiverWater());
    for (let i = 0; i < MAX_BOTTLES_PER_RING; i++) {
      expect(
        placeWorldBottle(activeWorld, {
          pos: { ts0: 0, s: 10 + (i % 8) * 0.5, u: 0, h: 12 },
          phrase: DEFAULT_CAIRN_PHRASE,
          ignoreCooldown: true,
        }).ok,
      ).toBe(true);
    }

    const activeN = 500;
    const activeM = await measureBudget(
      () => {
        for (let i = 0; i < activeN; i++) stepArtifacts(activeWorld, TICK_S);
      },
      { rounds: 3, pauseMs: 5 },
    );
    const activeMs = activeM.normalisedMs / activeN;

    console.info(
      `[physical-artifacts/sim] idle=${(idleMs * 1000).toFixed(3)} us/tick (factor ${idleM.runnerFactor.toFixed(2)}, budget 5 us), active(32)=${(activeMs * 1000).toFixed(2)} us/tick (factor ${activeM.runnerFactor.toFixed(2)}, budget 100 us)`,
    );
    // Real budgets: idle < 0.005 ms (5 us), active(32 drifting bottles) < 0.10 ms (100 us); test guard at 10x (AGENTS.md rule 9).
    expect(idleMs).toBeLessThan(0.05);
    expect(activeMs).toBeLessThan(1.0);
  });

  it('guards undefined WaterSample, extreme normalisePos overflow, snapshot MAX_SAFE_INTEGER/prefix ops, and replay determinism (#1014)', () => {
    const spec = testRing(C);

    // 1. Undefined WaterSample from waterAt beaches cleanly without TypeError; non-finite lastSimS/traveledM recover.
    const undefWater = {
      waterAt() {
        return undefined as unknown as WaterSample;
      },
    } satisfies Water;
    const rec: BottleRecord = {
      id: 'b:undef',
      kind: 'bottle',
      originPos: { ts0: 0, s: 10, u: 0, h: 4 },
      pos: { ts0: 0, s: 10, u: 0, h: 4 },
      phrase: DEFAULT_CAIRN_PHRASE,
      state: 'drifting',
      traveledM: Number.NaN,
      author: ARTIFACT_AUTHOR_LOCAL,
      createdSimS: 0,
      lastSimS: Number.NaN,
      seq: 1,
    };
    expect(stepRiverBottle(rec, spec, undefWater, 1)).toBe(true);
    expect(rec.state).toBe('beached');
    expect(Number.isFinite(rec.lastSimS)).toBe(true);

    // 2. Extreme finite coordinates that overflow normalisePos do not corrupt bottle.pos to NaN.
    const overflowBottle: BottleRecord = {
      ...rec,
      id: 'b:overflow',
      state: 'drifting',
      pos: { ts0: 0, s: 1e308, u: 0, h: 4 },
      traveledM: 0,
      lastSimS: 0,
    };
    expect(stepRiverBottle(overflowBottle, spec, makeFlowingRiverWater(), 1)).toBe(false);
    expect(overflowBottle.pos.s).toBe(1e308);

    // 3. validateBottlePlacement reports 'invalid-pos' for extreme coordinate overflow.
    const { world } = makeWorld(C, true, makeFlowingRiverWater());
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 1e308, u: 0, h: 12 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).reason,
    ).toBe('invalid-pos');

    // 4. importSnapshot rejects MAX_SAFE_INTEGER seq overflow, extreme pos overflow, and corrupt prefix ops > 256.
    const log = new RingArtifactLog('ring-audit');
    log.applyPlaceChime({ ts0: 0, s: 10, u: 0, h: 0 }, 'pentatonic', 'brass', 0, C);
    const validSnap = log.exportSnapshot();

    expect(log.importSnapshot({ ...validSnap, nextSeq: Number.MAX_SAFE_INTEGER }, C)).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...validSnap,
          chimes: validSnap.chimes.map((c) => ({ ...c, seq: Number.MAX_SAFE_INTEGER })),
        },
        C,
      ),
    ).toBe(false);
    expect(
      log.importSnapshot(
        {
          ...validSnap,
          chimes: validSnap.chimes.map((c) => ({ ...c, pos: { ts0: 0, s: 1e308, u: 0, h: 0 } })),
        },
        C,
      ),
    ).toBe(false);

    const corruptPrefixOps = [
      { kind: 'bad-op', seq: 1, author: 'local', simTimeS: 0, id: 'x:1' },
      ...Array.from({ length: 260 }, (_, idx) => ({
        kind: 'remove' as const,
        seq: idx + 2,
        author: 'local',
        simTimeS: idx,
        id: `ghost:${idx}`,
      })),
    ];
    expect(log.importSnapshot({ ...validSnap, ops: corruptPrefixOps }, C)).toBe(false);
    // Live state untouched after all rejected imports.
    expect(log.list()).toHaveLength(1);

    // 5. replayArtifactOps is order-independent for equal-seq ties, enforces capacity, and advances nextSeq on no-op remove.
    const tiedOps = [
      {
        kind: 'place-chime' as const,
        seq: 5,
        author: 'local',
        simTimeS: 10,
        id: 'ch:b',
        pos: { ts0: 0, s: 12, u: 0, h: 0 },
        scale: 'dorian' as const,
        material: 'glass' as const,
      },
      {
        kind: 'place-chime' as const,
        seq: 5,
        author: 'local',
        simTimeS: 10,
        id: 'ch:a',
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        scale: 'lydian' as const,
        material: 'stone' as const,
      },
      {
        kind: 'remove' as const,
        seq: 99,
        author: 'local',
        simTimeS: 20,
        id: 'ch:missing',
      },
    ];
    const rFwd = replayArtifactOps('ring-tie', tiedOps, C);
    const rRev = replayArtifactOps('ring-tie', [...tiedOps].reverse(), C);
    expect(rFwd.exportSnapshot()).toEqual(rRev.exportSnapshot());
    expect(rFwd.nextSeq).toBe(100);

    const overCapOps = Array.from({ length: MAX_CHIMES_PER_RING + 5 }, (_, idx) => ({
      kind: 'place-chime' as const,
      seq: idx + 1,
      author: 'local',
      simTimeS: idx,
      id: `ch:${idx + 1}`,
      pos: { ts0: 0, s: 10, u: 0, h: 0 },
      scale: 'pentatonic' as const,
      material: 'brass' as const,
    }));
    const rCap = replayArtifactOps('ring-cap', overCapOps, C);
    expect(rCap.chimeCount).toBe(MAX_CHIMES_PER_RING);
    const target = new RingArtifactLog('ring-cap');
    expect(target.importSnapshot(rCap.exportSnapshot(), C)).toBe(true);
  });

  it('guards NaN tick cooldown, null/malformed replay ops, invalid circumferenceM, explicitSeq MAX_SAFE_INTEGER, and paused/null-ring stepArtifacts (#1691)', () => {
    // 1. Non-finite world.tick cannot bypass ARTIFACT_COOLDOWN_TICKS.
    const { world, ring } = makeWorld(C, true, makeFlowingRiverWater());
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 12 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);
    const prevTick = world.tick;
    world.tick = Number.NaN;
    const nanTickOut = placeWorldBottle(world, {
      pos: { ts0: 0, s: 12.5, u: 0, h: 12 },
      phrase: DEFAULT_CAIRN_PHRASE,
    });
    expect(nanTickOut.ok).toBe(false);
    expect(nanTickOut.reason).toBe('cooldown');
    world.tick = prevTick;

    // 2. stepArtifacts(world, 0) / negative / NaN dtS does not advect drifting bottles on paused frames.
    const beforePause = listWorldArtifacts(world)[0];
    expect(beforePause?.kind).toBe('bottle');
    stepArtifacts(world, 0);
    stepArtifacts(world, -1);
    stepArtifacts(world, Number.NaN);
    const afterPause = listWorldArtifacts(world)[0];
    expect(afterPause).toEqual(beforePause);

    // 3. Clearing world.ring (ring -> null -> ring) resets stale artifacts, spawn anchor, and cooldowns.
    setWorldArtifactSpawnAnchor(world, { ts0: 0, s: 12, u: 0, h: 12 });
    world.ring = null;
    stepArtifacts(world, TICK_S);
    setRing(world, ring, { ts0: 0, s: 10, u: 0, h: 1.65 }, [0, 0]);
    expect(listWorldArtifacts(world)).toEqual([]);
    // Cooldown & spawn anchor were cleared on null ring -> immediate placement at s=12 succeeds.
    expect(
      placeWorldBottle(world, {
        pos: { ts0: 0, s: 12, u: 0, h: 12 },
        phrase: DEFAULT_CAIRN_PHRASE,
      }).ok,
    ).toBe(true);

    // Disabling flag also clears stale artifacts on stepArtifacts.
    (world.flags as Set<string>).delete(PHYSICAL_ARTIFACTS_FLAG);
    stepArtifacts(world, TICK_S);
    (world.flags as Set<string>).add(PHYSICAL_ARTIFACTS_FLAG);
    expect(listWorldArtifacts(world)).toEqual([]);

    // 4. importSnapshot rejects invalid circumferenceM; #allocSeq rejects explicitSeq >= MAX_SAFE_INTEGER.
    const log = new RingArtifactLog('ring-1691');
    const placed = log.applyPlaceChime(
      { ts0: 0, s: 10, u: 0, h: 0 },
      'pentatonic',
      'brass',
      0,
      C,
      undefined,
      undefined,
      Number.MAX_SAFE_INTEGER,
    );
    expect(placed.chime.seq).toBe(1);
    expect(log.nextSeq).toBe(2);
    const snap = log.exportSnapshot();
    expect(log.importSnapshot(snap, Number.NaN)).toBe(false);
    expect(log.importSnapshot(snap, -100)).toBe(false);

    // 5. replayArtifactOps skips null/undefined/malformed ops without throwing TypeError in sort().
    const mixedOps = [
      null,
      undefined,
      { kind: 'place-chime', seq: Number.NaN, id: 'ch:bad', simTimeS: 0 },
      ...snap.ops,
    ] as unknown as readonly (typeof snap.ops)[number][];
    const replayed = replayArtifactOps('ring-1691', mixedOps, C);
    expect(replayed.list()).toEqual(log.list());

    // 6. importSnapshot rejects arrays, prototype-key IDs, MAX_SAFE_INTEGER-1 seq, and huge ops DoS payloads; stepRiverBottle recovers NaN traveledM.
    expect(log.importSnapshot([], C)).toBe(false);
    expect(
      log.importSnapshot(
        { ...snap, chimes: snap.chimes.map((c) => ({ ...c, id: '__proto__' })) },
        C,
      ),
    ).toBe(false);
    expect(
      log.importSnapshot(
        { ...snap, chimes: snap.chimes.map((c) => ({ ...c, seq: Number.MAX_SAFE_INTEGER - 1 })) },
        C,
      ),
    ).toBe(false);
    const hugeOps = new Array(ARTIFACT_MAX_OP_HISTORY * 8 + 1).fill(snap.ops[0]);
    expect(log.importSnapshot({ ...snap, ops: hugeOps }, C)).toBe(false);

    const safeBottleId = log.applyPlaceBottle(
      { ts0: 0, s: 10, u: 0, h: 1 },
      DEFAULT_CAIRN_PHRASE,
      0,
      C,
      undefined,
      '__proto__',
    );
    expect(safeBottleId.bottle.id).not.toBe('__proto__');

    const shallowWater = {
      waterAt: () => ({
        kind: 'none' as const,
        surfaceM: Number.NaN,
        depthM: 0,
        flowS: 0,
        flowU: 0,
      }),
    };
    const nanBottle = {
      id: 'b:nan-traveled',
      kind: 'bottle' as const,
      originPos: { ts0: 0, s: 10, u: 0, h: 0 },
      pos: { ts0: 0, s: 10, u: 0, h: 0 },
      phrase: DEFAULT_CAIRN_PHRASE,
      state: 'drifting' as const,
      traveledM: Number.NaN,
      author: 'local',
      createdSimS: 0,
      lastSimS: 0,
      seq: 99,
    };
    expect(stepRiverBottle(nanBottle, testRing(C), shallowWater, TICK_S)).toBe(true);
    expect(nanBottle.traveledM).toBe(0);
    expect(nanBottle.state).toBe('beached');
  });

  it("enforces O'Neill Option B (3L+3W) glass-bay exclusion & bottle beaching, airless vacuum chime silence, overflow-safe wrapping, throwing providers & NaN cooldown guards", () => {
    const largeC = 20_000 * CIRC_QUANTUM_M;
    const base = testRing(largeC);
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      bands: undefined,
    };
    const oneillOptionA = {
      ...base,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
      bands: 1,
    };

    // 1. Canonical Option B band-pair normalization & airless vacuum helper.
    expect(resolveArtifactOptionBBandPairs(base)).toBe(0);
    expect(resolveArtifactOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveArtifactOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveArtifactOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);
    expect(resolveArtifactOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveArtifactOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);
    expect(isArtifactRingVacuum(base)).toBe(false);
    expect(isArtifactRingVacuum({ atmosphere: { ...base.atmosphere, density: 0 } })).toBe(true);
    expect(isArtifactRingVacuum({ atmosphere: { ...base.atmosphere, density: Number.NaN } })).toBe(
      true,
    );

    // 2. Glass bay (p = 0.75) vs land strip (p = 0.25) + zero-alloc land snap.
    const periodM = oneillDefaulted.circumferenceM / 3;
    const glassAbsS = periodM * 0.75;
    const landAbsS = periodM * 0.25;
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS - Math.floor(glassAbsS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 0,
    };
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS - Math.floor(landAbsS / TILE_BASE_M) * TILE_BASE_M,
      u: 0,
      h: 0,
    };
    expect(isArtifactPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isArtifactPosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    expect(isArtifactPosOnOptionBWindow(oneillOptionA, glassPos)).toBe(false);

    const snapped: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(snapArtifactPosToLandStripInto(oneillDefaulted, glassPos, snapped)).toBe(true);
    expect(isArtifactPosOnOptionBWindow(oneillDefaulted, snapped)).toBe(false);
    expect(snapArtifactPosToLandStripInto(oneillDefaulted, landPos, snapped)).toBe(false);

    // 3. Rejects BOTH bottle & chime placement on Option B glass bays with 0 waterAt/featuresNear calls.
    const world = createWorld([PHYSICAL_ARTIFACTS_FLAG]);
    setRing(world, oneillDefaulted, { ...glassPos, h: 1.65 }, [0, 0]);
    let waterCalls = 0;
    let featureCalls = 0;
    setWorldWater(world, {
      waterAt() {
        waterCalls++;
        return { kind: 'none', surfaceM: 0, depthM: 0, flowS: 0, flowU: 0 };
      },
    });
    setWorldArtifactsFeatureSource(world, {
      featuresNear() {
        featureCalls++;
        return [];
      },
    });
    expect(placeWorldBottle(world, { pos: glassPos, phrase: DEFAULT_CAIRN_PHRASE }).reason).toBe(
      'out-of-bounds',
    );
    expect(
      placeWorldChime(world, { pos: glassPos, scale: 'pentatonic', material: 'brass' }).reason,
    ).toBe('out-of-bounds');
    expect(waterCalls).toBe(0);
    expect(featureCalls).toBe(0);

    // Chime succeeds on Option B solid land strip.
    teleport(world, { ...landPos, h: 1.65 }, [0, 0]);
    const onLand = placeWorldChime(world, {
      pos: landPos,
      scale: 'pentatonic',
      material: 'brass',
    });
    expect(onLand.ok).toBe(true);
    expect(waterCalls).toBe(1);
    expect(featureCalls).toBe(1);

    // 4. stepRiverBottle beaches bottles entering Option B glass bays with 0 waterAt calls & isolates throwing waterAt.
    let glassAdvectCalls = 0;
    const glassBottle = {
      id: 'b:glass',
      kind: 'bottle' as const,
      originPos: { ...glassPos },
      pos: { ...glassPos },
      phrase: DEFAULT_CAIRN_PHRASE,
      state: 'drifting' as const,
      traveledM: 0,
      author: ARTIFACT_AUTHOR_LOCAL,
      createdSimS: 0,
      lastSimS: 0,
      seq: 1,
    };
    expect(
      stepRiverBottle(
        glassBottle,
        oneillDefaulted,
        {
          waterAt() {
            glassAdvectCalls++;
            return { kind: 'river', surfaceM: 1, depthM: 2, flowS: 2, flowU: 0 };
          },
        },
        TICK_S,
      ),
    ).toBe(true);
    expect(glassBottle.state).toBe('beached');
    expect(glassAdvectCalls).toBe(0);

    const throwingBottle = {
      ...glassBottle,
      id: 'b:throw',
      pos: { ...landPos },
      state: 'drifting' as const,
    };
    expect(
      stepRiverBottle(
        throwingBottle,
        oneillDefaulted,
        {
          waterAt() {
            throw new Error('water boom');
          },
        },
        TICK_S,
      ),
    ).toBe(true);
    expect(throwingBottle.state).toBe('beached');

    // 5. Airless vacuum silences queryAudibleChimes; Option B glass-bay chimes filtered from queryVisible/queryAudibleChimes & rejected by importWorldArtifactSnapshot.
    const validSnap = exportWorldArtifactSnapshot(world);
    if (!validSnap) throw new Error('expected artifact snapshot');
    const tamperedGlassSnap = {
      ...validSnap,
      chimes: validSnap.chimes.map((c) => ({ ...c, pos: glassPos })),
    };
    expect(importWorldArtifactSnapshot(world, tamperedGlassSnap)).toBe(false);
    expect(listWorldArtifacts(world)).toHaveLength(1);

    const directLog = new RingArtifactLog(validSnap.ringKey);
    directLog.applyPlaceChime(landPos, 'dorian', 'glass', 100, oneillDefaulted.circumferenceM);
    directLog.applyPlaceChime(glassPos, 'lydian', 'brass', 100, oneillDefaulted.circumferenceM);
    expect(directLog.queryVisible(oneillDefaulted, glassPos, 100, 12)).toHaveLength(0);
    expect(directLog.queryAudibleChimes(oneillDefaulted, glassPos, 0)).toHaveLength(0);
    expect(directLog.queryAudibleChimes(oneillDefaulted, landPos, 0)).toHaveLength(1);
    const vacuumRing = {
      ...oneillDefaulted,
      atmosphere: { ...oneillDefaulted.atmosphere, density: 0 },
    };
    expect(directLog.queryAudibleChimes(vacuumRing, landPos, 0)).toHaveLength(0);

    // 6. Overflow-safe wrapping on huge safe-integer ts0 across wrapArtifactAbsS, normalise, queryVisible & queryAudibleChimes.
    const tilesPerRing = oneillDefaulted.circumferenceM / TILE_BASE_M;
    const hugeTs0Pos: RingPos = {
      ts0: landPos.ts0 + tilesPerRing * 1_000_000,
      s: landPos.s,
      u: 0,
      h: 0,
    };
    expect(wrapArtifactAbsS(hugeTs0Pos, oneillDefaulted.circumferenceM)).toBeCloseTo(landAbsS, 3);
    expect(normaliseArtifactPosSafe(hugeTs0Pos, oneillDefaulted.circumferenceM).ts0).toBe(
      landPos.ts0,
    );
    teleport(world, { ...hugeTs0Pos, h: 1.65 }, [0, 0]);
    expect(queryVisibleWorldArtifacts(world, 12)).toHaveLength(1);
    expect(queryAudibleWorldChimes(world)).toHaveLength(1);

    // 7. Throwing waterAt fails closed; throwing featureSource degrades safely; NaN tick with ignoreCooldown does NOT poison cooldown.
    setWorldWater(world, {
      waterAt() {
        throw new Error('water provider boom');
      },
    });
    teleport(world, { ...landPos, h: 1.65 }, [0, 0]);
    expect(
      placeWorldBottle(world, {
        pos: { ...landPos, s: landPos.s + 1 },
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      }).reason,
    ).toBe('not-in-water');
    expect(
      placeWorldChime(world, {
        pos: { ...landPos, s: landPos.s + 1 },
        scale: 'dorian',
        material: 'glass',
        ignoreCooldown: true,
      }).reason,
    ).toBe('in-water');
    setWorldWater(world, null);
    setWorldArtifactsFeatureSource(world, {
      featuresNear() {
        throw new Error('worldgen boom');
      },
    });
    world.tick = Number.NaN;
    expect(
      placeWorldChime(world, {
        pos: { ...landPos, s: landPos.s + 1 },
        scale: 'dorian',
        material: 'glass',
        ignoreCooldown: true,
      }).ok,
    ).toBe(true);
    world.tick = 100;
    expect(
      placeWorldChime(world, {
        pos: { ...landPos, s: landPos.s + 2 },
        scale: 'dorian',
        material: 'glass',
      }).reason,
    ).toBe('cooldown');

    expect(
      validateChimePlacement(
        new RingArtifactLog('r:test'),
        { pos: landPos, scale: 'dorian', material: 'glass' },
        {
          spec: oneillDefaulted,
          playerPos: { ...landPos, h: 1.65 },
          tick: 1000,
          lastPlaceTick: Number.NaN,
        },
      ),
    ).toBe('cooldown');

    // 8. Nullish inputs are safely guarded without throwing.
    expect(computeArtifactPatina(null, 500)).toBe(0);
    expect(
      placeWorldBottle(world, null as unknown as Parameters<typeof placeWorldBottle>[1]).reason,
    ).toBe('invalid-phrase');
    expect(
      placeWorldChime(world, null as unknown as Parameters<typeof placeWorldChime>[1]).reason,
    ).toBe('invalid-scale');
    expect(
      replayArtifactOps('r:test', null as unknown as Parameters<typeof replayArtifactOps>[1], C)
        .count,
    ).toBe(0);
  });
});
