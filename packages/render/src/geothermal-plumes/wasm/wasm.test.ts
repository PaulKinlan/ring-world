// Differential 0-ULP parity, pure-TS fallback, and Rule-9 measureBudget verification
// for `geothermal-plumes-kernel.wasm` (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createGeothermalPackScratch,
  GEOTHERMAL_DEFAULT_DRAW_DIST_M,
  GEOTHERMAL_PUFF_FLOATS,
  type GeothermalGroundSampler,
  packGeothermalPlumesInto,
  packGeothermalPlumesIntoTs,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { GEOTHERMAL_PLUMES_KERNEL_WASM_B64, GEOTHERMAL_PLUMES_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeGeothermalPlumesWasmBase64,
  GEOTHERMAL_PLUMES_WASM_MAX_PUFFS,
  getGeothermalPlumesWasmBytes,
  getGeothermalPlumesWasmRuntime,
  resetGeothermalPlumesWasmCacheForTests,
  setForceGeothermalPlumesWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectPlumesBitExact(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  plumeTimeS: number,
  sampler: GeothermalGroundSampler,
  label: string,
): number {
  const sW = createGeothermalPackScratch();
  const sT = createGeothermalPackScratch();
  const wCount = packGeothermalPlumesInto(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    plumeTimeS,
    sW,
    sampler,
  );
  const tCount = packGeothermalPlumesIntoTs(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    plumeTimeS,
    sT,
    sampler,
  );
  expect(wCount, `${label} count`).toBe(tCount);
  const floatCount = wCount * GEOTHERMAL_PUFF_FLOATS;
  const wBits = new Uint32Array(sW.instances.buffer, sW.instances.byteOffset, floatCount);
  const tBits = new Uint32Array(sT.instances.buffer, sT.instances.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    expect(wBits[i], `${label} float[${i}]`).toBe(tBits[i]);
  }
  return wCount;
}

describe('geothermal-plumes-kernel WAT/WASM module (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setForceGeothermalPlumesWasmFallback(false);
    resetGeothermalPlumesWasmCacheForTests();
  });

  it('is <= 4,096 B, zero-import, static 1-page memory, atob-free decoded, and passes --check', () => {
    const bytes = getGeothermalPlumesWasmBytes();
    const diskBytes = readFileSync(join(wasmDir, 'geothermal-plumes-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBe(GEOTHERMAL_PLUMES_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(
      Buffer.compare(Buffer.from(GEOTHERMAL_PLUMES_KERNEL_WASM_B64, 'base64'), diskBytes),
    ).toBe(0);

    vi.stubGlobal('atob', undefined);
    expect(
      Buffer.compare(
        decodeGeothermalPlumesWasmBase64(GEOTHERMAL_PLUMES_KERNEL_WASM_B64),
        diskBytes,
      ),
    ).toBe(0);

    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('evalVent');
    expect(exportNames).toContain('emitPlume');

    const rt = getGeothermalPlumesWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or scratch exceeds max puffs', () => {
    const ring = debugRing();
    const volcanic: GeothermalGroundSampler = () => 115.0;
    const cam: RingPos = { ts0: 0, s: 140, u: 0, h: 130 };
    const sBase = createGeothermalPackScratch();
    const nWasm = packGeothermalPlumesInto(
      ring,
      cam,
      0.2,
      1.2,
      GEOTHERMAL_DEFAULT_DRAW_DIST_M,
      12.5,
      sBase,
      volcanic,
    );
    expect(nWasm).toBeGreaterThan(20);

    resetGeothermalPlumesWasmCacheForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getGeothermalPlumesWasmRuntime()).toBeNull();

    const sFb = createGeothermalPackScratch();
    const nFb = packGeothermalPlumesInto(
      ring,
      cam,
      0.2,
      1.2,
      GEOTHERMAL_DEFAULT_DRAW_DIST_M,
      12.5,
      sFb,
      volcanic,
    );
    expect(nFb).toBe(nWasm);
    const wBits = new Uint32Array(
      sBase.instances.buffer,
      sBase.instances.byteOffset,
      nWasm * GEOTHERMAL_PUFF_FLOATS,
    );
    const fBits = new Uint32Array(
      sFb.instances.buffer,
      sFb.instances.byteOffset,
      nFb * GEOTHERMAL_PUFF_FLOATS,
    );
    for (let i = 0; i < wBits.length; i++) {
      expect(fBits[i]).toBe(wBits[i]);
    }

    // Oversized scratch > 1,024 puffs cleanly triggers TS fallback.
    vi.unstubAllGlobals();
    resetGeothermalPlumesWasmCacheForTests();
    const sBigW = createGeothermalPackScratch(GEOTHERMAL_PLUMES_WASM_MAX_PUFFS + 64);
    const sBigT = createGeothermalPackScratch(GEOTHERMAL_PLUMES_WASM_MAX_PUFFS + 64);
    const nw = packGeothermalPlumesInto(ring, cam, 0.2, 2.8, 7000, 12.5, sBigW, volcanic);
    const nt = packGeothermalPlumesIntoTs(ring, cam, 0.2, 2.8, 7000, 12.5, sBigT, volcanic);
    expect(nw).toBe(nt);
  });

  it('matches pure-TS 0-ULP bit-for-bit across open rings, Great Ringworld seams, O’Neill bands, and edge cases', () => {
    const openRing = debugRing();
    const volcanic: GeothermalGroundSampler = (_r, ts0, sOff, u) =>
      85 + 45 * Math.sin((ts0 * TILE_BASE_M + sOff) * 0.004) + Math.cos(u * 0.005) * 20;
    const basin: GeothermalGroundSampler = () => 40.0;
    const tilesAround = Math.round(openRing.circumferenceM / TILE_BASE_M);

    for (const cam of [
      { ts0: 0, s: 140, u: 0, h: 130 },
      { ts0: tilesAround, s: 140, u: 0, h: 130 },
      { ts0: -1, s: -25, u: -400, h: 90 },
      { ts0: tilesAround - 2, s: 48, u: 1200, h: 180 },
    ] as const) {
      for (const timeS of [0, 12.5, 432.1]) {
        expectPlumesBitExact(
          openRing,
          cam,
          0.25,
          1.2,
          GEOTHERMAL_DEFAULT_DRAW_DIST_M,
          timeS,
          volcanic,
          `open-ts${cam.ts0}-t=${timeS}`,
        );
      }
      expectPlumesBitExact(openRing, cam, 1.8, 2.4, 3000, 7.5, basin, `basin-ts${cam.ts0}`);
    }

    const greatRing = ringSpecFromName('great-geothermal', presets.great).spec;
    const greatTilesAround = Math.round(greatRing.circumferenceM / TILE_BASE_M);
    for (const cam of [
      { ts0: 0, s: 32, u: 0, h: 120 },
      { ts0: greatTilesAround - 1, s: 55, u: 800, h: 140 },
    ] as const) {
      const nGreat = expectPlumesBitExact(
        greatRing,
        cam,
        0,
        1.4,
        GEOTHERMAL_DEFAULT_DRAW_DIST_M,
        9.0,
        volcanic,
        `great-ts${cam.ts0}`,
      );
      expect(nGreat).toBeGreaterThan(0);
    }

    const cylBase: RingSpec = {
      ...openRing,
      seed: 0x4f4e45494c4cn,
      ends: 'caps',
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 32_000,
    };
    for (const bands of [0, 3, 4, 6]) {
      const cyl: RingSpec = { ...cylBase, bands };
      for (let sPos = 0; sPos < cyl.circumferenceM; sPos += 2_048) {
        expectPlumesBitExact(
          cyl,
          { ts0: 0, s: sPos, u: 0, h: 140 },
          0,
          Math.PI * 0.99,
          4000,
          4.0,
          () => 95.0,
          `cyl-b${bands}-s${sPos}`,
        );
      }
    }

    // Edge cases: water/below 3.5m, NaN, -0, zero circ
    expect(
      expectPlumesBitExact(
        openRing,
        { ts0: 0, s: -0, u: -0, h: 50 },
        -0,
        Number.NaN,
        Number.NaN,
        Number.NaN,
        () => -8.0,
        'water-neg-zero',
      ),
    ).toBe(0);
    expect(
      expectPlumesBitExact(
        openRing,
        { ts0: 0, s: 120, u: 0, h: 40 },
        0,
        1.2,
        4000,
        5.0,
        () => Number.NaN,
        'nan-ground',
      ),
    ).toBe(0);
    expect(
      expectPlumesBitExact(
        { ...openRing, circumferenceM: 0 },
        { ts0: 0, s: 0, u: 0, h: 50 },
        0,
        1.2,
        4000,
        5.0,
        volcanic,
        'zero-circ',
      ),
    ).toBe(0);
  });

  it('meets Rule-9 10x CPU pack budget via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const cam: RingPos = { ts0: 0, s: 140, u: 0, h: 130 };
    const volcanic: GeothermalGroundSampler = () => 115.0;
    const sW = createGeothermalPackScratch();
    const sT = createGeothermalPackScratch();

    const wasmBench = await measureBudget(
      () =>
        packGeothermalPlumesInto(
          ring,
          cam,
          0.2,
          1.2,
          GEOTHERMAL_DEFAULT_DRAW_DIST_M,
          12.5,
          sW,
          volcanic,
        ),
      { rounds: 10, warmups: 3 },
    );
    const tsBench = await measureBudget(
      () =>
        packGeothermalPlumesIntoTs(
          ring,
          cam,
          0.2,
          1.2,
          GEOTHERMAL_DEFAULT_DRAW_DIST_M,
          12.5,
          sT,
          volcanic,
        ),
      { rounds: 10, warmups: 3 },
    );

    console.log(
      `[geothermal-plumes-wasm] wasm=${wasmBench.ms.toFixed(4)} ms (norm=${wasmBench.normalisedMs.toFixed(4)} ms, factor=${wasmBench.runnerFactor.toFixed(2)}) vs ts=${tsBench.ms.toFixed(4)} ms`,
    );

    // Real budget < 0.25 ms -> Rule-9 10x CI cap = 2.5 ms.
    expect(wasmBench.normalisedMs).toBeLessThan(2.5);
  });
});
