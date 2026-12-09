import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { syntheticHeightAt } from '../../terrain/synthetic.ts';
import {
  computeNightLightGain,
  createHabitatLightsPackScratch,
  HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
  HABITAT_LIGHT_INSTANCE_FLOATS,
  type HabitatLightGroundSampler,
  hashLightCell,
  isExcludedWindowStrip,
  packHabitatLightsInto,
} from '../placement.ts';
import { HABITAT_LIGHTS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  computeNightLightGainWasm,
  decodeHabitatLightsWasmBase64,
  hashLightCellWasm,
  isExcludedWindowStripWasm,
  isHabitatLightsWasmActive,
  packHabitatLightsUniformHeightWasm,
  resetHabitatLightsWasmForTest,
  setHabitatLightsWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmFilePath = join(wasmDir, 'lights-kernel.wasm');

function f32Bits(arr: Float32Array): Uint32Array {
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.length);
}

function bandedCylinderRing(circumferenceM = 20_480, bands = 6): RingSpec {
  const base = debugRing();
  return {
    ...base,
    name: `cylinder-${circumferenceM}-${bands}`,
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands,
  };
}

function comparePackWasmVsTs(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  groundSampler: HabitatLightGroundSampler,
  maxVisible = 512,
  uniformHeight?: number,
): number {
  const sWasm = createHabitatLightsPackScratch(maxVisible);
  const sTs = createHabitatLightsPackScratch(maxVisible);
  sWasm.instances.fill(-333.25);
  sTs.instances.fill(-333.25);

  setHabitatLightsWasmFallbackForTest(false);
  expect(isHabitatLightsWasmActive()).toBe(true);
  const cWasm = packHabitatLightsInto(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    sWasm,
    groundSampler,
  );

  setHabitatLightsWasmFallbackForTest(true);
  const cTs = packHabitatLightsInto(ring, cam, camYaw, fovRad, drawDistanceM, sTs, groundSampler);
  setHabitatLightsWasmFallbackForTest(false);

  expect(cWasm).toBe(cTs);
  expect(Array.from(f32Bits(sWasm.instances))).toEqual(Array.from(f32Bits(sTs.instances)));

  if (uniformHeight !== undefined && maxVisible <= 512) {
    const sFlat = createHabitatLightsPackScratch(maxVisible);
    sFlat.instances.fill(-333.25);
    const cFlat = packHabitatLightsUniformHeightWasm(
      ring,
      cam,
      camYaw,
      fovRad,
      drawDistanceM,
      sFlat,
      uniformHeight,
    );
    expect(cFlat).toBe(cTs);
    expect(Array.from(f32Bits(sFlat.instances))).toEqual(Array.from(f32Bits(sTs.instances)));
  }

  return cWasm;
}

describe('habitat-lights WAT/WASM kernel', () => {
  afterEach(() => {
    setHabitatLightsWasmFallbackForTest(false);
    resetHabitatLightsWasmForTest();
  });

  it('meets <= 4,096 B budget, 0 imports, fixed 1-page static memory, and atob-free B64 parity', () => {
    const diskBytes = new Uint8Array(readFileSync(wasmFilePath));
    const decoded = decodeHabitatLightsWasmBase64(HABITAT_LIGHTS_KERNEL_WASM_B64);
    expect(Buffer.compare(diskBytes, decoded)).toBe(0);
    expect(decoded.byteLength).toBeGreaterThan(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'computeNightLightGain',
      'expandClusterLamps',
      'hashLightCell',
      'hashU32',
      'isExcludedWindowStrip',
      'mem',
      'packClusterLamps',
      'packUniformHeight',
      'scanCandidateClusters',
    ]);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
    expect(isHabitatLightsWasmActive()).toBe(true);
  });

  it('falls back seamlessly to pure TS when WebAssembly is missing or throws', () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 65 };
    const flatCoast: HabitatLightGroundSampler = () => 18.0;

    const sRef = createHabitatLightsPackScratch();
    const cRef = packHabitatLightsInto(
      ring,
      cam,
      0.3,
      1.2,
      HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
      sRef,
      flatCoast,
    );
    expect(cRef).toBeGreaterThan(20);

    const origWasm = globalThis.WebAssembly;
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetHabitatLightsWasmForTest();
      expect(isHabitatLightsWasmActive()).toBe(false);

      const sNoWasm = createHabitatLightsPackScratch();
      const cNoWasm = packHabitatLightsInto(
        ring,
        cam,
        0.3,
        1.2,
        HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
        sNoWasm,
        flatCoast,
      );
      expect(cNoWasm).toBe(cRef);
      expect(Array.from(f32Bits(sNoWasm.instances))).toEqual(Array.from(f32Bits(sRef.instances)));

      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('Wasm disallowed');
          },
        },
        configurable: true,
        writable: true,
      });
      resetHabitatLightsWasmForTest();
      expect(isHabitatLightsWasmActive()).toBe(false);

      const sThrow = createHabitatLightsPackScratch();
      const cThrow = packHabitatLightsInto(
        ring,
        cam,
        0.3,
        1.2,
        HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
        sThrow,
        flatCoast,
      );
      expect(cThrow).toBe(cRef);
      expect(Array.from(f32Bits(sThrow.instances))).toEqual(Array.from(f32Bits(sRef.instances)));
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetHabitatLightsWasmForTest();
    }
    expect(isHabitatLightsWasmActive()).toBe(true);
  });

  it('matches scalar hashLightCell, computeNightLightGain, and Option B isExcludedWindowStrip bit-for-bit', () => {
    const seeds = [0, 1, 0x9e3779b1, 0xffffffff, 0x12345678];
    const coords = [-10_000, -1, -0, 0, 1, 42, 1_051_872_540, 3_000_000_000];
    const salts = [13, 29, 43, 61, 79, 101, 357];
    for (const seed of seeds) {
      for (const cs of coords) {
        for (const cu of [-15, 0, 15, 9999]) {
          for (const salt of salts) {
            expect(hashLightCellWasm(seed, cs, cu, salt)).toBe(hashLightCell(seed, cs, cu, salt));
          }
        }
      }
    }

    const sunSamples = [
      -1,
      -0,
      0,
      0.039,
      0.04,
      0.12,
      0.195,
      0.3499,
      0.35,
      0.9,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const s of sunSamples) {
      const actual = computeNightLightGainWasm(s);
      const expected = computeNightLightGain(s);
      expect(actual).not.toBeNull();
      expect(Math.abs((actual ?? 0) - expected)).toBeLessThanOrEqual(1e-15);
    }

    const rings: RingSpec[] = [
      debugRing(), // open ring
      bandedCylinderRing(20_480, 1), // Option A continuous cylinder
      bandedCylinderRing(20_480, 6), // Option B 3 land + 3 window strips
      bandedCylinderRing(10_752, 4), // Option B 2 pairs
      bandedCylinderRing(15_360, 3), // Option B odd 3 pairs
      { ...debugRing(), circumferenceM: 0 },
      { ...debugRing(), circumferenceM: Number.NaN },
    ];
    const testS = [
      -500,
      -0.001,
      -0,
      0,
      20,
      100,
      3413.33,
      3413.34,
      6826.66,
      10_240,
      20_479,
      20_480,
      50_000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ];
    for (const r of rings) {
      for (const worldS of testS) {
        for (const marginM of [0, 16, 28, 95]) {
          expect(isExcludedWindowStripWasm(r, worldS, marginM)).toBe(
            isExcludedWindowStrip(r, worldS, marginM),
          );
        }
      }
    }
  });

  it('matches pure TS bit-for-bit across open rings, Great Ringworld seams, Option B strips, compact even/odd cylinders, and all 3 cluster archetypes', () => {
    // 1. Orbital ring with real syntheticHeightAt (exercises coastal, valley, and ridgeway slopes + culling)
    const orbital = debugRing();
    const tilesAround = Math.round(orbital.circumferenceM / TILE_BASE_M);
    const countSyn = comparePackWasmVsTs(
      orbital,
      { ts0: 2, s: 120, u: 180, h: 65 },
      0.3,
      1.2,
      HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
      syntheticHeightAt,
    );
    expect(countSyn).toBeGreaterThan(10);

    // 2. Seam wrap at ts0 = 0 vs ts0 = tilesAround - 1 & ts0 = tilesAround
    comparePackWasmVsTs(
      orbital,
      { ts0: 0, s: 5, u: -200, h: 40 },
      -0.4,
      1.4,
      8_000,
      () => 14.0,
      512,
      14.0,
    );
    comparePackWasmVsTs(
      orbital,
      { ts0: tilesAround - 1, s: 60, u: -200, h: 40 },
      -0.4,
      1.4,
      8_000,
      () => 14.0,
      512,
      14.0,
    );
    comparePackWasmVsTs(
      orbital,
      { ts0: tilesAround, s: 5, u: -200, h: 40 },
      -0.4,
      1.4,
      8_000,
      () => 14.0,
      512,
      14.0,
    );

    // 3. Great Ringworld (C = 942,477,796,076 m, huge ts0 wrap)
    const greatRing: RingSpec = {
      ...orbital,
      circumferenceM: 942_477_796_076,
      radiusM: 1.5e11,
    };
    const greatTiles = Math.floor(greatRing.circumferenceM / TILE_BASE_M);
    comparePackWasmVsTs(
      greatRing,
      { ts0: greatTiles - 10, s: 32, u: 0, h: 55 },
      0.8,
      1.3,
      9_000,
      () => 95.0,
      512,
      95.0,
    );

    // 4. O'Neill Option B banded cylinder (sweep full circumference!)
    const cylBanded = bandedCylinderRing(20_480, 6);
    for (let sPos = 0; sPos < cylBanded.circumferenceM; sPos += 2_048) {
      comparePackWasmVsTs(
        cylBanded,
        { ts0: 0, s: sPos, u: 0, h: 60 },
        0,
        Math.PI * 0.99,
        6_000,
        () => 18.0,
        512,
        18.0,
      );
    }

    // 5. Compact EVEN-cell cylinder (C = 10,752 m -> cellsAround = 12 even -> tests dedup!)
    //    and compact ODD-cell cylinder (C = 11,648 m -> cellsAround = 13 odd)
    //    and tiny 1-cell ring (C = 640 m -> cellsAround = 1)
    comparePackWasmVsTs(
      bandedCylinderRing(10_752, 1),
      { ts0: 0, s: 100, u: 0, h: 50 },
      0.5,
      Math.PI * 0.99,
      12_000,
      () => 16.0,
      512,
      16.0,
    );
    comparePackWasmVsTs(
      bandedCylinderRing(11_648, 1),
      { ts0: 0, s: 100, u: 0, h: 50 },
      -1.2,
      Math.PI * 0.99,
      12_000,
      () => 16.0,
      512,
      16.0,
    );
    comparePackWasmVsTs(
      bandedCylinderRing(640, 1),
      { ts0: 0, s: 10, u: 0, h: 20 },
      0,
      Math.PI * 0.99,
      4_000,
      () => 12.0,
      512,
      12.0,
    );

    // 6. All 3 cluster archetypes + steep slope reject + NaN slope fallback (-> ridgeway kind 2!)
    const slopedSampler: HabitatLightGroundSampler = (_r, ts0, sOff, uM) => {
      const x = ts0 * TILE_BASE_M + sOff;
      const bucket = Math.abs(Math.floor(x / 1_500)) % 5;
      if (bucket === 0) return 12 + Math.sin(x * 0.004) * 3; // coastal harbor (kind 0)
      if (bucket === 1) return 85 + Math.cos(uM * 0.003) * 4; // valley town (kind 1)
      if (bucket === 2) return 240 + Math.sin(x * 0.005) * 6; // ridgeway lanterns (kind 2)
      if (bucket === 3) return (x + uM) * 0.9; // steep slope > 0.58 -> rejected
      // NaN neighbor on +28 offset tests JS NaN-slope fallthrough to ridgeway kind 2
      return Math.abs(sOff % 28) < 0.01 ? Number.NaN : 45;
    };
    const countSloped = comparePackWasmVsTs(
      orbital,
      { ts0: 10, s: 25, u: 0, h: 80 },
      0,
      2.4,
      10_000,
      slopedSampler,
    );
    expect(countSloped).toBeGreaterThan(20);
  });

  it('handles -0, NaN/Infinity args, large >512 scratch flush, and exact groundSampler call count parity on small caps', () => {
    const ring = debugRing();
    const flatH: HabitatLightGroundSampler = () => 18.0;

    // 1. -0, NaN, Infinity on camYaw, fovRad, drawDistanceM, and invalid ring/cam guards
    comparePackWasmVsTs(
      ring,
      { ts0: -0, s: -0, u: -0, h: 45 },
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      flatH,
      512,
      18.0,
    );
    comparePackWasmVsTs(
      ring,
      { ts0: 0, s: 10, u: 0, h: Number.NaN },
      0,
      1.2,
      8_000,
      flatH,
      512,
      18.0,
    );
    comparePackWasmVsTs(
      { ...ring, circumferenceM: Number.NaN },
      { ts0: 0, s: 10, u: 0, h: 45 },
      0,
      1.2,
      8_000,
      flatH,
      512,
      18.0,
    );

    // 2. Large scratch (> 512 static local capacity -> tests static-memory flush with 0 memory.grow!)
    const bigCount = comparePackWasmVsTs(
      ring,
      { ts0: 0, s: 0, u: 0, h: 60 },
      0,
      Math.PI * 0.99,
      12_000,
      flatH,
      700,
    );
    expect(bigCount).toBeGreaterThan(512);

    // 3. Small cap (maxVisible = 17): verify WASM calls groundSampler the exact same number of times as TS
    let wasmCalls = 0;
    let tsCalls = 0;
    const sWasm = createHabitatLightsPackScratch(17);
    const sTs = createHabitatLightsPackScratch(17);

    setHabitatLightsWasmFallbackForTest(false);
    const cWasm = packHabitatLightsInto(
      ring,
      { ts0: 2, s: 120, u: 180, h: 65 },
      0.3,
      1.2,
      8_000,
      sWasm,
      () => {
        wasmCalls++;
        return 18.0;
      },
    );

    setHabitatLightsWasmFallbackForTest(true);
    const cTs = packHabitatLightsInto(
      ring,
      { ts0: 2, s: 120, u: 180, h: 65 },
      0.3,
      1.2,
      8_000,
      sTs,
      () => {
        tsCalls++;
        return 18.0;
      },
    );
    setHabitatLightsWasmFallbackForTest(false);

    expect(cWasm).toBe(17);
    expect(cTs).toBe(17);
    expect(wasmCalls).toBe(tsCalls);
    expect(Array.from(f32Bits(sWasm.instances))).toEqual(Array.from(f32Bits(sTs.instances)));
  });

  it('meets Rule-9 CPU packing budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 65 };
    const scratch = createHabitatLightsPackScratch();
    const flatCoast: HabitatLightGroundSampler = () => 18.0;
    const CALLS_PER_ROUND = 16;

    // 1. Default syntheticHeightAt terrain sampler (real-world pass path)
    setHabitatLightsWasmFallbackForTest(false);
    expect(isHabitatLightsWasmActive()).toBe(true);
    const synWasm = await measureBudget(
      () => {
        for (let i = 0; i < CALLS_PER_ROUND; i++) {
          packHabitatLightsInto(
            ring,
            cam,
            0.3 + i * 0.01,
            1.2,
            HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
            scratch,
            syntheticHeightAt,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    // 2. Callback-based flat sampler (WASM vs Pure TS)
    const flatCbWasm = await measureBudget(
      () => {
        for (let i = 0; i < CALLS_PER_ROUND; i++) {
          packHabitatLightsInto(
            ring,
            cam,
            0.3 + i * 0.01,
            1.2,
            HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
            scratch,
            flatCoast,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    // 3. Single-call zero-callback uniform-height WASM kernel
    const uniformWasm = await measureBudget(
      () => {
        for (let i = 0; i < CALLS_PER_ROUND; i++) {
          packHabitatLightsUniformHeightWasm(
            ring,
            cam,
            0.3 + i * 0.01,
            1.2,
            HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
            scratch,
            18.0,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    setHabitatLightsWasmFallbackForTest(true);
    const flatCbTs = await measureBudget(
      () => {
        for (let i = 0; i < CALLS_PER_ROUND; i++) {
          packHabitatLightsInto(
            ring,
            cam,
            0.3 + i * 0.01,
            1.2,
            HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
            scratch,
            flatCoast,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );
    const synTs = await measureBudget(
      () => {
        for (let i = 0; i < CALLS_PER_ROUND; i++) {
          packHabitatLightsInto(
            ring,
            cam,
            0.3 + i * 0.01,
            1.2,
            HABITAT_LIGHT_DEFAULT_DRAW_DIST_M,
            scratch,
            syntheticHeightAt,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );
    setHabitatLightsWasmFallbackForTest(false);

    console.info(
      `[habitat-lights wasm bench] 16x frames: synWasm=${synWasm.ms.toFixed(3)}ms (synTs=${synTs.ms.toFixed(3)}ms) | flatCbWasm=${flatCbWasm.ms.toFixed(3)}ms | uniformWasm=${uniformWasm.ms.toFixed(3)}ms | flatCbTs=${flatCbTs.ms.toFixed(3)}ms | runnerFactor=${synWasm.runnerFactor.toFixed(2)}`,
    );

    // Real budgets: <= 4.0 ms for 16x synthetic frames (0.25 ms/frame), <= 2.0 ms for 16x flat frames.
    // Rule-9 CI timing tests fail only at 10x real budget on normalisedMs (never ratio assertions).
    expect(synWasm.normalisedMs).toBeLessThan(40);
    expect(flatCbWasm.normalisedMs).toBeLessThan(20);
    expect(uniformWasm.normalisedMs).toBeLessThan(15);
    expect(flatCbTs.normalisedMs).toBeLessThan(40);
    expect(scratch.instances.length).toBe(512 * HABITAT_LIGHT_INSTANCE_FLOATS);
  });
});
