// Unit & 0-ULP TS/WASM parity tests for bounded terrestrial local ground gradients (#6522).
import { floorMod, type Ground, type RingPos, TILE_BASE_M, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { type FaunaCatalog, type FaunaSpecies, generateFaunaCatalog } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing, teleport } from '../core/world.ts';
import {
  clearGroundSlopeRange,
  isTerrestrialFaunaPlan,
  sampleTerrestrialGroundSlopeInto,
} from './ground-slope.ts';
import { createCreatureBuffer, createHerdBuffer, swapWithLastCreature } from './materialize.ts';
import { getFaunaState, SIM_FAUNA_FLAG, setFaunaGroundProvider, stepFauna } from './state.ts';
import {
  createFaunaGroundCache,
  stepCreaturesInPlace,
  stepCreaturesInPlaceTs,
} from './steering.ts';
import { FAUNA_MAX_GROUND_SLOPE, type FaunaCreatureBuffer } from './types.ts';
import { setFaunaWasmDisabledForTest } from './wasm/index.ts';
import { createFaunaWasmResidency, flushFaunaCreaturesIfResident } from './wasm-residency.ts';

function planarGround(gs: number, gu: number, baseH = 12, circM = 64 * 128): Ground {
  const halfC = circM * 0.5;
  return {
    heightAt(ts0: number, s: number, u: number): number {
      let absS = ts0 * TILE_BASE_M + s;
      absS = floorMod(absS, circM);
      if (absS > halfC) absS -= circM;
      return baseH + gs * absS + gu * u;
    },
    sweepCapsule: (from) => ({ pos: { ...from } }),
  };
}

function makeAllPlanCatalog(spec: ReturnType<typeof ringSpecFromName>['spec']): FaunaCatalog {
  const base = generateFaunaCatalog(spec);
  const plans: FaunaSpecies['bodyPlan'][] = [
    'grazer',
    'burrower',
    'shoaler',
    'glider',
    'construct',
  ];
  const tpl = base.species[0] as FaunaSpecies;
  return {
    ...base,
    species: plans.map((bodyPlan, idx) => ({
      ...tpl,
      id: idx,
      bodyPlan,
      cruiseSpeedMps: 2.5,
      bodyLengthM: 1.8,
      shoulderHeightM: 1.1,
    })),
  };
}

function expectF32BitExact(a: Float32Array | undefined, b: Float32Array | undefined, n: number) {
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  if (!a || !b) return;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  expect(Array.from(ua)).toEqual(Array.from(ub));
}

describe('sim/fauna bounded terrestrial ground gradient (#6522)', () => {
  it('samples exact 5° and 10° planar gradients, radially clamps cliffs, rejects nonfinite/water, and wraps seams', () => {
    expect(isTerrestrialFaunaPlan('grazer')).toBe(true);
    expect(isTerrestrialFaunaPlan('burrower')).toBe(true);
    expect(isTerrestrialFaunaPlan('construct')).toBe(true);
    expect(isTerrestrialFaunaPlan('glider')).toBe(false);
    expect(isTerrestrialFaunaPlan('shoaler')).toBe(false);

    const outS = new Float32Array(8);
    const outU = new Float32Array(8);
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const tilesSmall = tilesAround(0, small.circumferenceM);

    // 1. Exact 5° uphill +s and 10° cross-slope +u.
    const tan5 = Math.tan((5 * Math.PI) / 180);
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const g5 = planarGround(tan5, -tan10, 20, small.circumferenceM);
    const h0 = g5.heightAt(1, 10, 4);
    sampleTerrestrialGroundSlopeInto(g5, 1, 10, 4, h0, 0, tilesSmall, 1000, outS, outU, 0);
    expect(outS[0]).toBeCloseTo(tan5, 5);
    expect(outU[0]).toBeCloseTo(-tan10, 5);

    // 2. Steep cliff (> 45°): radially clamped to FAUNA_MAX_GROUND_SLOPE preserving direction (3:4 ratio).
    const cliff = planarGround(3.0, 4.0, 40, small.circumferenceM);
    const hCliff = cliff.heightAt(1, 10, 0);
    sampleTerrestrialGroundSlopeInto(cliff, 1, 10, 0, hCliff, 0, tilesSmall, 1000, outS, outU, 1);
    expect(Math.hypot(outS[1] as number, outU[1] as number)).toBeCloseTo(FAUNA_MAX_GROUND_SLOPE, 5);
    expect(outS[1]).toBeCloseTo(0.6, 5);
    expect(outU[1]).toBeCloseTo(0.8, 5);

    // 3. Nonfinite probe rejected -> flat (0, 0) fallback.
    outS[2] = 0.25;
    outU[2] = -0.25;
    const badGround: Ground = {
      heightAt: (ts0, s) => (s > 10.1 ? Number.NaN : 15 + ts0 * 0),
      sweepCapsule: (from) => ({ pos: { ...from } }),
    };
    sampleTerrestrialGroundSlopeInto(badGround, 1, 10, 0, 15, 0, tilesSmall, 1000, outS, outU, 2);
    expect(outS[2]).toBe(0);
    expect(outU[2]).toBe(0);

    // 4. Water-clamped shoreline (centerH <= waterLevelM) -> flat (0, 0).
    outS[3] = 0.2;
    outU[3] = 0.2;
    sampleTerrestrialGroundSlopeInto(g5, 1, 10, 4, 0, 0, tilesSmall, 1000, outS, outU, 3);
    expect(outS[3]).toBe(0);
    expect(outU[3]).toBe(0);

    // 5. Great Ring seam wrap: ts0 = tilesAround - 1, s = 63.75 -> +0.5 m probe crosses into ts0 = 0, s = 0.25.
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const tilesGreat = tilesAround(0, great.circumferenceM);
    const queriedTs0: number[] = [];
    const seamGround: Ground = {
      heightAt(ts0: number, s: number, u: number): number {
        queriedTs0.push(ts0);
        const relS = ts0 === 0 ? s : (ts0 - tilesGreat) * TILE_BASE_M + s;
        return 20 + tan10 * relS + tan5 * u;
      },
      sweepCapsule: (from) => ({ pos: { ...from } }),
    };
    const hSeam = seamGround.heightAt(tilesGreat - 1, 63.75, 0);
    sampleTerrestrialGroundSlopeInto(
      seamGround,
      tilesGreat - 1,
      63.75,
      0,
      hSeam,
      0,
      tilesGreat,
      1e6,
      outS,
      outU,
      4,
    );
    expect(queriedTs0).toContain(0);
    expect(outS[4]).toBeCloseTo(tan10, 5);
    expect(outU[4]).toBeCloseTo(tan5, 5);

    // 6. Rim boundary clamp: u near +maxU flips probe inward (-step) cleanly without exceeding maxU.
    const seenU: number[] = [];
    const rimGround: Ground = {
      heightAt(_ts0: number, s: number, u: number): number {
        seenU.push(u);
        return 20 + tan5 * s - tan10 * u;
      },
      sweepCapsule: (from) => ({ pos: { ...from } }),
    };
    const maxU = 100;
    const hRim = rimGround.heightAt(1, 10, 99.8);
    sampleTerrestrialGroundSlopeInto(
      rimGround,
      1,
      10,
      99.8,
      hRim,
      0,
      tilesSmall,
      maxU,
      outS,
      outU,
      5,
    );
    expect(Math.max(...seenU)).toBeLessThanOrEqual(maxU);
    expect(outS[5]).toBeCloseTo(tan5, 5);
    expect(outU[5]).toBeCloseTo(-tan10, 5);
  });

  it('maintains 0-ULP TS/WASM parity for terrestrial slopes, skips airborne/aquatic probes, and preserves legacy buffers', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const catalog = makeAllPlanCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const tan5 = Math.tan((5 * Math.PI) / 180);

    const seedState = (withSlopes: boolean) => {
      const base = createCreatureBuffer();
      const buf: FaunaCreatureBuffer = withSlopes
        ? base
        : {
            capacity: base.capacity,
            count: 5,
            ts0: base.ts0,
            s: base.s,
            u: base.u,
            h: base.h,
            velS: base.velS,
            velU: base.velU,
            velH: base.velH,
            yawRad: base.yawRad,
            gaitPhase: base.gaitPhase,
            speciesId: base.speciesId,
            behaviorId: base.behaviorId,
            herdIndex: base.herdIndex,
            seed: base.seed,
          };
      buf.count = 5;
      const herds = createHerdBuffer();
      herds.count = 5;
      for (let i = 0; i < 5; i++) {
        herds.anchorTs0[i] = 2;
        herds.anchorS[i] = 10 + i * 3;
        herds.anchorU[i] = (i - 2) * 4;
        herds.baseH[i] = 16;
        herds.speciesId[i] = i;
        herds.targetCount[i] = 1;
        herds.materialized[i] = 1;

        buf.ts0[i] = 2;
        buf.s[i] = 10 + i * 3;
        buf.u[i] = (i - 2) * 4;
        buf.h[i] = i === 3 ? 40 : i === 2 ? -2 : 16;
        buf.velS[i] = 2.0;
        buf.velU[i] = 0.5;
        buf.speciesId[i] = i;
        buf.herdIndex[i] = i;
        buf.seed[i] = 100 + i;
      }
      // Stamp unused tail slot sentinel to confirm zero tail clobber.
      if (buf.groundSlopeS && buf.groundSlopeU) {
        buf.groundSlopeS[10] = 0.77;
        buf.groundSlopeU[10] = -0.33;
      }
      return { buf, herds, cache: createFaunaGroundCache() };
    };

    const gBase = planarGround(tan10, tan5, 25, spec.circumferenceM);
    let wasmQueries = 0;
    let legacyQueries = 0;
    const wasmGround: Ground = {
      heightAt: (ts0, s, u) => {
        wasmQueries++;
        return gBase.heightAt(ts0, s, u);
      },
      sweepCapsule: gBase.sweepCapsule,
    };
    const legacyGround: Ground = {
      heightAt: (ts0, s, u) => {
        legacyQueries++;
        return gBase.heightAt(ts0, s, u);
      },
      sweepCapsule: gBase.sweepCapsule,
    };

    const w = seedState(true);
    const t = seedState(true);
    const legacy = seedState(false);
    const residency = createFaunaWasmResidency(true);
    const pPos: RingPos = { ts0: 2, s: 12, u: 0, h: 20 };

    for (let tick = 0; tick < 12; tick++) {
      stepCreaturesInPlace(
        w.buf,
        w.herds,
        catalog,
        pPos,
        0,
        0.7,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        0.05,
        wasmGround,
        w.cache,
        true,
        residency,
      );
      stepCreaturesInPlaceTs(
        t.buf,
        t.herds,
        catalog,
        pPos,
        0,
        0.7,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        0.05,
        gBase,
        t.cache,
        true,
      );
      stepCreaturesInPlace(
        legacy.buf,
        legacy.herds,
        catalog,
        pPos,
        0,
        0.7,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        0.05,
        legacyGround,
        legacy.cache,
        true,
      );
    }
    flushFaunaCreaturesIfResident(residency);

    expectF32BitExact(w.buf.groundSlopeS, t.buf.groundSlopeS, 5);
    expectF32BitExact(w.buf.groundSlopeU, t.buf.groundSlopeU, 5);
    // Terrestrial slots (0: grazer, 1: burrower, 4: construct) match plane gradient.
    for (const idx of [0, 1, 4]) {
      expect(w.buf.groundSlopeS?.[idx]).toBeCloseTo(tan10, 5);
      expect(w.buf.groundSlopeU?.[idx]).toBeCloseTo(tan5, 5);
    }
    // Aquatic (2: shoaler) and airborne (3: glider) stay strictly 0.
    for (const idx of [2, 3]) {
      expect(w.buf.groundSlopeS?.[idx]).toBe(0);
      expect(w.buf.groundSlopeU?.[idx]).toBe(0);
    }
    // Tail sentinel untouched.
    expect(w.buf.groundSlopeS?.[10]).toBeCloseTo(0.77, 5);
    expect(w.buf.groundSlopeU?.[10]).toBeCloseTo(-0.33, 5);
    // Legacy buffer without slope arrays performs strictly fewer probes (no slope probes).
    expect(legacyQueries).toBeLessThan(wasmQueries);

    // Swapping creature slots moves slope fields and clears vacated tail.
    swapWithLastCreature(w.buf, w.cache, 2, 4);
    expect(w.buf.groundSlopeS?.[2]).toBeCloseTo(tan10, 5);
    expect(w.buf.groundSlopeU?.[2]).toBeCloseTo(tan5, 5);
    expect(w.buf.groundSlopeS?.[4]).toBe(0);
    expect(w.buf.groundSlopeU?.[4]).toBe(0);

    // Null ground resets active slots to flat fallback (0, 0) in both WASM and TS.
    stepCreaturesInPlace(
      w.buf,
      w.herds,
      catalog,
      pPos,
      0,
      0.7,
      0,
      spec.widthM * 0.5,
      spec.circumferenceM,
      tilesCount,
      13,
      0.05,
      null,
      w.cache,
      true,
    );
    stepCreaturesInPlaceTs(
      t.buf,
      t.herds,
      catalog,
      pPos,
      0,
      0.7,
      0,
      spec.widthM * 0.5,
      spec.circumferenceM,
      tilesCount,
      13,
      0.05,
      null,
      t.cache,
      true,
    );
    expectF32BitExact(w.buf.groundSlopeS, t.buf.groundSlopeS, 5);
    expectF32BitExact(w.buf.groundSlopeU, t.buf.groundSlopeU, 5);
    for (let i = 0; i < 5; i++) {
      expect(w.buf.groundSlopeS?.[i]).toBe(0);
      expect(w.buf.groundSlopeU?.[i]).toBe(0);
    }
    clearGroundSlopeRange(w.buf, 0);
  });

  it('populates bounded terrestrial slopes on live world stepFauna identically in WASM and TS', () => {
    const spec = ringSpecFromName('verdant-halo', presets.small).spec;
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const ground = planarGround(tan10, -tan10 * 0.5, 25, spec.circumferenceM);

    const runWorld = (disableWasm: boolean) => {
      setFaunaWasmDisabledForTest(disableWasm);
      const w = createWorld([SIM_FAUNA_FLAG]);
      const pos: RingPos = { ts0: 20, s: 16, u: 0, h: 27 };
      setRing(w, spec, pos, [0, 0]);
      teleport(w, pos, [0, 0]);
      setFaunaGroundProvider(w, ground);
      for (let tick = 0; tick < 8; tick++) stepFauna(w, 0.05);
      return getFaunaState(w);
    };

    try {
      const wasmSnap = runWorld(false);
      const tsSnap = runWorld(true);
      expect(wasmSnap).not.toBeNull();
      expect(tsSnap).not.toBeNull();
      if (!wasmSnap || !tsSnap || !wasmSnap.catalog) return;
      expect(wasmSnap.creatureCount).toBeGreaterThan(0);
      expect(wasmSnap.creatureCount).toBe(tsSnap.creatureCount);
      expectF32BitExact(
        wasmSnap.creatures.groundSlopeS,
        tsSnap.creatures.groundSlopeS,
        wasmSnap.creatureCount,
      );
      expectF32BitExact(
        wasmSnap.creatures.groundSlopeU,
        tsSnap.creatures.groundSlopeU,
        wasmSnap.creatureCount,
      );
      let sawTerrestrial = false;
      for (let i = 0; i < wasmSnap.creatureCount; i++) {
        const sp = wasmSnap.catalog.species[wasmSnap.creatures.speciesId[i] as number];
        if (!sp) continue;
        const gs = wasmSnap.creatures.groundSlopeS?.[i] ?? 0;
        const gu = wasmSnap.creatures.groundSlopeU?.[i] ?? 0;
        expect(Number.isFinite(gs) && Number.isFinite(gu)).toBe(true);
        expect(Math.hypot(gs, gu)).toBeLessThanOrEqual(FAUNA_MAX_GROUND_SLOPE + 1e-5);
        if (isTerrestrialFaunaPlan(sp.bodyPlan)) {
          sawTerrestrial = true;
          expect(gs).toBeCloseTo(tan10, 4);
          expect(gu).toBeCloseTo(-tan10 * 0.5, 4);
        } else {
          expect(gs).toBe(0);
          expect(gu).toBe(0);
        }
      }
      expect(sawTerrestrial).toBe(true);
    } finally {
      setFaunaWasmDisabledForTest(false);
    }
  });
});
