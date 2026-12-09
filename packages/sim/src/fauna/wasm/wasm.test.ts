// Zero-ULP differential parity, WebAssembly module budget, and Rule-9 measureBudget
// tests for `packages/sim/src/fauna/wasm/` (zero raw `performance.now()`).
import { floorMod, type RingPos, TILE_BASE_M, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { type FaunaCatalog, generateFaunaCatalog } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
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
import { getFaunaSteeringWasmKernel } from './index.ts';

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

function cloneCache(src: FaunaGroundCache): FaunaGroundCache {
  const dst = createFaunaGroundCache();
  dst.groundH.set(src.groundH);
  dst.lastSampleS.set(src.lastSampleS);
  dst.lastSampleU.set(src.lastSampleU);
  dst.hasGround.set(src.hasGround);
  return dst;
}

describe('sim/fauna/wasm steering kernel', () => {
  it('compiles synchronously with zero imports inside the 4,096 B limit', () => {
    const bytes = Uint8Array.from(atob(FAUNA_KERNEL_WASM_B64), (c) => c.charCodeAt(0));
    expect(bytes.byteLength).toBeGreaterThan(200);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const kernel = getFaunaSteeringWasmKernel();
    expect(kernel).not.toBeNull();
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

    expect(Array.from(wasmBuf.ts0)).toEqual(Array.from(tsBuf.ts0));
    expect(Array.from(wasmBuf.s)).toEqual(Array.from(tsBuf.s));
    expect(Array.from(wasmBuf.u)).toEqual(Array.from(tsBuf.u));
    expect(Array.from(wasmBuf.h)).toEqual(Array.from(tsBuf.h));
    expect(Array.from(wasmBuf.velS)).toEqual(Array.from(tsBuf.velS));
    expect(Array.from(wasmBuf.velU)).toEqual(Array.from(tsBuf.velU));
    expect(Array.from(wasmBuf.velH)).toEqual(Array.from(tsBuf.velH));
    expect(Array.from(wasmBuf.yawRad)).toEqual(Array.from(tsBuf.yawRad));
    expect(Array.from(wasmBuf.gaitPhase)).toEqual(Array.from(tsBuf.gaitPhase));
    expect(Array.from(wasmBuf.behaviorId)).toEqual(Array.from(tsBuf.behaviorId));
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
      { rounds: 6, warmups: 2, pauseMs: 10 },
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
      { rounds: 6, warmups: 2, pauseMs: 10 },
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
});
