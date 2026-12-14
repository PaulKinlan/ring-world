// Tests first for `worldgen-migration-journeys` (#4946, design 58, idea G8): stages lie on the
// route in time order, `herdAt` agrees with the ecology functions, and every stage is on
// standable ground.
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { dcos, dsin, dsqrt } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import {
  classifySeasonQuarter,
  createEcologyMigrationFlow,
  sampleMigrationFlowInto,
} from '../ecology/migration.ts';
import { createSeasonForcing, deriveSeasonCycle, evalSeasonForcing } from '../ecology/season.ts';
import { makeNormPos, probeStandableAbs } from '../features/probe.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import {
  evalBaseHeightNormalisedTs,
  groundAndWaterAt,
  omittedOctaveBound,
} from '../terrain/layers.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import {
  herdAt,
  JOURNEY_START_SEARCH_M,
  JOURNEY_WITH_HERD_M,
  type Journey,
  journeyEcologyGrid,
  journeyStageAt,
  journeyYearAt,
  journeyYearStartS,
  migrationJourneys,
} from './index.ts';
import {
  beginJourneyTerrainSession,
  canSnapReachConsider,
  endJourneyTerrainSession,
  evalGroundAndWaterCached,
  probeStandablePosCached,
  snapGeomUpperBound,
} from './terrain-cache.ts';
import {
  EARLY_WATER_SENTINEL,
  evalBaseMaybeWaterWasm,
  evalBasePairWasm,
  getJourneyPairWasmBytes,
  getJourneyProbeWasmBytes,
  isJourneyWasmAvailable,
  setForceJourneyWasmFallback,
} from './wasm/runtime.ts';

registerAllWorldGenerators();

const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;
const RING_NAMES = ['amber-hollow', 'tavu-mirel', 'saffron-deep'];

const ctxCache = new Map<string, RingContext>();
function ctxFor(preset: string, name: string): RingContext {
  const key = `${preset}/${name}`;
  let ctx = ctxCache.get(key);
  if (!ctx) {
    const { spec } = ringSpecFromName(name, ALL_PRESETS[preset] as never) as { spec: RingSpec };
    ctx = ringContext(spec);
    ctxCache.set(key, ctx);
  }
  return ctx;
}

function distanceM(spec: RingSpec, a: RingPos, b: RingPos): number {
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  return Math.sqrt(ds * ds + du * du);
}

const cases: { preset: string; name: string }[] = [];
for (const preset of Object.keys(ALL_PRESETS)) {
  for (const name of RING_NAMES) cases.push({ preset, name });
}

// Year 3 of every ring, generated once for the whole file.
const yearThree = new Map<string, Journey[]>();
function journeysFor(preset: string, name: string): Journey[] {
  let journeys = yearThree.get(`${preset}/${name}`);
  if (!journeys) {
    journeys = migrationJourneys(ctxFor(preset, name), 3);
    yearThree.set(`${preset}/${name}`, journeys);
  }
  return journeys;
}

function everyJourney(fn: (j: Journey, ctx: RingContext, label: string) => void): number {
  let n = 0;
  for (const { preset, name } of cases) {
    const ctx = ctxFor(preset, name);
    for (const j of journeysFor(preset, name)) {
      fn(j, ctx, `${preset}/${name}/${j.id}`);
      n++;
    }
  }
  return n;
}

describe('migrationJourneys', () => {
  it('gives a ring one or two journeys a year, each of another lineage', () => {
    let withJourneys = 0;
    for (const { preset, name } of cases) {
      const journeys = journeysFor(preset, name);
      // Rings whose landing ground is far out at sea have none in reach; cylinders always do.
      if (preset in cylinderPresets) {
        expect(journeys.length, `${preset}/${name}`).toBeGreaterThanOrEqual(1);
      }
      expect(journeys.length).toBeLessThanOrEqual(2);
      expect(new Set(journeys.map((j) => j.speciesId)).size).toBe(journeys.length);
      expect(new Set(journeys.map((j) => j.id)).size).toBe(journeys.length);
      if (journeys.length > 0) withJourneys++;
    }
    const one = migrationJourneys(ctxFor('deepCylinder', 'tavu-mirel'), 3, { maxJourneys: 1 });
    expect(one).toEqual(journeysFor('deepCylinder', 'tavu-mirel').slice(0, 1));
    // Measured: 22 of 27 (five landing grounds are more than 40 km out at sea).
    expect(withJourneys).toBeGreaterThanOrEqual(20);
  });

  it('goes again next year: the same places, one year later', () => {
    const ctx = ctxFor('topopolis', 'amber-hollow');
    const a = migrationJourneys(ctx, 4);
    const b = migrationJourneys(ctx, 5);
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBe(a.length);
    a.forEach((j, k) => {
      const next = b[k] as Journey;
      expect(next.speciesId).toBe(j.speciesId);
      expect(next.id).not.toBe(j.id);
      expect(next.startS).toBeCloseTo(j.endS, 6);
      j.stages.forEach((stage, i) => {
        expect(next.stages[i]?.pos).toEqual(stage.pos);
        expect(next.stages[i]?.kind).toBe(stage.kind);
        expect(next.stages[i]?.startS).toBeCloseTo(stage.startS + j.periodS, 6);
      });
    });
  });

  it('is pure and deterministic: the same ring and year give the same journeys', () => {
    const { spec } = ringSpecFromName('saffron-deep', presets.bishop as never) as {
      spec: RingSpec;
    };
    const a = migrationJourneys(ringContext(spec), 7);
    const b = migrationJourneys(ringContext(spec), 7);
    expect(a.length).toBeGreaterThan(0);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    // Plain data: survives a structured clone (it crosses threads and is stored).
    expect(structuredClone(a)).toEqual(a);
    // And a JSON round trip, exactly: no -0, NaN or undefined anywhere.
    expect(JSON.parse(JSON.stringify(a))).toStrictEqual(a);
  });

  it('spans exactly its year, which starts when spring starts', () => {
    const n = everyJourney((j, ctx) => {
      const cycle = deriveSeasonCycle(ctx.spec);
      expect(j.periodS).toBe(cycle.periodGameS);
      expect(j.startS).toBeCloseTo(journeyYearStartS(ctx.spec, j.year), 6);
      expect(j.endS - j.startS).toBeCloseTo(j.periodS, 6);
      expect(journeyYearAt(ctx.spec, j.startS + 1)).toBe(j.year);
      expect(journeyYearAt(ctx.spec, j.endS - 1)).toBe(j.year);
      expect(journeyYearAt(ctx.spec, j.endS + 1)).toBe(j.year + 1);
      const f = evalSeasonForcing(cycle, j.startS + 1, 1, createSeasonForcing());
      expect(classifySeasonQuarter(f.phaseQ16)).toBe('spring-bloom');
    });
    expect(n).toBeGreaterThan(0);
  });

  it('puts the stages in time order, with gaps to travel in, first to last across the year', () => {
    everyJourney((j, _ctx, label) => {
      expect(j.stages.length, label).toBeGreaterThanOrEqual(4);
      expect(j.stages.length).toBeLessThanOrEqual(6);
      expect(j.stages[0]?.kind).toBe('wintering');
      expect(j.stages[0]?.startS).toBeCloseTo(j.startS, 6);
      expect(j.stages.at(-1)?.kind).toBe('winter-refuge');
      expect(j.stages.at(-1)?.endS).toBeCloseTo(j.endS, 6);
      expect(j.stages.filter((s) => s.kind === 'summer-grounds').length).toBe(1);
      let prevEnd = Number.NEGATIVE_INFINITY;
      j.stages.forEach((stage, i) => {
        expect(stage.index).toBe(i);
        expect(stage.endS).toBeGreaterThan(stage.startS);
        expect(stage.startS).toBeGreaterThan(prevEnd);
        expect(stage.province.length).toBeGreaterThan(0);
        prevEnd = stage.endS;
      });
    });
  });

  it('puts every stage on standable ground', () => {
    everyJourney((j, ctx, label) => {
      for (const stage of j.stages) {
        const probe = probeStandableAbs(ctx, absS(stage.pos), stage.pos.u);
        expect(probe, `${label} stage ${stage.index}`).not.toBeNull();
        expect(stage.pos.h).toBeCloseTo(probe?.pos.h ?? Number.NaN, 3);
      }
    });
  });

  it('keeps the herd at each stage for the whole of its window', () => {
    everyJourney((j, ctx) => {
      for (const stage of j.stages) {
        for (const share of [0, 0.5, 1]) {
          const t = stage.startS + (stage.endS - stage.startS) * share;
          const herd = herdAt(j, t);
          expect(distanceM(ctx.spec, herd.pos, stage.pos)).toBeLessThan(1);
          expect(herd.stageIndex).toBe(stage.index);
          expect(herd.spreadM).toBeLessThan(JOURNEY_WITH_HERD_M);
        }
        expect(journeyStageAt(j, (stage.startS + stage.endS) / 2)).toBe(stage.index);
      }
    });
  });

  it('moves the herd between stages without a jump, at a pace a walker can keep', () => {
    everyJourney((j, ctx, label) => {
      const steps = 400;
      const dt = (j.endS - j.startS) / steps;
      let prev = herdAt(j, j.startS).pos;
      let moved = 0;
      for (let k = 1; k <= steps; k++) {
        const herd = herdAt(j, j.startS + k * dt);
        const d = distanceM(ctx.spec, prev, herd.pos);
        // Walking pace: never faster than 2.5 m/s.
        expect(d / dt, label).toBeLessThanOrEqual(2.5);
        expect(herd.spreadM).toBeGreaterThan(0);
        expect(Math.abs(herd.pos.u)).toBeLessThanOrEqual(ctx.halfWidthM);
        moved += d;
        prev = herd.pos;
      }
      // Worth following: the herd goes somewhere.
      expect(moved, label).toBeGreaterThan(500);
      // Between stages the herd is on its way: no stage counts.
      const a = j.stages[0];
      const b = j.stages[1];
      if (a && b) expect(herdAt(j, (a.endS + b.startS) / 2).stageIndex).toBe(-1);
    });
  });

  it('holds the herd at the first stage before the year and at the last after it', () => {
    everyJourney((j, ctx) => {
      const first = j.stages[0] as Journey['stages'][number];
      const last = j.stages.at(-1) as Journey['stages'][number];
      expect(distanceM(ctx.spec, herdAt(j, j.startS - 1e6).pos, first.pos)).toBeLessThan(1);
      expect(distanceM(ctx.spec, herdAt(j, j.endS + 1e6).pos, last.pos)).toBeLessThan(1);
      expect(distanceM(ctx.spec, herdAt(j, Number.NaN).pos, first.pos)).toBeLessThan(1);
    });
  });

  it('agrees with the ecology functions: each leg travels with the seasonal flow', () => {
    const flow = createEcologyMigrationFlow();
    const forcing = createSeasonForcing();
    let legs = 0;
    let withFlow = 0;
    everyJourney((j, ctx) => {
      const grid = journeyEcologyGrid(ctx);
      expect(grid.foodWeb.species.some((s) => s.id === j.speciesId)).toBe(true);
      for (let i = 1; i < j.stages.length; i++) {
        const from = j.stages[i - 1] as Journey['stages'][number];
        const to = j.stages[i] as Journey['stages'][number];
        const ds = deltaPosS(from.pos, to.pos, ctx.spec.circumferenceM);
        const du = to.pos.u - from.pos.u;
        const len = Math.hypot(ds, du);
        if (len < 1) continue; // The herd stayed: nothing to compare.
        evalSeasonForcing(grid.season, (from.endS + to.startS) / 2, 1, forcing);
        sampleMigrationFlowInto(grid, absS(from.pos), from.pos.u, flow, {
          seasonForcing: forcing,
          habitat: 'land',
          ring: ctx.spec,
        });
        legs++;
        if ((ds * flow.dirS + du * flow.dirU) / len > 0) withFlow++;
      }
    });
    expect(legs).toBeGreaterThan(20);
    // Every leg that moves goes with the flow field at its own place and season.
    expect(withFlow).toBe(legs);
  });

  it('starts near the place asked for, the landing ground by default', () => {
    const reachM = (JOURNEY_START_SEARCH_M.at(-1) as number) + 1000;
    const ctx = ctxFor('bishop', 'saffron-deep');
    const origin: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const here = migrationJourneys(ctx, 1);
    expect(here.length).toBeGreaterThan(0);
    // Land is at hand on this ring: the first journey winters within a walk of the landing ground.
    expect(distanceM(ctx.spec, origin, here[0]?.stages[0]?.pos as RingPos)).toBeLessThan(4000);
    const far: RingPos = { ts0: 9000, s: 10, u: 40_000, h: 0 };
    const there = migrationJourneys(ctx, 1, { near: far });
    expect(there.length).toBeGreaterThan(0);
    for (const j of there) {
      expect(distanceM(ctx.spec, far, j.stages[0]?.pos as RingPos)).toBeLessThan(reachM);
    }
    expect(there[0]?.stages[0]?.pos).not.toEqual(here[0]?.stages[0]?.pos);
  });

  it('gives none on a ring nothing lives on, and throws on bad input', () => {
    const { spec } = ringSpecFromName('saffron-deep', presets.bishop as never) as {
      spec: RingSpec;
    };
    const wrecked = ringContext({ ...spec, condition: 'wrecked' });
    expect(migrationJourneys(wrecked, 0)).toEqual([]);
    expect(() => migrationJourneys(ringContext(spec), 0.5)).toThrow(RangeError);
    expect(() => migrationJourneys(null as never, 0)).toThrow(RangeError);
  });

  it("builds a ring's journeys within its budget", async () => {
    // Budget: 400 ms cold for one ring (an ecology grid of 4,096 cells and two journeys). Fails
    // only at ten times that (AGENTS.md rule 9); the measured number is printed and logged.
    const BUDGET_MS = 400;
    const { spec } = ringSpecFromName('low-kettle', presets.small as never) as { spec: RingSpec };
    const m = await measureBudget(
      () => {
        // A fresh ring context each time: nothing cached.
        migrationJourneys(ringContext(spec), 0);
      },
      { rounds: 3, warmups: 1, pauseMs: 5 },
    );
    console.log(
      `migrationJourneys: ${m.normalisedMs.toFixed(1)} ms (raw ${m.ms.toFixed(1)} ms; budget ${BUDGET_MS} ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10);
  });

  it('matches probeStandableAbs and groundAndWaterAt 0-ULP across block, tile, wrap seams, and custom generators', () => {
    const baseSmall = (
      ringSpecFromName('amber-hollow', presets.small as never) as { spec: RingSpec }
    ).spec;
    const baseOrbital = (
      ringSpecFromName('tavu-mirel', presets.orbital as never) as { spec: RingSpec }
    ).spec;
    const baseOneill = (
      ringSpecFromName('saffron-deep', cylinderPresets.islandThreeBanded as never) as {
        spec: RingSpec;
      }
    ).spec;
    const customIce: RingSpec = { ...baseSmall, generator: 'glacial-icecap' };

    for (const spec of [baseSmall, baseOrbital, baseOneill, customIce]) {
      const ctx = ringContext(spec);
      const C = spec.circumferenceM;
      const session = beginJourneyTerrainSession(ctx);
      const refWater = emptyWaterInfo();
      const gotWater = emptyWaterInfo();
      try {
        const anchors = [0, 63.75, 2047.75, 4095.75, C - 0.25, C * 0.25];
        const uList = [-ctx.halfWidthM + 120, -250, 0, 350, ctx.halfWidthM - 120];
        for (const a of anchors) {
          for (const ds of [-0.5, 0, 0.5]) {
            for (const u of uList) {
              const rawS = a + ds;
              const wrappedS = floorMod(rawS, C);
              const expectedProbe = probeStandableAbs(ctx, wrappedS, u)?.pos ?? null;
              const actualProbe = probeStandablePosCached(session, wrappedS, u);
              expect(actualProbe).toEqual(expectedProbe);

              const norm = makeNormPos(ctx, rawS, u, 0);
              const expectedGround = groundAndWaterAt(ctx, norm.ts0, norm.s, norm.u, refWater);
              const actualGround = evalGroundAndWaterCached(session, rawS, u, gotWater);
              if (Number.isNaN(expectedGround)) {
                expect(Number.isNaN(actualGround)).toBe(true);
              } else {
                expect(actualGround).toBe(expectedGround);
              }
              expect(gotWater.kind).toBe(refWater.kind);
              if (Number.isNaN(refWater.surfaceM)) {
                expect(Number.isNaN(gotWater.surfaceM)).toBe(true);
              } else {
                expect(gotWater.surfaceM).toBe(refWater.surfaceM);
              }
            }
          }
        }
      } finally {
        endJourneyTerrainSession(session);
      }
    }
  });

  it('isolates batched terrain sessions across ring switches and preserves triangle-inequality pruning bounds', () => {
    const smallCtx = ctxFor('small', 'amber-hollow');
    const orbitalCtx = ctxFor('orbital', 'saffron-deep');
    const cylCtx = ctxFor('islandThreeBanded', 'saffron-deep');

    const expectedSmall = JSON.stringify(migrationJourneys(ringContext(smallCtx.spec), 2));
    const expectedOrbital = JSON.stringify(migrationJourneys(ringContext(orbitalCtx.spec), 2));
    const expectedCyl = JSON.stringify(migrationJourneys(ringContext(cylCtx.spec), 2));
    // Interleave multiple disparate rings on the shared module CarveSet pool, then verify bit-exact parity.
    const gotOrbital = migrationJourneys(orbitalCtx, 2);
    const gotCyl = migrationJourneys(cylCtx, 2);
    const gotSmall = migrationJourneys(smallCtx, 2);
    expect(gotCyl.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(gotOrbital)).toBe(expectedOrbital);
    expect(JSON.stringify(gotCyl)).toBe(expectedCyl);
    expect(JSON.stringify(gotSmall)).toBe(expectedSmall);

    const bounds = {
      fromS: 1000,
      fromU: 0,
      dirS: 1,
      dirU: 0,
      dirNorm: 1,
      minLen: 3500,
      maxLen: 13_500,
      maxSafeU: 9900,
      minEarlierDist: 3000,
      minAlign: 0.2,
      earlierSpots: [{ s: 4000, u: 500 }],
    };
    // Too close to earlier stop even after +800 m snap radius -> safely prunable.
    expect(canSnapReachConsider(4200, 600, 800, bounds, dsqrt)).toBe(false);
    // Out of rim even with 800 m snap radius -> safely prunable.
    expect(canSnapReachConsider(10_000, 11_000, 800, bounds, dsqrt)).toBe(false);
    // Outside rim at center, but snap radius 800 m can still reach inside -> must NOT prune.
    expect(canSnapReachConsider(10_000, 10_400, 800, bounds, dsqrt)).toBe(true);
    // Valid forward corridor point -> must NOT prune.
    expect(canSnapReachConsider(11_000, 500, 800, bounds, dsqrt)).toBe(true);
  });

  it('matches journeys WASM probe/pair kernels 0-ULP with pure-TS reference and preserves branch-and-bound bounds', () => {
    const probeBytes = getJourneyProbeWasmBytes();
    const pairBytes = getJourneyPairWasmBytes();
    expect(probeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(pairBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(probeBytes)).toBe(true);
    expect(WebAssembly.validate(pairBytes)).toBe(true);
    expect(isJourneyWasmAvailable()).toBe(true);

    const outPair = new Float64Array(2);
    let nonNullProbeCount = 0;
    for (const preset of ['small', 'orbital', 'bishop'] as const) {
      const ctx = ctxFor(preset, 'amber-hollow');
      const b4 = omittedOctaveBound(ctx, TERRAIN_OCTAVES - 4, 0);
      const b6 = omittedOctaveBound(ctx, TERRAIN_OCTAVES - 6, 0);
      const thresh = ctx.waterLevelM + 0.08;
      for (let i = 0; i < 24; i++) {
        const ts0 = (i * 977) % ctx.tilesAround0;
        const s = (i * 13.75) % 64;
        const u = ((i % 7) - 3) * (ctx.halfWidthM * 0.28);
        const ref = evalBaseHeightNormalisedTs(ctx, ts0, s, u, TERRAIN_OCTAVES);
        const fullWasm = evalBaseMaybeWaterWasm(ctx, ts0, s, u, Number.NEGATIVE_INFINITY, -1, -1);
        if (fullWasm !== null) {
          nonNullProbeCount++;
          expect(Object.is(fullWasm, ref)).toBe(true);
        }

        const maybe = evalBaseMaybeWaterWasm(ctx, ts0, s, u, thresh, b4, b6);
        if (maybe !== null) {
          if (maybe <= EARLY_WATER_SENTINEL) {
            expect(ref).toBeLessThanOrEqual(thresh);
          } else {
            expect(Object.is(maybe, ref)).toBe(true);
          }
        }

        const nsPlus = s < 63 ? s + 0.5 : s;
        const nsMinus = s > 1 ? s - 0.5 : s;
        const refP = evalBaseHeightNormalisedTs(ctx, ts0, nsPlus, u, TERRAIN_OCTAVES);
        const refM = evalBaseHeightNormalisedTs(ctx, ts0, nsMinus, u, TERRAIN_OCTAVES);
        if (evalBasePairWasm(ctx, ts0, nsPlus, u, ts0, nsMinus, u, outPair)) {
          expect(Object.is(outPair[0], refP)).toBe(true);
          expect(Object.is(outPair[1], refM)).toBe(true);
        }
      }
    }
    expect(nonNullProbeCount).toBeGreaterThan(20);

    // Out-of-range coordinates and terrainVersion=2 fall back cleanly to TS.
    const smallCtx = ctxFor('small', 'amber-hollow');
    expect(evalBaseMaybeWaterWasm(smallCtx, 1e14, 0, 0, -Infinity, -1, -1)).toBeNull();
    expect(evalBasePairWasm(smallCtx, 1e14, 0, 0, 0, 0, 0, outPair)).toBe(false);
    const v2Ctx = ringContext({ ...smallCtx.spec, terrainVersion: 2 });
    expect(evalBaseMaybeWaterWasm(v2Ctx, 0, 0, 0, -Infinity, -1, -1)).toBeNull();
    expect(migrationJourneys(v2Ctx, 1).length).toBeGreaterThanOrEqual(1);

    // Toggle WASM vs forced pure-TS fallback cleanly and check identical deterministic JSON output.
    const wasmSmall = JSON.stringify(migrationJourneys(ctxFor('small', 'tavu-mirel'), 2));
    const wasmCyl = JSON.stringify(migrationJourneys(ctxFor('deepCylinder', 'saffron-deep'), 1));
    try {
      setForceJourneyWasmFallback(true);
      expect(JSON.stringify(migrationJourneys(ctxFor('small', 'tavu-mirel'), 2))).toBe(wasmSmall);
      expect(JSON.stringify(migrationJourneys(ctxFor('deepCylinder', 'saffron-deep'), 1))).toBe(
        wasmCyl,
      );
    } finally {
      setForceJourneyWasmFallback(false);
    }

    // Brute-force check that `snapGeomUpperBound` never underestimates any valid point in disk.
    const legM = 12_000;
    const b = {
      fromS: 500,
      fromU: -200,
      dirS: 0.8,
      dirU: 0.6,
      dirNorm: 1,
      minLen: legM * 0.35,
      maxLen: legM * 1.35,
      maxSafeU: 10_000,
      minEarlierDist: legM * 0.3,
      minAlign: 0.2,
      earlierSpots: [{ s: 4000, u: 1200 }],
    };
    for (const [tx, tu, rad] of [
      [11_500, 6_800, 800],
      [9_000, 4_000, 150],
      [2_000, 800, 800],
    ] as const) {
      const ub = snapGeomUpperBound(tx, tu, rad, legM, b, dsqrt);
      for (const dr of [0, rad * 0.5, rad]) {
        for (let a = 0; a < 8; a++) {
          const ang = (a * Math.PI) / 4;
          const sx = tx + dcos(ang) * dr;
          const sy = tu + dsin(ang) * dr;
          if (Math.abs(sy) > b.maxSafeU) continue;
          const fdx = sx - b.fromS;
          const fdy = sy - b.fromU;
          const len = dsqrt(fdx * fdx + fdy * fdy);
          if (len < b.minLen || len > b.maxLen) continue;
          const align = (fdx * b.dirS + fdy * b.dirU) / len;
          if (align < b.minAlign) continue;
          const edx = sx - 4000;
          const edy = sy - 1200;
          if (dsqrt(edx * edx + edy * edy) < b.minEarlierDist) continue;
          const exactScore = 0.6 * align + 0.3 * (1 - Math.abs(len - legM) / legM);
          expect(ub).toBeGreaterThanOrEqual(exactScore);
        }
      }
    }
  });
});
