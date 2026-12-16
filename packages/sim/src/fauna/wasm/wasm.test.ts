// Zero-ULP differential parity, WebAssembly module budget, deterministic trig, and Rule-9
// measureBudget tests for `packages/sim/src/fauna/wasm/` (no raw wall-clock timers).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod, type Ground, type RingPos, TILE_BASE_M, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { type FaunaCatalog, type FaunaSpecies, generateFaunaCatalog } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { faunaAtan2, faunaCos, faunaSin, faunaSinCos } from '../det-trig.ts';
import {
  createFaunaGroundCache,
  type FaunaGroundCache,
  stepCreaturesInPlace,
  stepCreaturesInPlaceTs,
} from '../steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from '../types.ts';
import { FAUNA_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeFaunaSteeringWasmInstance,
  FAUNA_STEERING_WASM_IDLE_MS,
  getFaunaSteeringWasmKernel,
  getFaunaSteeringWasmMemoryBytes,
  resetFaunaSteeringWasmCacheForTest,
  setFaunaWasmDisabledForTest,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeCreatureBuffer(): FaunaCreatureBuffer {
  return {
    capacity: FAUNA_MAX_CREATURES,
    count: 0,
    ts0: new Float64Array(FAUNA_MAX_CREATURES),
    s: new Float32Array(FAUNA_MAX_CREATURES),
    u: new Float64Array(FAUNA_MAX_CREATURES),
    h: new Float32Array(FAUNA_MAX_CREATURES),
    velS: new Float32Array(FAUNA_MAX_CREATURES),
    velU: new Float32Array(FAUNA_MAX_CREATURES),
    velH: new Float32Array(FAUNA_MAX_CREATURES),
    yawRad: new Float32Array(FAUNA_MAX_CREATURES),
    gaitPhase: new Float32Array(FAUNA_MAX_CREATURES),
    speciesId: new Uint16Array(FAUNA_MAX_CREATURES),
    behaviorId: new Uint8Array(FAUNA_MAX_CREATURES),
    herdIndex: new Uint16Array(FAUNA_MAX_CREATURES),
    seed: new Uint32Array(FAUNA_MAX_CREATURES),
  };
}

function cloneCreatureBuffer(src: FaunaCreatureBuffer): FaunaCreatureBuffer {
  const dst = makeCreatureBuffer();
  dst.count = src.count;
  dst.ts0.set(src.ts0);
  dst.s.set(src.s);
  dst.u.set(src.u);
  dst.h.set(src.h);
  dst.velS.set(src.velS);
  dst.velU.set(src.velU);
  dst.velH.set(src.velH);
  dst.yawRad.set(src.yawRad);
  dst.gaitPhase.set(src.gaitPhase);
  dst.speciesId.set(src.speciesId);
  dst.behaviorId.set(src.behaviorId);
  dst.herdIndex.set(src.herdIndex);
  dst.seed.set(src.seed);
  return dst;
}

function makeHerdBuffer(): ActiveHerdBuffer {
  return {
    count: 0,
    anchorTs0: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    anchorU: new Float64Array(FAUNA_MAX_ACTIVE_HERDS),
    baseH: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    headingRad: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    targetCount: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    speciesId: new Uint16Array(FAUNA_MAX_ACTIVE_HERDS),
    seed: new Uint32Array(FAUNA_MAX_ACTIVE_HERDS),
    materialized: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS),
    fleeTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
  };
}

function cloneHerdBuffer(src: ActiveHerdBuffer): ActiveHerdBuffer {
  const dst = makeHerdBuffer();
  dst.count = src.count;
  dst.anchorTs0.set(src.anchorTs0);
  dst.anchorS.set(src.anchorS);
  dst.anchorU.set(src.anchorU);
  dst.baseH.set(src.baseH);
  dst.headingRad.set(src.headingRad);
  dst.targetCount.set(src.targetCount);
  dst.speciesId.set(src.speciesId);
  dst.seed.set(src.seed);
  dst.materialized.set(src.materialized);
  dst.fleeTimerS.set(src.fleeTimerS);
  return dst;
}

function cloneCache(src: FaunaGroundCache): FaunaGroundCache {
  const dst = createFaunaGroundCache();
  dst.groundH.set(src.groundH);
  dst.lastSampleS.set(src.lastSampleS);
  dst.lastSampleU.set(src.lastSampleU);
  dst.hasGround.set(src.hasGround);
  return dst;
}

/** Strict IEEE-754 raw byte comparison (catches even 1-ULP or -0/+0 differences). */
function expectBitExactTypedArray(a: ArrayBufferView, b: ArrayBufferView, label: string): void {
  const ua = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const ub = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  expect(ua.byteLength, `${label} byteLength`).toBe(ub.byteLength);
  let diffs = 0;
  let firstDiff = -1;
  for (let i = 0; i < ua.byteLength; i++) {
    if (ua[i] !== ub[i]) {
      if (firstDiff < 0) firstDiff = i;
      diffs++;
    }
  }
  expect(diffs, `${label} raw IEEE-754 byte diffs (first at byte ${firstDiff})`).toBe(0);
}

function expectBuffersBitExact(
  wasmBuf: FaunaCreatureBuffer,
  tsBuf: FaunaCreatureBuffer,
  wasmCache: FaunaGroundCache,
  tsCache: FaunaGroundCache,
): void {
  expectBitExactTypedArray(wasmBuf.ts0, tsBuf.ts0, 'ts0');
  expectBitExactTypedArray(wasmBuf.s, tsBuf.s, 's');
  expectBitExactTypedArray(wasmBuf.u, tsBuf.u, 'u');
  expectBitExactTypedArray(wasmBuf.h, tsBuf.h, 'h');
  expectBitExactTypedArray(wasmBuf.velS, tsBuf.velS, 'velS');
  expectBitExactTypedArray(wasmBuf.velU, tsBuf.velU, 'velU');
  expectBitExactTypedArray(wasmBuf.velH, tsBuf.velH, 'velH');
  expectBitExactTypedArray(wasmBuf.yawRad, tsBuf.yawRad, 'yawRad');
  expectBitExactTypedArray(wasmBuf.gaitPhase, tsBuf.gaitPhase, 'gaitPhase');
  expectBitExactTypedArray(wasmBuf.behaviorId, tsBuf.behaviorId, 'behaviorId');
  expectBitExactTypedArray(wasmCache.groundH, tsCache.groundH, 'cache.groundH');
  expectBitExactTypedArray(wasmCache.lastSampleS, tsCache.lastSampleS, 'cache.lastSampleS');
  expectBitExactTypedArray(wasmCache.lastSampleU, tsCache.lastSampleU, 'cache.lastSampleU');
  expectBitExactTypedArray(wasmCache.hasGround, tsCache.hasGround, 'cache.hasGround');
}

function seedDenseFlocks(
  catalog: FaunaCatalog,
  circumferenceM: number,
  tilesCount: number,
  creatureCount: number,
): { creatures: FaunaCreatureBuffer; herds: ActiveHerdBuffer } {
  const creatures = makeCreatureBuffer();
  const herds = makeHerdBuffer();
  const hCount = Math.min(8, FAUNA_MAX_ACTIVE_HERDS);
  const spCount = Math.max(1, catalog.species.length);

  herds.count = hCount;
  for (let h = 0; h < hCount; h++) {
    const spId = h % spCount;
    herds.speciesId[h] = spId;
    // Pack 8 realistic flocks (~24 creatures/herd) inside +-120 m around the s = 0 seam.
    const anchorRelS = ((h % 4) - 2) * 35;
    const rawTs0 = Math.floor(anchorRelS / TILE_BASE_M);
    herds.anchorTs0[h] = floorMod(rawTs0, tilesCount);
    herds.anchorS[h] = Math.fround(floorMod(anchorRelS, TILE_BASE_M));
    herds.anchorU[h] = (Math.floor(h / 4) - 0.5) * 45;
    herds.baseH[h] = 18 + (h % 5) * 4;
    herds.headingRad[h] = ((h * 0.71) % 6.2) - 3.1;
    herds.fleeTimerS[h] = h === 3 ? 0.8 : 0;
  }

  creatures.count = creatureCount;
  let sRand = 0x9e3779b9;
  const nextRand = () => {
    sRand = (Math.imul(sRand ^ (sRand >>> 15), 0x85ebca6b) + 0xc2b2ae35) >>> 0;
    return sRand / 4294967296;
  };

  for (let i = 0; i < creatureCount; i++) {
    const h = i % hCount;
    // Last slot exercises invalid-species sentinel cleanly without crashing.
    const spId =
      i === creatureCount - 1 && creatureCount > 16 ? spCount + 5 : (herds.speciesId[h] ?? 0);
    const offsetS = (nextRand() - 0.5) * 36;
    const rawTs0 =
      (herds.anchorTs0[h] ?? 0) + Math.floor(((herds.anchorS[h] ?? 0) + offsetS) / TILE_BASE_M);
    creatures.ts0[i] = floorMod(rawTs0, tilesCount);
    creatures.s[i] = Math.fround(floorMod((herds.anchorS[h] ?? 0) + offsetS, TILE_BASE_M));
    creatures.u[i] = (herds.anchorU[h] ?? 0) + (nextRand() - 0.5) * 28;
    creatures.h[i] = (herds.baseH[h] ?? 18) + (nextRand() - 0.5) * 2;
    creatures.velS[i] = Math.fround((nextRand() - 0.5) * 8);
    creatures.velU[i] = Math.fround((nextRand() - 0.5) * 8);
    creatures.yawRad[i] = Math.fround((nextRand() - 0.5) * Math.PI * 2);
    creatures.gaitPhase[i] = Math.fround(nextRand() * Math.PI * 2);
    creatures.speciesId[i] = spId;
    creatures.herdIndex[i] = h;
    creatures.seed[i] = (i * 2654435761 + 17) >>> 0;
  }

  // Pack closely overlapping pair around seam ts0 = 0 / ts0 = tilesCount - 1 to stress separation + 3x3 wrap.
  if (creatureCount >= 4 && circumferenceM > TILE_BASE_M * 4) {
    creatures.ts0[0] = 0;
    creatures.s[0] = 0.25;
    creatures.u[0] = 1.0;
    creatures.speciesId[0] = 0;
    creatures.ts0[1] = tilesCount - 1;
    creatures.s[1] = 63.5;
    creatures.u[1] = 1.6;
    creatures.speciesId[1] = 0;
  }

  return { creatures, herds };
}

describe('sim/fauna/wasm steering kernel', () => {
  it('compiles synchronously with zero imports inside the 4,096 B limit and matches committed .wasm', () => {
    const committedWasm = new Uint8Array(readFileSync(join(wasmDir, 'fauna-kernel.wasm')));
    const b64Bytes = Uint8Array.from(Buffer.from(FAUNA_KERNEL_WASM_B64, 'base64'));
    expect(committedWasm.byteLength).toBeGreaterThan(200);
    expect(committedWasm.byteLength).toBeLessThanOrEqual(4096);
    expect(Array.from(b64Bytes)).toEqual(Array.from(committedWasm));
    expect(WebAssembly.validate(committedWasm)).toBe(true);
    const mod = new WebAssembly.Module(committedWasm);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const indexSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect(indexSrc).not.toMatch(/\batob\s*\(|\bBuffer\.from\s*\(/);
    const kernel = getFaunaSteeringWasmKernel();
    expect(kernel).not.toBeNull();
  });

  it('provides accurate deterministic trig matching IEEE-754 bounds and NaN/huge-angle guards', () => {
    let maxSinErr = 0;
    let maxCosErr = 0;
    for (let i = -2000; i <= 2000; i++) {
      const x = i * 0.0173;
      maxSinErr = Math.max(maxSinErr, Math.abs(faunaSin(x) - Math.sin(x)));
      maxCosErr = Math.max(maxCosErr, Math.abs(faunaCos(x) - Math.cos(x)));
    }
    expect(maxSinErr).toBeLessThan(2e-9);
    expect(maxCosErr).toBeLessThan(2e-9);

    let maxAtan2Err = 0;
    for (let i = 0; i < 720; i++) {
      const a = -Math.PI + (2 * Math.PI * i) / 720;
      const y = Math.sin(a) * (1 + (i % 7) * 0.3);
      const x = Math.cos(a) * (1 + (i % 5) * 0.3);
      maxAtan2Err = Math.max(maxAtan2Err, Math.abs(faunaAtan2(y, x) - Math.atan2(y, x)));
    }
    expect(maxAtan2Err).toBeLessThan(1e-10);
    expect(faunaAtan2(0, 0)).toBe(0);
    expect(faunaAtan2(Number.NaN, 1)).toBe(0);
    expect(faunaSin(Number.NaN)).toBe(0);
    expect(faunaCos(Number.POSITIVE_INFINITY)).toBe(0);
    expect(Math.abs(faunaSin(1e9) - Math.sin(1e9 % (2 * Math.PI)))).toBeLessThan(1e-7);
  });

  it('matches pure-TS stepCreaturesInPlace bit-exactly (0 ULP) across full 192-creature dense flocks & seam wrap', () => {
    const spec = ringSpecFromName('fauna-wasm-parity', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const { creatures: baseBuf, herds: baseHerds } = seedDenseFlocks(
      catalog,
      spec.circumferenceM,
      tilesCount,
      FAUNA_MAX_CREATURES,
    );

    const wasmBuf = cloneCreatureBuffer(baseBuf);
    const wasmHerds = cloneHerdBuffer(baseHerds);
    const wasmCache = createFaunaGroundCache();

    const tsBuf = cloneCreatureBuffer(baseBuf);
    const tsHerds = cloneHerdBuffer(baseHerds);
    const tsCache = cloneCache(wasmCache);

    const playerPos: RingPos = { ts0: 0, s: 0.5, u: 1.2, h: 20 };

    // Run 24 ticks exercising calm curious approach, startled scatter, and nocturnal roosting.
    for (let tick = 0; tick < 24; tick++) {
      const speed = tick < 8 ? 0.4 : tick < 16 ? 5.2 : 1.0;
      const sunDot = tick < 12 ? 0.6 : -0.4;
      stepCreaturesInPlace(
        wasmBuf,
        wasmHerds,
        catalog,
        playerPos,
        speed,
        sunDot,
        10,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        1 / 60,
        null,
        wasmCache,
      );
      stepCreaturesInPlaceTs(
        tsBuf,
        tsHerds,
        catalog,
        playerPos,
        speed,
        sunDot,
        10,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        1 / 60,
        null,
        tsCache,
      );
    }

    expectBuffersBitExact(wasmBuf, tsBuf, wasmCache, tsCache);
  });

  it('matches pure-TS bit-exactly (0 ULP) with live Ground provider, NaN ground samples, all 5 body plans, curSpd<=1e-4, and partial slice n<192', () => {
    const spec = ringSpecFromName('fauna-wasm-plans', presets.small).spec;
    const baseCatalog = generateFaunaCatalog(spec);
    const plans: FaunaSpecies['bodyPlan'][] = [
      'grazer',
      'burrower',
      'shoaler',
      'glider',
      'construct',
    ];
    const cycles: FaunaSpecies['activityCycle'][] = ['diurnal', 'nocturnal', 'crepuscular'];
    const template = baseCatalog.species[0] as FaunaSpecies;
    const catalog: FaunaCatalog = {
      ...baseCatalog,
      species: plans.map((bodyPlan, idx) => ({
        ...template,
        id: idx,
        bodyPlan,
        activityCycle: cycles[idx % cycles.length] as FaunaSpecies['activityCycle'],
        cruiseSpeedMps: 2.2 + idx * 0.8,
        bodyLengthM: 1.1 + idx * 0.5,
        shoulderHeightM: 0.4 + idx * 0.3,
      })),
    };

    const tilesCount = tilesAround(0, spec.circumferenceM);
    const activeN = 65; // Odd count < 192: exercises partial slice preservation & odd SIMD tail!
    const { creatures: baseBuf, herds: baseHerds } = seedDenseFlocks(
      catalog,
      spec.circumferenceM,
      tilesCount,
      activeN,
    );

    // Stamp sentinels in unused tail slots [activeN .. 191] to prove WASM never clobbers them.
    for (let i = activeN; i < FAUNA_MAX_CREATURES; i++) {
      baseBuf.ts0[i] = 777 + i;
      baseBuf.s[i] = Math.fround(13.25);
      baseBuf.u[i] = -99.5;
      baseBuf.h[i] = Math.fround(42.5);
      baseBuf.velS[i] = Math.fround(1.25);
      baseBuf.velU[i] = Math.fround(-2.5);
      baseBuf.yawRad[i] = Math.fround(0.75);
      baseBuf.behaviorId[i] = 9;
    }

    // Exercise curSpd <= 1e-4 standing-still trig fallback, NaN h, ±maxU bounce, and herdIndex >= count.
    baseBuf.velS[2] = 0;
    baseBuf.velU[2] = 0;
    baseBuf.yawRad[2] = Math.fround(1.2345);
    baseBuf.h[3] = Number.NaN;
    baseBuf.u[4] = spec.widthM * 0.5 + 50;
    baseBuf.velU[4] = Math.fround(4.0);
    baseBuf.u[5] = -(spec.widthM * 0.5 + 50);
    baseBuf.velU[5] = Math.fround(-4.0);
    baseBuf.herdIndex[6] = 99;
    baseBuf.ts0[7] = tilesCount - 1;
    baseBuf.s[7] = Math.fround(63.9999);
    baseBuf.velS[7] = Math.fround(5.0);

    const synthGround = {
      heightAt(ts0: number, s: number, u: number): number {
        // Return NaN periodically to verify cache retention parity.
        if ((Math.floor(ts0 + s) & 7) === 3) return Number.NaN;
        return 12 + Math.sin(ts0 * 0.13 + s * 0.07) * 6 + Math.cos(u * 0.03) * 3;
      },
      sweepCapsule: () => ({
        hit: false,
        fraction: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        normal: [0, 0, 1],
        surface: 'terrain',
      }),
    } as unknown as Ground;

    const wasmBuf = cloneCreatureBuffer(baseBuf);
    const wasmHerds = cloneHerdBuffer(baseHerds);
    const wasmCache = createFaunaGroundCache();

    const tsBuf = cloneCreatureBuffer(baseBuf);
    const tsHerds = cloneHerdBuffer(baseHerds);
    const tsCache = cloneCache(wasmCache);

    const disabledBuf = cloneCreatureBuffer(baseBuf);
    const disabledHerds = cloneHerdBuffer(baseHerds);
    const disabledCache = cloneCache(wasmCache);

    const playerPos: RingPos = { ts0: 0, s: 1.5, u: 0.8, h: 20 };

    try {
      for (let tick = 0; tick < 18; tick++) {
        const speed = tick < 6 ? 0.5 : tick < 12 ? 4.8 : 1.6;
        const sunDot = tick < 9 ? 0.7 : -0.3;
        const waterLevel = tick === 17 ? Number.NaN : 14;
        setFaunaWasmDisabledForTest(false);
        stepCreaturesInPlace(
          wasmBuf,
          wasmHerds,
          catalog,
          playerPos,
          speed,
          sunDot,
          waterLevel,
          spec.widthM * 0.5,
          spec.circumferenceM,
          tilesCount,
          tick,
          1 / 60,
          synthGround,
          wasmCache,
        );
        stepCreaturesInPlaceTs(
          tsBuf,
          tsHerds,
          catalog,
          playerPos,
          speed,
          sunDot,
          waterLevel,
          spec.widthM * 0.5,
          spec.circumferenceM,
          tilesCount,
          tick,
          1 / 60,
          synthGround,
          tsCache,
        );
        setFaunaWasmDisabledForTest(true);
        stepCreaturesInPlace(
          disabledBuf,
          disabledHerds,
          catalog,
          playerPos,
          speed,
          sunDot,
          waterLevel,
          spec.widthM * 0.5,
          spec.circumferenceM,
          tilesCount,
          tick,
          1 / 60,
          synthGround,
          disabledCache,
        );
      }
    } finally {
      setFaunaWasmDisabledForTest(false);
    }

    expectBuffersBitExact(wasmBuf, tsBuf, wasmCache, tsCache);
    expectBuffersBitExact(disabledBuf, tsBuf, disabledCache, tsCache);

    // Confirm tail slots [activeN .. 191] are untouched.
    for (let i = activeN; i < FAUNA_MAX_CREATURES; i++) {
      expect(wasmBuf.ts0[i]).toBe(777 + i);
      expect(wasmBuf.behaviorId[i]).toBe(9);
    }
  });

  it('meets the 0.40 ms real 192-creature tick budget cleanly via measureBudget (Rule 9 10x limit = 4.0 ms)', async () => {
    const spec = ringSpecFromName('fauna-wasm-bench', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const { creatures: baseBuf, herds: baseHerds } = seedDenseFlocks(
      catalog,
      spec.circumferenceM,
      tilesCount,
      FAUNA_MAX_CREATURES,
    );

    const wasmBuf = cloneCreatureBuffer(baseBuf);
    const wasmHerds = cloneHerdBuffer(baseHerds);
    const wasmCache = createFaunaGroundCache();

    const tsBuf = cloneCreatureBuffer(baseBuf);
    const tsHerds = cloneHerdBuffer(baseHerds);
    const tsCache = createFaunaGroundCache();

    const playerPos: RingPos = { ts0: 0, s: 8, u: 0, h: 20 };
    const halfW = spec.widthM * 0.5;
    const iters = 160;

    let tickW = 0;
    const mWasm = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          stepCreaturesInPlace(
            wasmBuf,
            wasmHerds,
            catalog,
            playerPos,
            1.8,
            0.5,
            10,
            halfW,
            spec.circumferenceM,
            tilesCount,
            tickW++,
            1 / 60,
            null,
            wasmCache,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    let tickT = 0;
    const mTs = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          stepCreaturesInPlaceTs(
            tsBuf,
            tsHerds,
            catalog,
            playerPos,
            1.8,
            0.5,
            10,
            halfW,
            spec.circumferenceM,
            tilesCount,
            tickT++,
            1 / 60,
            null,
            tsCache,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    const perTickWasmMs = mWasm.normalisedMs / iters;
    const perTickTsMs = mTs.normalisedMs / iters;
    const speedup = perTickTsMs / Math.max(1e-6, perTickWasmMs);
    console.info(
      `[sim-fauna-wasm] stepCreatures(192): wasm=${perTickWasmMs.toFixed(4)} ms/tick vs ts=${perTickTsMs.toFixed(4)} ms/tick (${speedup.toFixed(2)}x, factor=${mWasm.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.40 ms/tick (Rule 9: CI limit is strictly 10x = 4.0 ms).
    expect(perTickWasmMs).toBeLessThan(4.0);
  });

  it('keeps stationary creature ground caches invariant under 150 m/s player motion at 0-ULP WASM/TS parity', () => {
    const spec = ringSpecFromName('fauna-wasm-moving-player', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const activeN = 32;
    const { creatures: baseBuf, herds: baseHerds } = seedDenseFlocks(
      catalog,
      spec.circumferenceM,
      tilesCount,
      activeN,
    );
    for (let i = 0; i < activeN; i++) {
      baseBuf.velS[i] = 0;
      baseBuf.velU[i] = 0;
      baseBuf.ts0[i] = 20;
      baseBuf.s[i] = Math.fround(16 + (i % 8));
      baseBuf.u[i] = (Math.floor(i / 8) - 2) * 4;
      baseHerds.anchorTs0[baseBuf.herdIndex[i] as number] = 20;
      baseHerds.anchorS[baseBuf.herdIndex[i] as number] = Math.fround(baseBuf.s[i] as number);
      baseHerds.anchorU[baseBuf.herdIndex[i] as number] = baseBuf.u[i] as number;
    }

    let wasmHeightCalls = 0;
    const countedGround: Ground = {
      heightAt: (ts0: number, s: number, u: number) => {
        wasmHeightCalls++;
        return 14 + Math.sin(ts0 * 0.1 + s * 0.05) * 2 + Math.cos(u * 0.04);
      },
      sweepCapsule: () => ({
        hit: false,
        fraction: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 14 },
        normal: [0, 0, 1],
        surface: 'terrain',
      }),
    } as unknown as Ground;
    const tsGround: Ground = {
      ...countedGround,
      heightAt: (ts0: number, s: number, u: number) =>
        14 + Math.sin(ts0 * 0.1 + s * 0.05) * 2 + Math.cos(u * 0.04),
    };

    const wasmBuf = cloneCreatureBuffer(baseBuf);
    const wasmHerds = cloneHerdBuffer(baseHerds);
    const wasmCache = createFaunaGroundCache();
    const tsBuf = cloneCreatureBuffer(baseBuf);
    const tsHerds = cloneHerdBuffer(baseHerds);
    const tsCache = cloneCache(wasmCache);

    for (let tick = 0; tick < 20; tick++) {
      // Player flies far overhead at 150 m/s (+2.5 m/tick) without startling stationary ground creatures.
      const pPos: RingPos = { ts0: 19, s: (tick * 2.5) % TILE_BASE_M, u: 120, h: 80 };
      stepCreaturesInPlace(
        wasmBuf,
        wasmHerds,
        catalog,
        pPos,
        150,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        1 / 60,
        countedGround,
        wasmCache,
      );
      stepCreaturesInPlaceTs(
        tsBuf,
        tsHerds,
        catalog,
        pPos,
        150,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        tick,
        1 / 60,
        tsGround,
        tsCache,
      );
    }

    expectBuffersBitExact(wasmBuf, tsBuf, wasmCache, tsCache);
    // Initial sample for each of 32 slots + occasional creature drift > 0.8 m; never 20 * 32 = 640 probes.
    expect(wasmHeightCalls).toBeLessThan(activeN * 4);
  });

  it('enforces Fixed-Width v128 SIMD only (zero Relaxed SIMD, bounded 1/1 static memory) and 0-ULP faunaSinCos + boundary wrap parity', () => {
    const watCode = readFileSync(join(wasmDir, 'fauna-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    // Strict determinism policy: Relaxed SIMD is banned in @arcward/sim.
    expect(watCode).not.toMatch(/\brelaxed_/i);
    expect(watCode).toContain('(memory (export "mem") 1 1)');
    expect(watCode).not.toContain('memory.grow');

    // faunaSinCos matches (faunaSin, faunaCos) to 0-ULP across edges and sweeps.
    const scOut = new Float64Array(2);
    const edgeAngles = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -0,
      0,
      -Math.PI,
      -Math.PI * 0.5,
      Math.PI * 0.5,
      Math.PI,
      1e8 + 0.12345,
      -1e8 - 0.98765,
    ];
    for (let k = -200; k <= 200; k++) {
      edgeAngles.push(k * 0.1732050807568877);
    }
    const scratch = new Float64Array(2);
    const scBits = new BigUint64Array(scOut.buffer);
    const refBits = new BigUint64Array(scratch.buffer);
    for (const a of edgeAngles) {
      faunaSinCos(a, scOut);
      scratch[0] = faunaSin(a);
      scratch[1] = faunaCos(a);
      expect(scBits[0]).toBe(refBits[0]);
      expect(scBits[1]).toBe(refBits[1]);
    }

    // Explicit 32 m grid edge-column wrap test (cgx in {0, 1, 14, 15}) verifying both interior
    // row-coalesced SIMD path and boundary-wrap dx loop stay 0-ULP vs pure-TS fallback.
    const spec = ringSpecFromName('fauna-row-wrap-parity', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const playerPos: RingPos = { ts0: 64, s: 16, u: 0, h: 12 };
    const edgeRelS = [
      -400 + 2,
      -400 + 34,
      -400 + 14 * 32 + 5,
      -400 + 15 * 32 + 28,
      -400 + 16 * 32 + 1,
    ];
    const bufWasm = makeCreatureBuffer();
    const herdsWasm = makeHerdBuffer();
    herdsWasm.count = 4;
    for (let h = 0; h < 4; h++) {
      herdsWasm.anchorTs0[h] = 64;
      herdsWasm.anchorS[h] = 16;
      herdsWasm.anchorU[h] = 0;
      herdsWasm.baseH[h] = 12;
      herdsWasm.speciesId[h] = h % catalog.species.length;
    }
    bufWasm.count = 60;
    for (let i = 0; i < 60; i++) {
      const baseRel = edgeRelS[i % edgeRelS.length] as number;
      const absS = playerPos.ts0 * TILE_BASE_M + playerPos.s + baseRel + ((i % 7) - 3) * 1.1;
      const ts0 = floorMod(Math.floor(absS / TILE_BASE_M), tilesCount);
      bufWasm.ts0[i] = ts0;
      bufWasm.s[i] = Math.fround(absS - Math.floor(absS / TILE_BASE_M) * TILE_BASE_M);
      bufWasm.u[i] = ((i % 5) - 2) * 14 + (i % 3) * 1.5;
      bufWasm.h[i] = 12;
      bufWasm.velS[i] = (i % 5) - 2;
      bufWasm.velU[i] = ((i + 2) % 5) - 2;
      bufWasm.speciesId[i] = i % 3;
      bufWasm.herdIndex[i] = i % 4;
      bufWasm.seed[i] = (i + 1) * 0x9e3779b9;
    }
    const bufFallback = cloneCreatureBuffer(bufWasm);
    const herdsFallback = cloneHerdBuffer(herdsWasm);
    const cacheWasm = createFaunaGroundCache();
    const cacheFallback = createFaunaGroundCache();

    for (let step = 0; step < 10; step++) {
      stepCreaturesInPlace(
        bufWasm,
        herdsWasm,
        catalog,
        playerPos,
        0.5,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        step,
        1 / 60,
        null,
        cacheWasm,
      );
    }
    setFaunaWasmDisabledForTest(true);
    try {
      for (let step = 0; step < 10; step++) {
        stepCreaturesInPlace(
          bufFallback,
          herdsFallback,
          catalog,
          playerPos,
          0.5,
          0.5,
          0,
          spec.widthM * 0.5,
          spec.circumferenceM,
          tilesCount,
          step,
          1 / 60,
          null,
          cacheFallback,
        );
      }
    } finally {
      setFaunaWasmDisabledForTest(false);
    }
    expectBuffersBitExact(bufWasm, bufFallback, cacheWasm, cacheFallback);
  });

  it('maintains 0-ULP parity across partial-slice creature counts (n=16, 48, 96, 192) and changing counts', () => {
    const spec = ringSpecFromName('fauna-partial-slice-parity', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const playerPos: RingPos = { ts0: 32, s: 24, u: 0, h: 10 };
    const { creatures: baseBuf, herds: baseHerds } = seedDenseFlocks(
      catalog,
      spec.circumferenceM,
      tilesCount,
      FAUNA_MAX_CREATURES,
    );

    const bufWasm = cloneCreatureBuffer(baseBuf);
    const herdsWasm = cloneHerdBuffer(baseHerds);
    const cacheWasm = createFaunaGroundCache();
    const bufTs = cloneCreatureBuffer(baseBuf);
    const herdsTs = cloneHerdBuffer(baseHerds);
    const cacheTs = createFaunaGroundCache();

    const sizes = [16, 48, 96, 32, 192, 64];
    for (let sIdx = 0; sIdx < sizes.length; sIdx++) {
      const n = sizes[sIdx] as number;
      const hCount = Math.min(baseHerds.count, Math.max(4, Math.ceil(n / 4)));
      bufWasm.count = n;
      bufTs.count = n;
      herdsWasm.count = hCount;
      herdsTs.count = hCount;
      for (let i = 0; i < n; i++) {
        const hi = (bufWasm.herdIndex[i] as number) % hCount;
        bufWasm.herdIndex[i] = hi;
        bufTs.herdIndex[i] = hi;
      }
      for (let step = 0; step < 3; step++) {
        stepCreaturesInPlace(
          bufWasm,
          herdsWasm,
          catalog,
          playerPos,
          1.0,
          0.6,
          0,
          spec.widthM * 0.5,
          spec.circumferenceM,
          tilesCount,
          sIdx * 10 + step,
          1 / 60,
          null,
          cacheWasm,
        );
        stepCreaturesInPlaceTs(
          bufTs,
          herdsTs,
          catalog,
          playerPos,
          1.0,
          0.6,
          0,
          spec.widthM * 0.5,
          spec.circumferenceM,
          tilesCount,
          sIdx * 10 + step,
          1 / 60,
          null,
          cacheTs,
        );
      }
    }
    expectBuffersBitExact(bufWasm, bufTs, cacheWasm, cacheTs);
  });

  it('disposes live WASM memory after 1000 ms idle, retains compiled Module, and keeps 0-ULP parity on resume', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('fauna-steering-idle-dispose', presets.small).spec;
    const catalog = generateFaunaCatalog(spec);
    const tilesCount = tilesAround(0, spec.circumferenceM);
    const { creatures: baseBuf, herds: baseHerds } = seedDenseFlocks(
      catalog,
      spec.circumferenceM,
      tilesCount,
      32,
    );
    const wasmBuf = cloneCreatureBuffer(baseBuf);
    const wasmHerds = cloneHerdBuffer(baseHerds);
    const wasmCache = createFaunaGroundCache();
    const tsBuf = cloneCreatureBuffer(baseBuf);
    const tsHerds = cloneHerdBuffer(baseHerds);
    const tsCache = createFaunaGroundCache();
    const playerPos: RingPos = { ts0: 10, s: 12, u: 0, h: 10 };

    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetFaunaSteeringWasmCacheForTest();
      expect(getFaunaSteeringWasmMemoryBytes()).toBe(0);

      stepCreaturesInPlace(
        wasmBuf,
        wasmHerds,
        catalog,
        playerPos,
        1.2,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        1,
        1 / 60,
        null,
        wasmCache,
      );
      stepCreaturesInPlaceTs(
        tsBuf,
        tsHerds,
        catalog,
        playerPos,
        1.2,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        1,
        1 / 60,
        null,
        tsCache,
      );
      expect(getFaunaSteeringWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(FAUNA_STEERING_WASM_IDLE_MS - 1);
      expect(getFaunaSteeringWasmMemoryBytes()).toBeGreaterThan(0);
      vi.advanceTimersByTime(2);
      expect(getFaunaSteeringWasmMemoryBytes()).toBe(0);

      stepCreaturesInPlace(
        wasmBuf,
        wasmHerds,
        catalog,
        playerPos,
        1.2,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        2,
        1 / 60,
        null,
        wasmCache,
      );
      stepCreaturesInPlaceTs(
        tsBuf,
        tsHerds,
        catalog,
        playerPos,
        1.2,
        0.5,
        0,
        spec.widthM * 0.5,
        spec.circumferenceM,
        tilesCount,
        2,
        1 / 60,
        null,
        tsCache,
      );
      expect(getFaunaSteeringWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expectBuffersBitExact(wasmBuf, tsBuf, wasmCache, tsCache);

      disposeFaunaSteeringWasmInstance();
      expect(getFaunaSteeringWasmMemoryBytes()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      modSpy.mockRestore();
      vi.useRealTimers();
      setFaunaWasmDisabledForTest(false);
    }
  });
});
