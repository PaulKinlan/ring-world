// Differential 0-ULP / Uint32 bitwise parity, exact groundSampler call parity, pure-TS
// fallback, static 1-page memory & build.ts --check guard, and @arcward/perfkit measureBudget
// tests for `docks-kernel.wasm` (`starship-docks`, Paul Request #13, Refs #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createStarshipDocksPackScratch,
  packStarshipDocksInto,
  STARSHIP_DOCK_INSTANCE_FLOATS,
  type StarshipDockGroundSampler,
  type StarshipDocksPackResult,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { STARSHIP_DOCKS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeStarshipDocksWasmBase64,
  getStarshipDocksWasmBytes,
  getStarshipDocksWasmModule,
  getStarshipDocksWasmRuntime,
  resetStarshipDocksWasmForTest,
  STARSHIP_DOCKS_WASM_MAX_PAGES,
  setStarshipDocksWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeGreatRingSpec(): RingSpec {
  return {
    ...debugRing(),
    ringClass: 'great',
    seed: 0x1234_5678_9abc_def0n,
    radiusM: 150_000_000_000,
    circumferenceM: 942_477_796_076,
    widthM: 1_609_344_000,
    ends: 'rim',
    bands: 1,
  };
}

function makeOneillSpec(bands: number): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    ringClass: 'oneill',
    seed: 0x444f_434b_5041_44n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
    bands,
  };
}

function expectDocksBitExact(
  ring: RingSpec,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  sampler: StarshipDockGroundSampler,
): void {
  const wCalls: Array<[number, number, number]> = [];
  const tCalls: Array<[number, number, number]> = [];
  const wSampler: StarshipDockGroundSampler = (r, ts0, sOff, u) => {
    wCalls.push([ts0, sOff, u]);
    return sampler(r, ts0, sOff, u);
  };
  const tSampler: StarshipDockGroundSampler = (r, ts0, sOff, u) => {
    tCalls.push([ts0, sOff, u]);
    return sampler(r, ts0, sOff, u);
  };

  const wScratch = createStarshipDocksPackScratch();
  const tScratch = createStarshipDocksPackScratch();
  const wRes: StarshipDocksPackResult = { dockCount: 0, approachingCount: 0 };
  const tRes: StarshipDocksPackResult = { dockCount: 0, approachingCount: 0 };

  setStarshipDocksWasmDisabledForTest(false);
  const wCount = packStarshipDocksInto(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    wScratch,
    wSampler,
    wRes,
  );
  setStarshipDocksWasmDisabledForTest(true);
  const tCount = packStarshipDocksInto(
    ring,
    cam,
    camYaw,
    fovRad,
    drawDistanceM,
    tScratch,
    tSampler,
    tRes,
  );
  setStarshipDocksWasmDisabledForTest(false);

  // Exact groundSampler call count and coordinate parity!
  expect(wCalls.length).toBe(tCalls.length);
  for (let i = 0; i < wCalls.length; i++) {
    expect(wCalls[i]?.[0]).toBe(tCalls[i]?.[0]);
    expect(wCalls[i]?.[1]).toBe(tCalls[i]?.[1]);
    expect(wCalls[i]?.[2]).toBe(tCalls[i]?.[2]);
  }

  expect(wCount).toBe(tCount);
  expect(wRes).toEqual(tRes);

  const len = wCount * STARSHIP_DOCK_INSTANCE_FLOATS;
  const wBits = new Uint32Array(wScratch.instances.buffer, 0, len);
  const tBits = new Uint32Array(tScratch.instances.buffer, 0, len);
  for (let i = 0; i < len; i++) {
    expect(wBits[i]).toBe(tBits[i]);
  }
}

describe('docks-kernel WAT/WASM module for starship-docks (#736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setStarshipDocksWasmDisabledForTest(false);
    resetStarshipDocksWasmForTest();
  });

  it('is valid, <= 4,096 B, static 1-page (64 KiB), zero-import, atob-free decoded, and passes build.ts --check', () => {
    const runtimeBytes = getStarshipDocksWasmBytes();
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'docks-kernel.wasm')));
    expect(runtimeBytes.byteLength).toBeGreaterThan(0);
    expect(runtimeBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(runtimeBytes, diskBytes)).toBe(0);

    const decodedLut = decodeStarshipDocksWasmBase64(STARSHIP_DOCKS_KERNEL_WASM_B64);
    const decodedBuf = Buffer.from(STARSHIP_DOCKS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decodedLut, decodedBuf)).toBe(0);
    expect(Buffer.compare(runtimeBytes, decodedBuf)).toBe(0);

    expect(WebAssembly.validate(runtimeBytes)).toBe(true);
    const mod = getStarshipDocksWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
    }

    const rt = getStarshipDocksWasmRuntime();
    expect(rt).not.toBeNull();
    if (rt) {
      expect(rt.exports.mem.buffer.byteLength).toBe(STARSHIP_DOCKS_WASM_MAX_PAGES * 65_536);
    }

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or compile throws', () => {
    const ring = debugRing();
    const sBase = createStarshipDocksPackScratch();
    const rBase: StarshipDocksPackResult = { dockCount: 0, approachingCount: 0 };
    const cam: RingPos = { ts0: 14, s: 22, u: 42, h: 90 };
    const cBase = packStarshipDocksInto(ring, cam, 0.25, 1.2, 2600, sBase, () => 28.0, rBase);

    resetStarshipDocksWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getStarshipDocksWasmModule()).toBeNull();
    expect(getStarshipDocksWasmRuntime()).toBeNull();

    const sNoWasm = createStarshipDocksPackScratch();
    const rNoWasm: StarshipDocksPackResult = { dockCount: 0, approachingCount: 0 };
    const cNoWasm = packStarshipDocksInto(ring, cam, 0.25, 1.2, 2600, sNoWasm, () => 28.0, rNoWasm);
    expect(cNoWasm).toBe(cBase);
    expect(rNoWasm).toEqual(rBase);
    expect(sNoWasm.instances.subarray(0, cNoWasm * 16)).toEqual(
      sBase.instances.subarray(0, cBase * 16),
    );

    resetStarshipDocksWasmForTest();
    vi.stubGlobal('WebAssembly', {
      ...WebAssembly,
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    const sCsp = createStarshipDocksPackScratch();
    const cCsp = packStarshipDocksInto(ring, cam, 0.25, 1.2, 2600, sCsp, () => 28.0);
    expect(cCsp).toBe(cBase);
  });

  it('matches pure TS bit-for-bit across Open Ringworld, Great Ringworld (9.42e11 m), O’Neill Option A & B (bands 6 & 3), wrap seams, and NaN/±Inf/-0', () => {
    const open = debugRing();
    const great = makeGreatRingSpec();
    const oneillA = makeOneillSpec(1);
    const oneillB6 = makeOneillSpec(6);
    const oneillB3 = makeOneillSpec(3);

    const plateauAndOcean: StarshipDockGroundSampler = (_r, ts0, sOff, u) => {
      const absS = ts0 * 64 + sOff;
      // Vary terrain height across ocean (<0), low flats, slopes, and plateaus
      return 12 + Math.sin(absS * 0.008) * 18 + Math.cos(u * 0.01) * 8;
    };
    const flatLand: StarshipDockGroundSampler = () => 28.0;
    const mixedBadH: StarshipDockGroundSampler = (_r, ts0, sOff) =>
      (ts0 + Math.floor(sOff)) % 7 === 0 ? Number.NaN : 24.0;

    // 1. Open Ringworld across normal view, full FOV, and s = 0 / C wrap seams (including ts0 = tilesAround)
    const tilesAroundOpen = Math.round(open.circumferenceM / 64);
    expectDocksBitExact(open, { ts0: 14, s: 22, u: 42, h: 90 }, 0.35, 1.2, 2600, plateauAndOcean);
    expectDocksBitExact(open, { ts0: 0, s: 140, u: 0, h: 90 }, 0.2, Math.PI * 0.99, 2600, flatLand);
    expectDocksBitExact(
      open,
      { ts0: tilesAroundOpen - 1, s: 40, u: 0, h: 90 },
      0,
      1.4,
      2600,
      flatLand,
    );
    expectDocksBitExact(
      open,
      { ts0: tilesAroundOpen, s: 140, u: 0, h: 90 },
      0.2,
      1.2,
      2600,
      flatLand,
    );

    // 2. Great Ringworld (942,477,796,076 m) across wrap seams
    const greatLastTs = Math.floor((great.circumferenceM - 200) / 64);
    expectDocksBitExact(
      great,
      { ts0: greatLastTs, s: 32, u: 120, h: 90 },
      0.1,
      1.5,
      2600,
      flatLand,
    );
    expectDocksBitExact(
      great,
      { ts0: 0, s: 20, u: -120, h: 90 },
      -0.5,
      Math.PI * 0.99,
      2600,
      plateauAndOcean,
    );

    // 3. O'Neill Option A (bands = 1) & Option B (bands = 6 & odd bands = 3)
    expectDocksBitExact(oneillA, { ts0: 5, s: 10, u: 200, h: 80 }, 0.4, 1.3, 2600, flatLand);
    expectDocksBitExact(
      oneillB6,
      { ts0: 26, s: 42, u: 0, h: 80 },
      0.0,
      Math.PI * 0.99,
      2600,
      flatLand,
    );
    expectDocksBitExact(
      oneillB6,
      { ts0: 80, s: 0, u: 0, h: 80 },
      0.0,
      Math.PI * 0.99,
      2600,
      flatLand,
    );
    expectDocksBitExact(
      oneillB3,
      { ts0: 40, s: 10, u: 100, h: 80 },
      1.2,
      2.0,
      3200,
      plateauAndOcean,
    );

    // 4. NaN, ±Infinity, and -0 safety & parity
    expectDocksBitExact(open, { ts0: -0, s: -0, u: -0, h: 60 }, -0, 1.2, 2600, mixedBadH);
    const scratch = createStarshipDocksPackScratch();
    expect(
      packStarshipDocksInto(open, { ts0: 0, s: Number.NaN, u: 0, h: 80 }, 0, 1.2, 2600, scratch),
    ).toBe(0);
    expect(
      packStarshipDocksInto(
        open,
        { ts0: 0, s: 0, u: Number.POSITIVE_INFINITY, h: 80 },
        0,
        1.2,
        2600,
        scratch,
      ),
    ).toBe(0);
  });

  it('meets Rule-9 10x CPU budget (normalised < 5.0 ms) via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const scratch = createStarshipDocksPackScratch();
    const cam: RingPos = { ts0: 14, s: 22, u: 42, h: 120 };
    const flatLand: StarshipDockGroundSampler = () => 28.0;

    const bench = await measureBudget(
      () => {
        packStarshipDocksInto(ring, cam, 0.35, 1.2, 2600, scratch, flatLand);
      },
      { rounds: 5, warmups: 2, pauseMs: 5 },
    );

    console.log(
      `[starship-docks-wasm] pack: normalised=${bench.normalisedMs.toFixed(4)} ms (raw=${bench.ms.toFixed(4)} ms, factor=${bench.runnerFactor.toFixed(2)})`,
    );

    // Real budget <= 0.5 ms -> Rule-9 10x CI cap = 5.0 ms.
    expect(bench.normalisedMs).toBeLessThan(5.0);
  });
});
