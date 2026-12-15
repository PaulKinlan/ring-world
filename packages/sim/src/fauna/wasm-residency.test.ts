// Bit-exact 0-ULP SoA residency, multi-world eviction (#1445), fallback toggling,
// glider 8.0 m staggered ground cache, and fixed-width v128 SIMD contract tests (#6152).
import { readFileSync } from 'node:fs';
import { type Ground, type RingSpec, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName, ringSpecFromSeed } from '@arcward/ringspec';
import { type FaunaCatalog, generateFaunaCatalog } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { ECOLOGY_SIM_FLAG, stepEcologySim } from '../ecology/public.ts';
import { defaultGroundForRing, placePlayer } from '../player/system.ts';
import { HERD_KERNEL_WASM_B64 } from './herd-wasm/bytes.ts';
import { decodeHerdWasmBase64 } from './herd-wasm/layout.ts';
import { setFaunaHerdWasmDisabledForTest } from './herd-wasm/runtime.ts';
import {
  getFaunaHerdsBufferForTest,
  getFaunaState,
  SIM_FAUNA_FLAG,
  setFaunaGroundProvider,
  stepFauna,
  triggerFaunaCall,
  triggerFaunaScatter,
} from './state.ts';
import {
  createFaunaGroundCache,
  stepCreaturesInPlace,
  stepCreaturesInPlaceTs,
} from './steering.ts';
import {
  type ActiveHerdBuffer,
  FAUNA_MAX_ACTIVE_HERDS,
  FAUNA_MAX_CREATURES,
  type FaunaCreatureBuffer,
} from './types.ts';
import { FAUNA_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import { setFaunaWasmDisabledForTest } from './wasm/index.ts';
import { decodeBase64 } from './wasm/layout.ts';
import { createFaunaWasmResidency } from './wasm-residency.ts';

function expectBitExactSlice(
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
  len: number,
  label: string,
): void {
  if (actual instanceof Float64Array && expected instanceof Float64Array) {
    const aBits = new BigUint64Array(actual.slice(0, len).buffer);
    const eBits = new BigUint64Array(expected.slice(0, len).buffer);
    expect(aBits, label).toEqual(eBits);
    return;
  }
  if (actual instanceof Float32Array && expected instanceof Float32Array) {
    const aBits = new Uint32Array(actual.slice(0, len).buffer);
    const eBits = new Uint32Array(expected.slice(0, len).buffer);
    expect(aBits, label).toEqual(eBits);
    return;
  }
  expect(
    Array.from({ length: len }, (_, i) => actual[i]),
    label,
  ).toEqual(Array.from({ length: len }, (_, i) => expected[i]));
}

function expectCreatureStateBitExact(
  a: FaunaCreatureBuffer,
  b: FaunaCreatureBuffer,
  tag: string,
): void {
  expect(a.count, `${tag}.count`).toBe(b.count);
  const n = a.count;
  expectBitExactSlice(a.ts0, b.ts0, n, `${tag}.ts0`);
  expectBitExactSlice(a.s, b.s, n, `${tag}.s`);
  expectBitExactSlice(a.u, b.u, n, `${tag}.u`);
  expectBitExactSlice(a.h, b.h, n, `${tag}.h`);
  expectBitExactSlice(a.velS, b.velS, n, `${tag}.velS`);
  expectBitExactSlice(a.velU, b.velU, n, `${tag}.velU`);
  expectBitExactSlice(a.velH, b.velH, n, `${tag}.velH`);
  expectBitExactSlice(a.yawRad, b.yawRad, n, `${tag}.yawRad`);
  expectBitExactSlice(a.gaitPhase, b.gaitPhase, n, `${tag}.gaitPhase`);
  expectBitExactSlice(a.speciesId, b.speciesId, n, `${tag}.speciesId`);
  expectBitExactSlice(a.behaviorId, b.behaviorId, n, `${tag}.behaviorId`);
  expectBitExactSlice(a.herdIndex, b.herdIndex, n, `${tag}.herdIndex`);
  expectBitExactSlice(a.seed, b.seed, n, `${tag}.seed`);
}

function setupWorld(ring: RingSpec, startTs0: number) {
  const world = createWorld([SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG]);
  const ground = defaultGroundForRing(ring);
  const gh = ground.heightAt(startTs0, 12, 32);
  const pos = { ts0: startTs0, s: 12, u: 32, h: gh + 2 };
  setRing(world, ring, pos, [0, 0]);
  teleport(world, pos, [0, 0]);
  placePlayer(world, ground, pos, [0, 0]);
  setFaunaGroundProvider(world, ground);
  stepEcologySim(world);
  return world;
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`Missing expected value: ${label}`);
  return value;
}

describe('fauna WASM SoA residency & expanded v128 SIMD (#6152)', () => {
  it('maintains 0-ULP parity across steady ticks, interactive calls, and +512 m boundary jumps', () => {
    const ring = ringSpecFromSeed(0x2026_6152n, 'great', presets.great).spec;
    const runSequence = (disableWasm: boolean) => {
      setFaunaWasmDisabledForTest(disableWasm);
      setFaunaHerdWasmDisabledForTest(disableWasm);
      const w = setupWorld(ring, 100);
      for (let t = 0; t < 24; t++) stepFauna(w, 1 / 60);
      triggerFaunaScatter(w, w.view.pos);
      for (let t = 0; t < 8; t++) stepFauna(w, 1 / 60);
      triggerFaunaCall(w, w.view.pos, 'beckon');
      for (let t = 0; t < 8; t++) stepFauna(w, 1 / 60);
      triggerFaunaCall(w, w.view.pos, 'soothe');
      for (let t = 0; t < 8; t++) stepFauna(w, 1 / 60);
      w.view.pos.ts0 += 9; // +576 m cell-boundary shift (reload + cull/spawn flush)
      for (let t = 0; t < 16; t++) stepFauna(w, 1 / 60);
      return must(getFaunaState(w), 'faunaSnapshot');
    };

    try {
      const wasmSnap = runSequence(false);
      const tsSnap = runSequence(true);
      expect(wasmSnap.creatures.count).toBeGreaterThan(0);
      expectCreatureStateBitExact(wasmSnap.creatures, tsSnap.creatures, 'residency-seq');
    } finally {
      setFaunaWasmDisabledForTest(false);
      setFaunaHerdWasmDisabledForTest(false);
    }
  });

  it('isolates interleaved multi-world residency and preserves 0-ULP across fallback toggles', () => {
    const ringA = ringSpecFromName('residency-world-a', { ringClass: 'bishop' }).spec;
    const ringB = ringSpecFromName('residency-world-b', { ringClass: 'bishop' }).spec;
    const runRef = (ring: RingSpec, startTs0: number) => {
      setFaunaWasmDisabledForTest(true);
      setFaunaHerdWasmDisabledForTest(true);
      const w = setupWorld(ring, startTs0);
      for (let t = 0; t < 20; t++) stepFauna(w, 1 / 60);
      return must(getFaunaState(w), 'refSnapshot');
    };

    try {
      const refA = runRef(ringA, 20);
      const refB = runRef(ringB, 75);

      setFaunaWasmDisabledForTest(false);
      setFaunaHerdWasmDisabledForTest(false);
      const wA = setupWorld(ringA, 20);
      const wB = setupWorld(ringB, 75);
      for (let t = 0; t < 8; t++) {
        stepFauna(wA, 1 / 60);
        stepFauna(wB, 1 / 60);
      }
      // Mid-run disable while WASM holds dirty groundCache, run TS, then re-enable WASM.
      setFaunaWasmDisabledForTest(true);
      setFaunaHerdWasmDisabledForTest(true);
      for (let t = 0; t < 4; t++) {
        stepFauna(wA, 1 / 60);
        stepFauna(wB, 1 / 60);
      }
      setFaunaWasmDisabledForTest(false);
      setFaunaHerdWasmDisabledForTest(false);
      for (let t = 0; t < 8; t++) {
        stepFauna(wA, 1 / 60);
        stepFauna(wB, 1 / 60);
      }
      expectCreatureStateBitExact(
        must(getFaunaState(wA), 'wA').creatures,
        refA.creatures,
        'worldA',
      );
      expectCreatureStateBitExact(
        must(getFaunaState(wB), 'wB').creatures,
        refB.creatures,
        'worldB',
      );
      expect(must(getFaunaHerdsBufferForTest(wA), 'herdsA').count).toBeGreaterThan(0);
    } finally {
      setFaunaWasmDisabledForTest(false);
      setFaunaHerdWasmDisabledForTest(false);
    }
  });

  it('uses an 8.0 m glider ground-cache threshold cleanly at 0-ULP while preserving >= 15 m clearance', () => {
    const spec = ringSpecFromName('glider-thresh', { ringClass: 'bishop' }).spec;
    const cat = generateFaunaCatalog(spec) as FaunaCatalog;
    const gliderId = cat.species.findIndex((s) => s.bodyPlan === 'glider');
    expect(gliderId).toBeGreaterThanOrEqual(0);

    const makeBuf = (): FaunaCreatureBuffer => ({
      capacity: FAUNA_MAX_CREATURES,
      count: 1,
      ts0: new Float64Array(FAUNA_MAX_CREATURES).fill(10),
      s: new Float32Array(FAUNA_MAX_CREATURES).fill(8),
      u: new Float64Array(FAUNA_MAX_CREATURES).fill(4),
      h: new Float32Array(FAUNA_MAX_CREATURES).fill(40),
      velS: new Float32Array(FAUNA_MAX_CREATURES).fill(6),
      velU: new Float32Array(FAUNA_MAX_CREATURES).fill(0),
      velH: new Float32Array(FAUNA_MAX_CREATURES),
      yawRad: new Float32Array(FAUNA_MAX_CREATURES),
      gaitPhase: new Float32Array(FAUNA_MAX_CREATURES),
      speciesId: new Uint16Array(FAUNA_MAX_CREATURES).fill(gliderId),
      behaviorId: new Uint8Array(FAUNA_MAX_CREATURES),
      herdIndex: new Uint16Array(FAUNA_MAX_CREATURES),
      seed: new Uint32Array(FAUNA_MAX_CREATURES).fill(12345),
    });
    const herds: ActiveHerdBuffer = {
      count: 1,
      anchorTs0: new Float64Array(FAUNA_MAX_ACTIVE_HERDS).fill(10),
      anchorS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS).fill(8),
      anchorU: new Float64Array(FAUNA_MAX_ACTIVE_HERDS).fill(4),
      baseH: new Float32Array(FAUNA_MAX_ACTIVE_HERDS).fill(10),
      headingRad: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
      targetCount: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS).fill(1),
      speciesId: new Uint16Array(FAUNA_MAX_ACTIVE_HERDS).fill(gliderId),
      seed: new Uint32Array(FAUNA_MAX_ACTIVE_HERDS).fill(12345),
      materialized: new Uint8Array(FAUNA_MAX_ACTIVE_HERDS).fill(1),
      fleeTimerS: new Float32Array(FAUNA_MAX_ACTIVE_HERDS),
    };
    let groundQueries = 0;
    const baseGround = defaultGroundForRing(spec);
    const ground: Ground = {
      ...baseGround,
      heightAt: () => {
        groundQueries++;
        return 12;
      },
    };
    const wBuf = makeBuf();
    const tBuf = makeBuf();
    const wCache = createFaunaGroundCache();
    const tCache = createFaunaGroundCache();
    const res = createFaunaWasmResidency();
    const pPos = { ts0: 10, s: 8, u: 4, h: 40 };
    const tiles = tilesAround(0, spec.circumferenceM);

    for (let tick = 0; tick < 20; tick++) {
      stepCreaturesInPlace(
        wBuf,
        herds,
        cat,
        pPos,
        0,
        0.5,
        0,
        1000,
        spec.circumferenceM,
        tiles,
        tick,
        1 / 60,
        ground,
        wCache,
        true,
        res,
      );
      stepCreaturesInPlaceTs(
        tBuf,
        herds,
        cat,
        pPos,
        0,
        0.5,
        0,
        1000,
        spec.circumferenceM,
        tiles,
        tick,
        1 / 60,
        ground,
        tCache,
        true,
      );
    }
    expectCreatureStateBitExact(wBuf, tBuf, 'glider-8m');
    expect(wBuf.h[0]).toBeGreaterThanOrEqual(27);
    // Single glider over 20 frames (dt=1/60s, ~0.1-0.2 m/tick) queries far fewer than half the ticks.
    expect(groundQueries).toBeLessThanOrEqual(6);
  });

  it('satisfies strict <= 4,096 B, 0-import, fixed-width v128 SIMD, and zero-relaxed-SIMD WASM contracts', () => {
    const faunaBytes = decodeBase64(FAUNA_KERNEL_WASM_B64);
    const herdBytes = decodeHerdWasmBase64(HERD_KERNEL_WASM_B64);
    expect(faunaBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(herdBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(
      WebAssembly.Module.imports(new WebAssembly.Module(faunaBytes as BufferSource)),
    ).toHaveLength(0);
    expect(
      WebAssembly.Module.imports(new WebAssembly.Module(herdBytes as BufferSource)),
    ).toHaveLength(0);

    const wat = readFileSync(new URL('./wasm/fauna-kernel.wat', import.meta.url), 'utf8');
    expect(wat).not.toMatch(/\brelaxed_/i);
    const v128Matches = wat.match(/\b(?:f64x2|i64x2|v128)\./g) ?? [];
    expect(v128Matches.length).toBeGreaterThanOrEqual(20);
  });

  it('preserves deferFlush residency parity when triggerFaunaScatter & triggerFaunaCall mutate >0 herds', () => {
    const ring = ringSpecFromSeed(0x2026_6152n, 'great', presets.great).spec;
    const runWithHerdTarget = (disableWasm: boolean) => {
      setFaunaWasmDisabledForTest(disableWasm);
      setFaunaHerdWasmDisabledForTest(disableWasm);
      const w = setupWorld(ring, 100);
      for (let t = 0; t < 16; t++) stepFauna(w, 1 / 60);
      const herds = must(getFaunaHerdsBufferForTest(w), 'herdsBeforeCall');
      expect(herds.count).toBeGreaterThan(0);
      const targetPos = {
        ts0: herds.anchorTs0[0] as number,
        s: herds.anchorS[0] as number,
        u: herds.anchorU[0] as number,
        h: herds.baseH[0] as number,
      };

      const startled = triggerFaunaScatter(w, targetPos, 240);
      expect(startled).toBeGreaterThan(0);
      for (let t = 0; t < 6; t++) stepFauna(w, 1 / 60);
      const afterScatter = must(getFaunaHerdsBufferForTest(w), 'herdsAfterScatter');
      expect(afterScatter.fleeTimerS[0]).toBeGreaterThan(5.0);

      const beckoned = triggerFaunaCall(w, targetPos, 'beckon', 240);
      expect(beckoned).toBeGreaterThan(0);
      for (let t = 0; t < 6; t++) stepFauna(w, 1 / 60);
      const afterBeckon = must(getFaunaHerdsBufferForTest(w), 'herdsAfterBeckon');
      expect(afterBeckon.fleeTimerS[0]).toBe(0);
      expect(afterBeckon.beckonTimerS?.[0]).toBeGreaterThan(9.0);

      expect(triggerFaunaScatter(w, targetPos, 240)).toBeGreaterThan(0);
      stepFauna(w, 1 / 60);
      const soothed = triggerFaunaCall(w, targetPos, 'soothe', 240);
      expect(soothed).toBeGreaterThan(0);
      for (let t = 0; t < 6; t++) stepFauna(w, 1 / 60);
      const afterSoothe = must(getFaunaHerdsBufferForTest(w), 'herdsAfterSoothe');
      expect(afterSoothe.fleeTimerS[0]).toBe(0);

      return must(getFaunaState(w), 'finalSnap');
    };

    try {
      const wasmSnap = runWithHerdTarget(false);
      const tsSnap = runWithHerdTarget(true);
      expect(wasmSnap.creatures.count).toBeGreaterThan(0);
      expectCreatureStateBitExact(wasmSnap.creatures, tsSnap.creatures, 'active-calls-deferFlush');
    } finally {
      setFaunaWasmDisabledForTest(false);
      setFaunaHerdWasmDisabledForTest(false);
    }
  });
});
