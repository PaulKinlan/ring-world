// Differential parity, zero-import/size validation, fallback, and Rule-9 perf tests
// for `packages/render/src/sky-flocks/wasm` (`flocks-kernel.wat`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { isOneillWindowStrip } from '../../sky/oneill.ts';
import {
  createSkyFlocksPackScratch,
  packSkyFlocksInto,
  packSkyFlocksIntoTs,
  ringSeedToU32,
  SKY_BIRD_INSTANCE_FLOATS,
  SKY_FLOCK_DEFAULT_DRAW_DIST_M,
  type SkyFlockGroundSampler,
} from '../placement.ts';
import { MAX_SYNC_WASM_BYTES, resolveWat2Wasm } from './build.ts';
import { SKY_FLOCKS_KERNEL_WASM_B64, SKY_FLOCKS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeSkyFlocksWasmB64,
  isSkyFlocksWasmAvailable,
  packSkyFlocksWasm,
  resetSkyFlocksWasmRuntimeForTest,
} from './runtime.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(dir, 'flocks-kernel.wasm');
const buildTsPath = join(dir, 'build.ts');

function makeCylinderRing(over: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  const circumferenceM = over.circumferenceM ?? 20_480;
  return {
    ...base,
    name: 'island-three-flocks-wasm',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: over.radiusM ?? circumferenceM / (Math.PI * 2),
    widthM: over.widthM ?? 32_000,
    ends: 'caps',
    bands: over.bands ?? 6,
    ...over,
  };
}

function makeGreatRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 942_477_796_076;
  return {
    ...base,
    name: 'great-ring-flocks-wasm',
    seed: 0x123456789abcdef0n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 1_600_000,
    ends: 'rim',
  };
}

function assertExactFloat32Parity(
  label: string,
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  orbitTimeS: number,
  maxBirds: number,
  groundSampler: SkyFlockGroundSampler,
  expectWasmUsed = true,
): number {
  const sWasm = createSkyFlocksPackScratch(maxBirds);
  const sTs = createSkyFlocksPackScratch(maxBirds);
  sWasm.instances.fill(-999);
  sTs.instances.fill(-999);

  const wasmCalls: Array<[number, number, number]> = [];
  const tsCalls: Array<[number, number, number]> = [];

  const wrappedWasmSampler: SkyFlockGroundSampler = (r, ts0, s, u) => {
    wasmCalls.push([ts0, s, u]);
    return groundSampler(r, ts0, s, u);
  };
  const wrappedTsSampler: SkyFlockGroundSampler = (r, ts0, s, u) => {
    tsCalls.push([ts0, s, u]);
    return groundSampler(r, ts0, s, u);
  };

  if (expectWasmUsed) {
    const direct = packSkyFlocksWasm(
      ring,
      ringSeedToU32(ring.seed),
      cam,
      camYaw,
      fovRad,
      drawDistanceM,
      orbitTimeS,
      sWasm.instances,
      wrappedWasmSampler,
    );
    expect(direct, `${label}: expected WASM path`).not.toBeNull();
    const tsCount = packSkyFlocksIntoTs(
      ring,
      cam,
      camYaw,
      fovRad,
      drawDistanceM,
      orbitTimeS,
      sTs,
      wrappedTsSampler,
    );
    expect(direct, `${label}: bird count`).toBe(tsCount);
    expect(wasmCalls, `${label}: groundSampler call sequence`).toEqual(tsCalls);

    const nFloats = tsCount * SKY_BIRD_INSTANCE_FLOATS;
    const uWasm = new Uint32Array(sWasm.instances.buffer, 0, nFloats);
    const uTs = new Uint32Array(sTs.instances.buffer, 0, nFloats);
    for (let i = 0; i < nFloats; i++) {
      expect(uWasm[i], `${label}: float32 bit mismatch at index ${i}`).toBe(uTs[i]);
    }
    return tsCount;
  }

  const countA = packSkyFlocksInto(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    orbitTimeS,
    sWasm,
    wrappedWasmSampler,
  );
  const countB = packSkyFlocksIntoTs(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    orbitTimeS,
    sTs,
    wrappedTsSampler,
  );
  expect(countA, `${label}: fallback count`).toBe(countB);
  expect(wasmCalls, `${label}: fallback groundSampler sequence`).toEqual(tsCalls);
  const nFloats = countB * SKY_BIRD_INSTANCE_FLOATS;
  const uWasm = new Uint32Array(sWasm.instances.buffer, 0, nFloats);
  const uTs = new Uint32Array(sTs.instances.buffer, 0, nFloats);
  for (let i = 0; i < nFloats; i++) {
    expect(uWasm[i], `${label}: fallback float32 mismatch at ${i}`).toBe(uTs[i]);
  }
  return countB;
}

describe('sky-flocks WAT/WASM kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetSkyFlocksWasmRuntimeForTest();
  });

  it('meets <= 4,096 B cap, 0 WASM imports, static 1-page memory, and matches committed .wasm', () => {
    const decoded = decodeSkyFlocksWasmB64(SKY_FLOCKS_KERNEL_WASM_B64);
    const committed = readFileSync(wasmPath);

    expect(decoded.byteLength).toBe(SKY_FLOCKS_KERNEL_WASM_BYTES);
    expect(decoded.byteLength).toBeLessThanOrEqual(MAX_SYNC_WASM_BYTES);
    expect(Buffer.compare(decoded, committed)).toBe(0);

    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem).toBeInstanceOf(WebAssembly.Memory);
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(typeof inst.exports.gather_flock_candidates).toBe('function');
    expect(typeof inst.exports.pack_flock_birds_range).toBe('function');

    // Only run `--check` when `wat2wasm` is installed (never fail CI when wabt is absent).
    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildTsPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('decodes cleanly without globalThis.atob and falls back to pure TS when WebAssembly is undefined', () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 2, s: 120, u: 180, h: 180 };
    const sampler: SkyFlockGroundSampler = (_r, ts0, s, u) =>
      Math.max(0, 25 + ((ts0 * 7 + s * 0.01 + u * 0.02) % 60));

    // Works with globalThis.atob removed.
    vi.stubGlobal('atob', undefined);
    resetSkyFlocksWasmRuntimeForTest();
    expect(isSkyFlocksWasmAvailable()).toBe(true);
    const countNoAtob = assertExactFloat32Parity(
      'no-atob',
      ring,
      cam,
      0.3,
      1.2,
      SKY_FLOCK_DEFAULT_DRAW_DIST_M,
      15.0,
      384,
      sampler,
      true,
    );
    expect(countNoAtob).toBeGreaterThan(20);

    // Falls back automatically when globalThis.WebAssembly is undefined.
    vi.stubGlobal('WebAssembly', undefined);
    resetSkyFlocksWasmRuntimeForTest();
    expect(isSkyFlocksWasmAvailable()).toBe(false);
    const countFallback = assertExactFloat32Parity(
      'no-wasm-fallback',
      ring,
      cam,
      0.3,
      1.2,
      SKY_FLOCK_DEFAULT_DRAW_DIST_M,
      15.0,
      384,
      sampler,
      false,
    );
    expect(countFallback).toBe(countNoAtob);
  });

  it('matches pure TS bit-for-bit across Option B window strips, O’Neill caps, wrap seams, even-ring dedup & batch limits', () => {
    const detGround: SkyFlockGroundSampler = (_r, ts0, s, u) =>
      18 + (((ts0 * 13 + Math.floor(s) * 3 + Math.floor(u)) & 63) - 10);

    // 1. Open Ringworld + wrap seam s = 0 / C + negative cam.s
    const ring = debugRing();
    const tilesAround = Math.round(ring.circumferenceM / TILE_BASE_M);
    const cPre = assertExactFloat32Parity(
      'open-pre-wrap',
      ring,
      { ts0: 0, s: 140, u: 0, h: 160 },
      0.2,
      1.2,
      2_000,
      12.5,
      384,
      detGround,
    );
    const cWrap = assertExactFloat32Parity(
      'open-wrapped',
      ring,
      { ts0: tilesAround, s: 140, u: 0, h: 160 },
      0.2,
      1.2,
      2_000,
      12.5,
      384,
      detGround,
    );
    expect(cPre).toBeGreaterThan(20);
    expect(cWrap).toBe(cPre);

    assertExactFloat32Parity(
      'open-neg-s',
      ring,
      { ts0: -1, s: -250, u: -400, h: 90 },
      -1.1,
      1.4,
      2_500,
      0,
      384,
      detGround,
    );

    // 2. Great Ringworld (~9.42e11 m circumference)
    assertExactFloat32Parity(
      'great-ring',
      makeGreatRing(),
      { ts0: 460_194_236, s: 512.5, u: 12_000, h: 220 },
      0.7,
      1.3,
      3_000,
      45.25,
      384,
      detGround,
    );

    // 3. O'Neill Option B (bands: 6) — verifies zero window-strip placements + altitude cap
    const cylBanded = makeCylinderRing({ bands: 6 });
    const sampledPositions: Array<number> = [];
    const checkedSampler: SkyFlockGroundSampler = (r, ts0, s, u) => {
      const absCenterS = ts0 * TILE_BASE_M + s;
      sampledPositions.push(absCenterS / r.circumferenceM);
      return detGround(r, ts0, s, u);
    };
    const cBanded = assertExactFloat32Parity(
      'oneill-option-b',
      cylBanded,
      { ts0: 0, s: 100, u: 0, h: 150 },
      0.0,
      1.4,
      3_200,
      4.0,
      384,
      checkedSampler,
    );
    expect(cBanded).toBeGreaterThan(8);
    expect(sampledPositions.length).toBeGreaterThan(0);
    for (const sNorm of sampledPositions) {
      expect(isOneillWindowStrip(cylBanded, sNorm)).toBe(false);
    }

    // Tight drum O'Neill cylinders (radiusM * 0.42 < 700 m and floor clamp at 90 m) & Option A continuous land
    const tightDrum = makeCylinderRing({ circumferenceM: 3_200, radiusM: 500, bands: 1 });
    const cTight = assertExactFloat32Parity(
      'oneill-tight-drum',
      tightDrum,
      { ts0: 0, s: 100, u: 0, h: 120 },
      0.0,
      1.5,
      2_000,
      2.5,
      384,
      detGround,
    );
    expect(cTight).toBeGreaterThan(0);
    const sTight = createSkyFlocksPackScratch();
    const nTight = packSkyFlocksInto(
      tightDrum,
      { ts0: 0, s: 100, u: 0, h: 120 },
      0.0,
      1.5,
      2_000,
      2.5,
      sTight,
      detGround,
    );
    const tightCap = Math.min(700, Math.max(90, tightDrum.radiusM * 0.42)) + 1e-4;
    for (let i = 0; i < nTight; i++) {
      expect(sTight.instances[i * SKY_BIRD_INSTANCE_FLOATS + 2] ?? 0).toBeLessThanOrEqual(tightCap);
    }

    const tinyDrum = makeCylinderRing({ circumferenceM: 1_280, radiusM: 150, bands: 1 });
    assertExactFloat32Parity(
      'oneill-tiny-drum-90m-floor',
      tinyDrum,
      { ts0: 0, s: 50, u: 0, h: 60 },
      0.0,
      1.5,
      2_000,
      1.0,
      384,
      detGround,
    );

    // 4. Even-ring dedup rings (cellsAround = 1, 2, 3, 4, 8)
    for (const circ of [300, 1_280, 1_920, 2_560, 5_120]) {
      assertExactFloat32Parity(
        `compact-circ-${circ}`,
        makeCylinderRing({ circumferenceM: circ, radiusM: circ / (Math.PI * 2), bands: 1 }),
        { ts0: 0, s: 50, u: 0, h: 120 },
        0.4,
        1.5,
        2_000,
        7.5,
        384,
        detGround,
      );
    }

    // 5. Saturated & multi-batch limits (maxBirds = 1, 12, 16, 17, 32, 384, 1200 > 960 WASM buffer)
    for (const limit of [1, 12, 16, 17, 32, 384, 1200]) {
      assertExactFloat32Parity(
        `limit-${limit}`,
        ring,
        { ts0: 4, s: 300, u: 0, h: 180 },
        0.5,
        2.5,
        4_000,
        19.0,
        limit,
        detGround,
      );
    }
  });

  it('handles -0, NaN, +/-Infinity, bad ground heights, extreme time fallback & deterministic fuzz sweep', () => {
    const ring = debugRing();
    const constGround: SkyFlockGroundSampler = () => 35;

    // -0 inputs
    assertExactFloat32Parity(
      'neg-zero',
      ring,
      { ts0: -0, s: -0, u: -0, h: -0 },
      -0,
      1.2,
      2_000,
      -0,
      384,
      () => -0,
    );

    // Non-finite cam / ring dimensions -> 0 birds cleanly
    const sOut = createSkyFlocksPackScratch();
    expect(
      packSkyFlocksInto(
        ring,
        { ts0: Number.NaN, s: 0, u: 0, h: 100 },
        0,
        1.2,
        2_000,
        0,
        sOut,
        constGround,
      ),
    ).toBe(0);
    expect(
      packSkyFlocksInto(
        ring,
        { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 100 },
        0,
        1.2,
        2_000,
        0,
        sOut,
        constGround,
      ),
    ).toBe(0);
    expect(
      packSkyFlocksInto(
        { ...ring, circumferenceM: Number.NaN },
        { ts0: 0, s: 0, u: 0, h: 100 },
        0,
        1.2,
        2_000,
        0,
        sOut,
        constGround,
      ),
    ).toBe(0);
    expect(
      packSkyFlocksInto(
        { ...ring, widthM: -100 },
        { ts0: 0, s: 0, u: 0, h: 100 },
        0,
        1.2,
        2_000,
        0,
        sOut,
        constGround,
      ),
    ).toBe(0);

    // Non-finite yaw, fov, drawDist, orbitTimeS, cylinder radiusM, and hostile groundSampler
    const hostileGround: SkyFlockGroundSampler = (_r, ts0) => {
      const m = Math.abs(Math.trunc(ts0)) % 4;
      if (m === 0) return Number.NaN;
      if (m === 1) return Number.NEGATIVE_INFINITY;
      if (m === 2) return -45;
      return Number.POSITIVE_INFINITY;
    };
    assertExactFloat32Parity(
      'non-finite-optionals',
      makeCylinderRing({ radiusM: Number.NaN }),
      { ts0: 1, s: 250, u: 100, h: 150 },
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      384,
      hostileGround,
    );

    // Huge orbitTimeS beyond Cody-Waite domain (> 1e7) falls back seamlessly to pure TS
    assertExactFloat32Parity(
      'huge-time-fallback',
      ring,
      { ts0: 1, s: 100, u: 50, h: 160 },
      0.3,
      1.2,
      2_000,
      1e10,
      384,
      constGround,
      false,
    );

    // Deterministic 32-trial fuzz sweep (LCG, zero Math.random)
    let state = 0x9e3779b9;
    const nextRand = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4_294_967_296;
    };
    const rings = [
      ring,
      makeCylinderRing({ bands: 6 }),
      makeCylinderRing({ bands: 1 }),
      makeGreatRing(),
    ];
    for (let t = 0; t < 32; t++) {
      const rSpec = rings[t % rings.length] ?? ring;
      const cam: RingPos = {
        ts0: Math.floor((nextRand() - 0.5) * 200),
        s: (nextRand() - 0.5) * 4_000,
        u: (nextRand() - 0.5) * rSpec.widthM * 0.7,
        h: 30 + nextRand() * 500,
      };
      const yaw = (nextRand() - 0.5) * Math.PI * 4;
      const fov = 0.4 + nextRand() * 2.0;
      const dist = 250 + nextRand() * 3_750;
      const timeS = (nextRand() - 0.5) * 200_000;
      assertExactFloat32Parity(`fuzz-${t}`, rSpec, cam, yaw, fov, dist, timeS, 384, constGround);
    }
  });

  it('meets Rule-9 normalisedMs budget caps via @arcward/perfkit (zero ratio assertions)', async () => {
    const ring = makeCylinderRing({ bands: 6, circumferenceM: 40_960, radiusM: 6_519 });
    const cam: RingPos = { ts0: 3, s: 412, u: 240, h: 180 };
    const scratchWasm = createSkyFlocksPackScratch();
    const scratchTs = createSkyFlocksPackScratch();
    const constGround: SkyFlockGroundSampler = () => 30;

    // 16x batch workload to measure pure kernel cost above timer floor.
    const wasmBench = await measureBudget(() => {
      let total = 0;
      for (let i = 0; i < 16; i++) {
        total += packSkyFlocksInto(
          ring,
          cam,
          0.3 + i * 0.05,
          1.35,
          3_200,
          15.0 + i * 0.25,
          scratchWasm,
          constGround,
        );
      }
      return total;
    });

    const tsBench = await measureBudget(() => {
      let total = 0;
      for (let i = 0; i < 16; i++) {
        total += packSkyFlocksIntoTs(
          ring,
          cam,
          0.3 + i * 0.05,
          1.35,
          3_200,
          15.0 + i * 0.25,
          scratchTs,
          constGround,
        );
      }
      return total;
    });

    console.info(
      `[sky-flocks-wasm] 16x pack (3.2 km, constGround): WASM=${wasmBench.ms.toFixed(4)} ms (norm=${wasmBench.normalisedMs.toFixed(4)} ms) vs TS=${tsBench.ms.toFixed(4)} ms (norm=${tsBench.normalisedMs.toFixed(4)} ms, runner=${wasmBench.runnerFactor.toFixed(2)})`,
    );

    // Real target < 0.8 ms for 16x batch (0.05 ms/call); 10x CI cap = 8.0 ms.
    expect(wasmBench.normalisedMs).toBeLessThan(8.0);
    expect(tsBench.normalisedMs).toBeLessThan(20.0);
  });
});
