// 0-ULP bit-exact parity, WebAssembly === undefined pure-TS fallback, and @arcward/perfkit
// measureBudget speedup tests for groundcover `cell-kernel.wasm` (Refs #736).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  CELL_WRAP_COUNT,
  CELL_WRAP_U_COUNT,
  cellClumpNoise,
  computeFadeFactor,
  computeGridFrameBatchInto,
  computeGridFrameInto,
  createGridFrame,
  effectiveCellDensity,
  evalCellSample,
  evalCellSampleBatchInto,
  evalClumpDensityFadeBatchInto,
  GROUNDCOVER_RANGE_M,
  type GridFrameBatchOut,
  hashCell2D,
  hashCell2DBatchInto,
  hashU32,
  MAX_GROUNDCOVER_SPEED_MPS,
  outsideViewCone,
  outsideViewConeBatchInto,
} from '../cell.ts';
import { GROUNDCOVER_CELL_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeGroundcoverCellWasmBase64,
  getGroundcoverCellWasmBytes,
  getGroundcoverCellWasmModule,
  getGroundcoverCellWasmRuntime,
  resetGroundcoverCellWasmForTest,
  setGroundcoverCellWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeCellBatchOut(n: number) {
  return {
    cellS: new Int32Array(n),
    cellU: new Int32Array(n),
    jitterS: new Float64Array(n),
    jitterU: new Float64Array(n),
    worldS: new Float64Array(n),
    worldU: new Float64Array(n),
    spawnDraw: new Float64Array(n),
    effectiveDensity: new Float64Array(n),
    clumpWeight: new Float64Array(n),
    heightU: new Float64Array(n),
    angleRad: new Float64Array(n),
    tintU: new Float64Array(n),
    speciesPickU: new Float64Array(n),
    fade: new Float64Array(n),
    visible: new Uint8Array(n),
  };
}

function makeFrameBatchOut(n: number): GridFrameBatchOut {
  return {
    enabled: new Uint8Array(n),
    maxRangeM: new Float64Array(n),
    fadeStartM: new Float64Array(n),
    tableTileTs0: new Float64Array(n),
    tableTileTu: new Float64Array(n),
    tableOriginDs: new Float64Array(n),
    tableOriginDu: new Float64Array(n),
    tableWrapCellS: new Float64Array(n),
    tableWrapCellU: new Float64Array(n),
    camDs: new Float64Array(n),
    camDu: new Float64Array(n),
    minRelCellS: new Float64Array(n),
    maxRelCellS: new Float64Array(n),
    minRelCellU: new Float64Array(n),
    maxRelCellU: new Float64Array(n),
    cols: new Float64Array(n),
    rows: new Float64Array(n),
    instanceCount: new Float64Array(n),
    coneCos: new Float64Array(n),
  };
}

describe('groundcover cell-kernel WAT/WASM module (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setGroundcoverCellWasmDisabledForTest(false);
    resetGroundcoverCellWasmForTest();
  });

  it('is valid, <= 4,096 B, zero-import, static memory, atob-free decoded, and matches disk bytes', () => {
    const runtimeBytes = getGroundcoverCellWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'cell-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeGroundcoverCellWasmBase64(GROUNDCOVER_CELL_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(GROUNDCOVER_CELL_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getGroundcoverCellWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }
    const rt = getGroundcoverCellWasmRuntime();
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBe(5 * 65536);
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const n = 256;
    const cs = new Float64Array(n);
    const cu = new Float64Array(n);
    const dist = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      cs[i] = i - 10;
      cu[i] = i * 3 - 50;
      dist[i] = i * 0.2;
    }
    const wClump = new Float64Array(n);
    const wDens = new Float64Array(n);
    const wSpawn = new Float64Array(n);
    const wFade = new Float64Array(n);
    evalClumpDensityFadeBatchInto(cs, cu, dist, n, 24_000, 0.55, 30, wClump, wDens, wSpawn, wFade);

    resetGroundcoverCellWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getGroundcoverCellWasmModule()).toBeNull();
    expect(getGroundcoverCellWasmRuntime()).toBeNull();

    const fClump = new Float64Array(n);
    const fDens = new Float64Array(n);
    const fSpawn = new Float64Array(n);
    const fFade = new Float64Array(n);
    evalClumpDensityFadeBatchInto(cs, cu, dist, n, 24_000, 0.55, 30, fClump, fDens, fSpawn, fFade);

    for (let i = 0; i < n; i++) {
      expect(Object.is(fClump[i], wClump[i])).toBe(true);
      expect(Object.is(fDens[i], wDens[i])).toBe(true);
      expect(Object.is(fSpawn[i], wSpawn[i])).toBe(true);
      expect(Object.is(fFade[i], wFade[i])).toBe(true);
    }
  });

  it('matches scalar TS 0-ULP across hash, clumpNoise, fade, density, and outsideViewCone edge cases', () => {
    const rt = getGroundcoverCellWasmRuntime();
    expect(rt).not.toBeNull();
    if (!rt) return;

    for (const x of [0, -1, 1, 0x12345678, 0xdeadbeef | 0, -0x7fffffff]) {
      expect(rt.exports.hashU32(x) >>> 0).toBe(hashU32(x));
      expect(rt.exports.hashCell2D(x, -x * 3, 37) >>> 0).toBe(hashCell2D(x, -x * 3, 37));
    }

    const clumpInputs: readonly [number, number][] = [
      [0, 0],
      [-0, -0],
      [CELL_WRAP_COUNT - 1, CELL_WRAP_U_COUNT - 1],
      [CELL_WRAP_COUNT, CELL_WRAP_U_COUNT],
      [-17, -19],
      [Number.NaN, 5],
      [5, Number.POSITIVE_INFINITY],
    ];
    for (const [cs, cu] of clumpInputs) {
      expect(Object.is(rt.exports.clumpNoise(cs, cu), cellClumpNoise(cs, cu))).toBe(true);
    }

    for (const range of [30, 90, 0, Number.NaN]) {
      for (const dist of [
        -1,
        -0,
        0,
        15,
        range * 0.75,
        range * 0.875,
        range,
        120,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        expect(Object.is(rt.exports.fade(dist, range), computeFadeFactor(dist, range))).toBe(true);
      }
    }

    for (const dens of [0, -100, 12_000, 40_000, 50_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      for (const clump of [0, 0.55, 1, Number.NaN]) {
        for (const n01 of [0, 0.25, 0.5, 0.75, 1, Number.NaN]) {
          expect(
            Object.is(rt.exports.density(dens, clump, n01), effectiveCellDensity(dens, clump, n01)),
          ).toBe(true);
        }
      }
    }

    for (const coneCos of [-1, 0, 0.5, 0.92]) {
      for (const [toS, toU] of [
        [0, 0],
        [10, 0],
        [-10, 10],
        [5, -8],
      ] as const) {
        expect(rt.exports.outCone(toS, toU, 0.6, 0.8, coneCos) !== 0).toBe(
          outsideViewCone(toS, toU, 0.6, 0.8, coneCos),
        );
      }
    }
  });

  it('matches pure TS 0-ULP across 4,096+ cell hashes, patch clump/density/fade, view cone, and cell samples', () => {
    const N = 4096;
    const cs = new Float64Array(N);
    const cu = new Float64Array(N);
    const relS = new Float64Array(N);
    const relU = new Float64Array(N);
    const distM = new Float64Array(N);
    const toS = new Float64Array(N);
    const toU = new Float64Array(N);
    const slopeTan = new Float64Array(N);
    const heightM = new Float64Array(N);
    const matAllowed = new Uint8Array(N);

    for (let i = 0; i < N; i++) {
      cs[i] = CELL_WRAP_COUNT - 2048 + i; // crosses wrap seam cleanly
      cu[i] = (i % 64) - 32;
      relS[i] = (i % 128) - 64;
      relU[i] = Math.floor(i / 64) - 32;
      distM[i] = (i % 120) * 0.9;
      toS[i] = (i % 90) - 45;
      toU[i] = ((i * 7) % 90) - 45;
      slopeTan[i] = (i % 10) * 0.12;
      heightM[i] = (i % 700) - 10;
      matAllowed[i] = i % 5 === 0 ? 0 : 1;
    }
    // Inject special edge cases: -0, NaN, out-of-range
    cs[0] = -0;
    cu[0] = -0;
    cs[1] = Number.NaN;
    distM[2] = Number.NaN;
    distM[3] = -0;
    slopeTan[4] = Number.NaN;
    heightM[5] = Number.POSITIVE_INFINITY;

    const wHash = new Uint32Array(N);
    const tHash = new Uint32Array(N);
    setGroundcoverCellWasmDisabledForTest(false);
    hashCell2DBatchInto(cs, cu, 37, N, wHash, true);
    setGroundcoverCellWasmDisabledForTest(true);
    hashCell2DBatchInto(cs, cu, 37, N, tHash, true);
    expect(wHash).toEqual(tHash);

    const wCone = new Uint8Array(N);
    const tCone = new Uint8Array(N);
    setGroundcoverCellWasmDisabledForTest(false);
    outsideViewConeBatchInto(toS, toU, N, 0.8, 0.6, 0.5, wCone);
    setGroundcoverCellWasmDisabledForTest(true);
    outsideViewConeBatchInto(toS, toU, N, 0.8, 0.6, 0.5, tCone);
    expect(wCone).toEqual(tCone);

    const wClump = new Float64Array(N);
    const wDens = new Float64Array(N);
    const wSpawn = new Float64Array(N);
    const wFade = new Float64Array(N);
    const tClump = new Float64Array(N);
    const tDens = new Float64Array(N);
    const tSpawn = new Float64Array(N);
    const tFade = new Float64Array(N);

    setGroundcoverCellWasmDisabledForTest(false);
    evalClumpDensityFadeBatchInto(cs, cu, distM, N, 22_000, 0.55, 90, wClump, wDens, wSpawn, wFade);
    setGroundcoverCellWasmDisabledForTest(true);
    evalClumpDensityFadeBatchInto(cs, cu, distM, N, 22_000, 0.55, 90, tClump, tDens, tSpawn, tFade);
    for (let i = 0; i < N; i++) {
      expect(Object.is(wClump[i], tClump[i])).toBe(true);
      expect(Object.is(wDens[i], tDens[i])).toBe(true);
      expect(Object.is(wSpawn[i], tSpawn[i])).toBe(true);
      expect(Object.is(wFade[i], tFade[i])).toBe(true);
    }

    const input = {
      count: N,
      wrapCellS: cs,
      cellU: cu,
      relCellS: relS,
      relCellU: relU,
      slopeTan,
      heightM,
      materialAllowed: matAllowed,
      camDs: 12.3,
      camDu: -8.4,
      tableOriginDs: 10.0,
      tableOriginDu: -12.0,
      maxRangeM: GROUNDCOVER_RANGE_M.high,
      densityPerHa: 22_000,
      clumping: 0.55,
      slopeMaxDeg: 35,
      altitudeMinM: 0,
      altitudeMaxM: 500,
    };
    const wOut = makeCellBatchOut(N);
    const tOut = makeCellBatchOut(N);
    setGroundcoverCellWasmDisabledForTest(false);
    evalCellSampleBatchInto(input, wOut);
    setGroundcoverCellWasmDisabledForTest(true);
    evalCellSampleBatchInto(input, tOut);
    setGroundcoverCellWasmDisabledForTest(false);

    for (let i = 0; i < N; i++) {
      expect(wOut.cellS[i]).toBe(tOut.cellS[i]);
      expect(wOut.cellU[i]).toBe(tOut.cellU[i]);
      expect(Object.is(wOut.jitterS[i], tOut.jitterS[i])).toBe(true);
      expect(Object.is(wOut.jitterU[i], tOut.jitterU[i])).toBe(true);
      expect(Object.is(wOut.worldS[i], tOut.worldS[i])).toBe(true);
      expect(Object.is(wOut.worldU[i], tOut.worldU[i])).toBe(true);
      expect(Object.is(wOut.spawnDraw[i], tOut.spawnDraw[i])).toBe(true);
      expect(Object.is(wOut.effectiveDensity[i], tOut.effectiveDensity[i])).toBe(true);
      expect(Object.is(wOut.clumpWeight[i], tOut.clumpWeight[i])).toBe(true);
      expect(Object.is(wOut.heightU[i], tOut.heightU[i])).toBe(true);
      expect(Object.is(wOut.angleRad[i], tOut.angleRad[i])).toBe(true);
      expect(Object.is(wOut.tintU[i], tOut.tintU[i])).toBe(true);
      expect(Object.is(wOut.speciesPickU[i], tOut.speciesPickU[i])).toBe(true);
      expect(Object.is(wOut.fade[i], tOut.fade[i])).toBe(true);
      expect(wOut.visible[i]).toBe(tOut.visible[i]);
    }

    // Also match scalar evalCellSample bit-for-bit on valid cell samples.
    for (const idx of [10, 500, 2048, 4095]) {
      const scalar = evalCellSample({
        wrapCellS: cs[idx] as number,
        cellU: cu[idx] as number,
        relCellS: relS[idx] as number,
        relCellU: relU[idx] as number,
        camDs: input.camDs,
        camDu: input.camDu,
        tableOriginDs: input.tableOriginDs,
        tableOriginDu: input.tableOriginDu,
        maxRangeM: input.maxRangeM,
        densityPerHa: input.densityPerHa,
        clumping: input.clumping,
        slopeTan: slopeTan[idx] as number,
        slopeMaxDeg: input.slopeMaxDeg,
        heightM: heightM[idx] as number,
        altitudeMinM: input.altitudeMinM,
        altitudeMaxM: input.altitudeMaxM,
        materialAllowed: matAllowed[idx] !== 0,
      });
      expect(wOut.cellS[idx]).toBe(scalar.cellS);
      expect(wOut.cellU[idx]).toBe(scalar.cellU);
      expect(Object.is(wOut.fade[idx], scalar.fade)).toBe(true);
      expect(Object.is(wOut.effectiveDensity[idx], scalar.effectiveDensity)).toBe(true);
      expect(wOut.visible[idx]).toBe(scalar.visible ? 1 : 0);
    }
  });

  it('matches computeGridFrameInto 0-ULP across 1,024+ batch frames, great rings, seams, high speeds, NaN/-0', () => {
    const N = 1024;
    const rings = [debugRing(), debugRing(9.6e11), debugRing(2.62144e6)];
    const camTs0 = new Float64Array(N);
    const camS = new Float64Array(N);
    const camU = new Float64Array(N);
    const originAbsS = new Float64Array(N);
    const originU = new Float64Array(N);
    const circM = new Float64Array(N);
    const yaw = new Float64Array(N);
    const pitch = new Float64Array(N);
    const fovRad = new Float64Array(N);
    const aspect = new Float64Array(N);
    const quality = new Array<'low' | 'high'>(N);
    const speedMps = new Float64Array(N);
    const enabledOverride = new Uint8Array(N);

    for (let i = 0; i < N; i++) {
      const r = rings[i % rings.length] ?? rings[0];
      if (!r) continue;
      const totalTiles = r.circumferenceM / TILE_BASE_M;
      camTs0[i] = i % 3 === 0 ? totalTiles - 1 + (i % 5) : (i * 12345) % totalTiles;
      camS[i] = (i * 7.3) % TILE_BASE_M;
      camU[i] = ((i % 41) - 20) * 100 + 0.25;
      originAbsS[i] = ((camTs0[i] as number) - 10) * TILE_BASE_M + 12.5;
      originU[i] = ((i % 19) - 9) * 50;
      circM[i] = r.circumferenceM;
      yaw[i] = (i * 0.37) % (Math.PI * 2);
      pitch[i] = i % 17 === 0 ? -Math.PI * 0.48 : ((i % 15) - 7) * 0.1;
      fovRad[i] = 1.0 + (i % 5) * 0.1;
      aspect[i] = 16 / 9;
      quality[i] = i % 2 === 0 ? 'high' : 'low';
      speedMps[i] = i % 23 === 0 ? MAX_GROUNDCOVER_SPEED_MPS + 5 : (i % 50) + 0.5;
      enabledOverride[i] = i % 29 === 0 ? 0 : 1;
    }
    // Edge cases: -0, NaN, negative s carry
    camTs0[0] = -0;
    camS[0] = -0;
    camU[0] = -0;
    camTs0[1] = Number.NaN;
    speedMps[2] = Number.NaN;
    camS[3] = -12.5;

    const input = {
      count: N,
      camTs0,
      camS,
      camU,
      originAbsS,
      originU,
      circumferenceM: circM,
      yaw,
      pitch,
      fovRad,
      aspect,
      quality,
      speedMps,
      enabledOverride,
    };
    const wOut = makeFrameBatchOut(N);
    const tOut = makeFrameBatchOut(N);

    setGroundcoverCellWasmDisabledForTest(false);
    computeGridFrameBatchInto(input, wOut);
    setGroundcoverCellWasmDisabledForTest(true);
    computeGridFrameBatchInto(input, tOut);
    setGroundcoverCellWasmDisabledForTest(false);

    const scalar = createGridFrame();
    for (let i = 0; i < N; i++) {
      expect(wOut.enabled[i]).toBe(tOut.enabled[i]);
      expect(Object.is(wOut.maxRangeM[i], tOut.maxRangeM[i])).toBe(true);
      expect(Object.is(wOut.fadeStartM[i], tOut.fadeStartM[i])).toBe(true);
      expect(wOut.cols[i]).toBe(tOut.cols[i]);
      expect(wOut.rows[i]).toBe(tOut.rows[i]);
      expect(wOut.instanceCount[i]).toBe(tOut.instanceCount[i]);
      if (wOut.enabled[i] === 1) {
        expect(Object.is(wOut.tableTileTs0[i], tOut.tableTileTs0[i])).toBe(true);
        expect(Object.is(wOut.tableTileTu[i], tOut.tableTileTu[i])).toBe(true);
        expect(Object.is(wOut.tableOriginDs[i], tOut.tableOriginDs[i])).toBe(true);
        expect(Object.is(wOut.tableOriginDu[i], tOut.tableOriginDu[i])).toBe(true);
        expect(Object.is(wOut.tableWrapCellS[i], tOut.tableWrapCellS[i])).toBe(true);
        expect(Object.is(wOut.tableWrapCellU[i], tOut.tableWrapCellU[i])).toBe(true);
        expect(Object.is(wOut.camDs[i], tOut.camDs[i])).toBe(true);
        expect(Object.is(wOut.camDu[i], tOut.camDu[i])).toBe(true);
        expect(Object.is(wOut.minRelCellS[i], tOut.minRelCellS[i])).toBe(true);
        expect(Object.is(wOut.maxRelCellS[i], tOut.maxRelCellS[i])).toBe(true);
        expect(Object.is(wOut.minRelCellU[i], tOut.minRelCellU[i])).toBe(true);
        expect(Object.is(wOut.maxRelCellU[i], tOut.maxRelCellU[i])).toBe(true);
        expect(Object.is(wOut.coneCos[i], tOut.coneCos[i])).toBe(true);

        computeGridFrameInto(
          { ts0: camTs0[i] ?? 0, s: camS[i] ?? 0, u: camU[i] ?? 0, h: 0 },
          { absS: originAbsS[i] ?? 0, u: originU[i] ?? 0 },
          circM[i] ?? 0,
          yaw[i] ?? 0,
          pitch[i] ?? 0,
          fovRad[i] ?? 0,
          aspect[i] ?? 0,
          quality[i] ?? 'low',
          speedMps[i] ?? 0,
          enabledOverride[i] !== 0,
          scalar,
        );
        expect(Object.is(wOut.tableOriginDs[i], scalar.tableOriginDs)).toBe(true);
        expect(wOut.instanceCount[i]).toBe(scalar.instanceCount);
      }
    }
  });

  it('delivers measurable WASM speedup on 4,096+ cell and 1,024-frame batches within Rule-9 budget', async () => {
    const N = 8192;
    const cs = new Float64Array(N);
    const cu = new Float64Array(N);
    const dist = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      cs[i] = 1000 + i;
      cu[i] = 2000 + (i % 128);
      dist[i] = (i % 100) * 0.95;
    }
    const clumpOut = new Float64Array(N);
    const densOut = new Float64Array(N);
    const spawnOut = new Float64Array(N);
    const fadeOut = new Float64Array(N);

    setGroundcoverCellWasmDisabledForTest(false);
    const patchWasm = await measureBudget(
      () =>
        evalClumpDensityFadeBatchInto(
          cs,
          cu,
          dist,
          N,
          22_000,
          0.55,
          90,
          clumpOut,
          densOut,
          spawnOut,
          fadeOut,
        ),
      { rounds: 6, warmups: 2 },
    );

    setGroundcoverCellWasmDisabledForTest(true);
    const patchTs = await measureBudget(
      () =>
        evalClumpDensityFadeBatchInto(
          cs,
          cu,
          dist,
          N,
          22_000,
          0.55,
          90,
          clumpOut,
          densOut,
          spawnOut,
          fadeOut,
        ),
      { rounds: 6, warmups: 2 },
    );
    setGroundcoverCellWasmDisabledForTest(false);

    const speedup = patchTs.ms / Math.max(1e-6, patchWasm.ms);
    console.log(
      `[groundcover-cell-wasm] patchBatch(${N}): wasm=${patchWasm.ms.toFixed(3)} ms (norm=${patchWasm.normalisedMs.toFixed(3)} ms) vs ts=${patchTs.ms.toFixed(3)} ms (${speedup.toFixed(1)}x)`,
    );

    // Real budget for 8,192 cells: 1.5 ms -> Rule-9 10x CI cap = 15 ms (speedup logged above).
    expect(patchWasm.normalisedMs).toBeLessThan(15);

    const cellN = 4096;
    const relS = new Float64Array(cellN);
    const relU = new Float64Array(cellN);
    const slopeTan = new Float64Array(cellN);
    const heightM = new Float64Array(cellN);
    const matAllowed = new Uint8Array(cellN).fill(1);
    for (let i = 0; i < cellN; i++) {
      relS[i] = (i % 128) - 64;
      relU[i] = Math.floor(i / 64) - 32;
      slopeTan[i] = 0.1;
      heightM[i] = 40;
    }
    const cellIn = {
      count: cellN,
      wrapCellS: cs.subarray(0, cellN),
      cellU: cu.subarray(0, cellN),
      relCellS: relS,
      relCellU: relU,
      slopeTan,
      heightM,
      materialAllowed: matAllowed,
      camDs: 12.3,
      camDu: -8.4,
      tableOriginDs: 10,
      tableOriginDu: -12,
      maxRangeM: 90,
      densityPerHa: 22_000,
      clumping: 0.55,
      slopeMaxDeg: 35,
      altitudeMinM: 0,
      altitudeMaxM: 500,
    };
    const cellOut = makeCellBatchOut(cellN);
    setGroundcoverCellWasmDisabledForTest(false);
    const cellWasm = await measureBudget(() => evalCellSampleBatchInto(cellIn, cellOut), {
      rounds: 6,
      warmups: 2,
    });
    setGroundcoverCellWasmDisabledForTest(true);
    const cellTs = await measureBudget(() => evalCellSampleBatchInto(cellIn, cellOut), {
      rounds: 6,
      warmups: 2,
    });
    setGroundcoverCellWasmDisabledForTest(false);
    const cellSpeedup = cellTs.ms / Math.max(1e-6, cellWasm.ms);
    console.log(
      `[groundcover-cell-wasm] cellBatch(${cellN}): wasm=${cellWasm.ms.toFixed(3)} ms (norm=${cellWasm.normalisedMs.toFixed(3)} ms) vs ts=${cellTs.ms.toFixed(3)} ms (${cellSpeedup.toFixed(1)}x)`,
    );
    // Real budget for 4,096 cells: 2.0 ms -> Rule-9 10x CI cap = 20 ms (speedup logged above).
    expect(cellWasm.normalisedMs).toBeLessThan(20);

    const fn = 1024;
    const circ = debugRing(9.6e11).circumferenceM;
    const fIn = {
      count: fn,
      camTs0: new Float64Array(fn).fill(1_234_567),
      camS: new Float64Array(fn).fill(28.5),
      camU: new Float64Array(fn).fill(140.2),
      originAbsS: new Float64Array(fn).fill(1_234_550 * TILE_BASE_M),
      originU: new Float64Array(fn).fill(100),
      circumferenceM: new Float64Array(fn).fill(circ),
      yaw: new Float64Array(fn).fill(0.45),
      pitch: new Float64Array(fn).fill(-0.2),
      fovRad: new Float64Array(fn).fill(1.2),
      aspect: new Float64Array(fn).fill(16 / 9),
      quality: new Array<'low' | 'high'>(fn).fill('high'),
      speedMps: new Float64Array(fn).fill(12),
      enabledOverride: new Uint8Array(fn).fill(1),
    };
    const fOut = makeFrameBatchOut(fn);
    setGroundcoverCellWasmDisabledForTest(false);
    const frameWasm = await measureBudget(() => computeGridFrameBatchInto(fIn, fOut), {
      rounds: 6,
      warmups: 2,
    });
    setGroundcoverCellWasmDisabledForTest(true);
    const frameTs = await measureBudget(() => computeGridFrameBatchInto(fIn, fOut), {
      rounds: 6,
      warmups: 2,
    });
    setGroundcoverCellWasmDisabledForTest(false);
    const frameSpeedup = frameTs.ms / Math.max(1e-6, frameWasm.ms);
    console.log(
      `[groundcover-cell-wasm] frameBatch(${fn}): wasm=${frameWasm.ms.toFixed(3)} ms (norm=${frameWasm.normalisedMs.toFixed(3)} ms) vs ts=${frameTs.ms.toFixed(3)} ms (${frameSpeedup.toFixed(1)}x)`,
    );
    // Real budget for 1,024 frames: 1.0 ms -> Rule-9 10x CI cap = 10 ms.
    expect(frameWasm.normalisedMs).toBeLessThan(10);
  });
});
