// Differential 0-ULP parity, pure-TS fallback, and Rule-9 measureBudget verification
// for `blossom-drift-kernel.wasm` (#736, #2873).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  BLOSSOM_DRIFT_INSTANCE_FLOATS,
  type BlossomDriftScratch,
  type BlossomHeightSampler,
  computeBlossomCeilingM,
  createBlossomDriftScratch,
  defaultBlossomHeightSampler,
  packBlossomDriftInto,
  packBlossomDriftIntoTs,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { BLOSSOM_DRIFT_KERNEL_WASM_B64, BLOSSOM_DRIFT_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  BLOSSOM_DRIFT_WASM_MAX_CAP,
  decodeBlossomDriftWasmBase64,
  getBlossomDriftWasmBytes,
  getBlossomDriftWasmRuntime,
  resetBlossomDriftWasmCacheForTests,
  setForceBlossomDriftWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function expectInstancesBitExact(
  a: Float32Array,
  b: Float32Array,
  visibleCount: number,
  label: string,
): void {
  const floatCount = visibleCount * BLOSSOM_DRIFT_INSTANCE_FLOATS;
  const aBits = new Uint32Array(a.buffer, a.byteOffset, floatCount);
  const bBits = new Uint32Array(b.buffer, b.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    expect(aBits[i], `${label} float[${i}]`).toBe(bBits[i]);
  }
}

function expectAnchorsBitExact(
  wasmScratch: BlossomDriftScratch,
  tsScratch: BlossomDriftScratch,
  label: string,
): void {
  expect(wasmScratch.anchorCount, `${label} anchorCount`).toBe(tsScratch.anchorCount);
  const count = wasmScratch.anchorCount;
  const wAbsBits = new BigUint64Array(
    wasmScratch.anchorAbsS.buffer,
    wasmScratch.anchorAbsS.byteOffset,
    count,
  );
  const tAbsBits = new BigUint64Array(
    tsScratch.anchorAbsS.buffer,
    tsScratch.anchorAbsS.byteOffset,
    count,
  );
  for (let i = 0; i < count; i++) {
    expect(wAbsBits[i], `${label} anchorAbsS[${i}]`).toBe(tAbsBits[i]);
    expect(Object.is(wasmScratch.anchorU[i], tsScratch.anchorU[i]), `${label} anchorU[${i}]`).toBe(
      true,
    );
    expect(
      Object.is(wasmScratch.anchorGroundH[i], tsScratch.anchorGroundH[i]),
      `${label} anchorGroundH[${i}]`,
    ).toBe(true);
    expect(
      Object.is(wasmScratch.anchorPhaseRad[i], tsScratch.anchorPhaseRad[i]),
      `${label} anchorPhaseRad[${i}]`,
    ).toBe(true);
    expect(wasmScratch.anchorKind[i], `${label} anchorKind[${i}]`).toBe(tsScratch.anchorKind[i]);
  }
}

function expectPackBitExact(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  sampler: BlossomHeightSampler,
  wasmScratch: BlossomDriftScratch,
  tsScratch: BlossomDriftScratch,
  label: string,
): number {
  const wCount = packBlossomDriftInto(ring, camAbsS, camU, sampler, wasmScratch);
  const tCount = packBlossomDriftIntoTs(ring, camAbsS, camU, sampler, tsScratch);
  expect(wCount, `${label} visible`).toBe(tCount);
  expect(wasmScratch.lastCacheHit, `${label} lastCacheHit`).toBe(tsScratch.lastCacheHit);
  expect(wasmScratch.lastProbeCount, `${label} lastProbeCount`).toBe(tsScratch.lastProbeCount);
  expectAnchorsBitExact(wasmScratch, tsScratch, label);
  expectInstancesBitExact(wasmScratch.instances, tsScratch.instances, wCount, label);
  return wCount;
}

describe('blossom-drift-kernel WAT/WASM module (#736, #2873)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setForceBlossomDriftWasmFallback(false);
    resetBlossomDriftWasmCacheForTests();
  });

  it('is <= 4,096 B, zero-import, static 1-page memory, atob-free decoded, and passes --check', () => {
    const bytes = getBlossomDriftWasmBytes();
    const diskBytes = readFileSync(join(wasmDir, 'blossom-drift-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBe(BLOSSOM_DRIFT_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(Buffer.compare(Buffer.from(BLOSSOM_DRIFT_KERNEL_WASM_B64, 'base64'), diskBytes)).toBe(0);

    vi.stubGlobal('atob', undefined);
    expect(
      Buffer.compare(decodeBlossomDriftWasmBase64(BLOSSOM_DRIFT_KERNEL_WASM_B64), diskBytes),
    ).toBe(0);

    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('beginRebuild');
    expect(exportNames).toContain('isWindowStrip');
    expect(exportNames).toContain('emitCell');
    expect(exportNames).toContain('packVisible');

    const rt = getBlossomDriftWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is unavailable or capacity exceeds WASM limit', () => {
    const ring = debugRing();
    const woodland: BlossomHeightSampler = () => 45;
    const wasmScratch = createBlossomDriftScratch();
    const wasmVisible = packBlossomDriftInto(ring, 1200, 0, woodland, wasmScratch);
    expect(wasmVisible).toBeGreaterThan(40);

    resetBlossomDriftWasmCacheForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getBlossomDriftWasmRuntime()).toBeNull();

    const fallbackScratch = createBlossomDriftScratch();
    const fbVisible = packBlossomDriftInto(ring, 1200, 0, woodland, fallbackScratch);
    expect(fbVisible).toBe(wasmVisible);
    expectInstancesBitExact(fallbackScratch.instances, wasmScratch.instances, fbVisible, 'no-wasm');

    // Warm fallback call
    const fbWarm = packBlossomDriftInto(ring, 1200.5, 0.25, woodland, fallbackScratch);
    vi.unstubAllGlobals();
    resetBlossomDriftWasmCacheForTests();
    const wWarm = packBlossomDriftInto(ring, 1200.5, 0.25, woodland, wasmScratch);
    expect(fbWarm).toBe(wWarm);
    expectInstancesBitExact(
      fallbackScratch.instances,
      wasmScratch.instances,
      wWarm,
      'warm-recover',
    );

    // Oversized capacity cleanly bypasses WASM static page and stays bit-exact with TS
    const largeW = createBlossomDriftScratch(BLOSSOM_DRIFT_WASM_MAX_CAP + 32);
    const largeT = createBlossomDriftScratch(BLOSSOM_DRIFT_WASM_MAX_CAP + 32);
    const nLarge = expectPackBitExact(ring, 1200, 0, woodland, largeW, largeT, 'oversized-cap');
    expect(nLarge).toBeGreaterThan(40);
  });

  it('matches pure-TS 0-ULP bit-for-bit across open rings, Great Ringworld seams, O’Neill bands, and multi-scratch switching', () => {
    const wasmScratch = createBlossomDriftScratch();
    const tsScratch = createBlossomDriftScratch();
    const woodland: BlossomHeightSampler = (_r, s, u) => 42 + 25 * Math.sin(s * 0.01) + u * 0.002;

    // 1. Open ring + seams around s = 0 / C + negative coordinates + ocean/snow skipping
    const openRing = debugRing();
    const ceiling = computeBlossomCeilingM(openRing);
    for (const s of [0, -0, -5, openRing.circumferenceM - 5, openRing.circumferenceM + 5, 1200]) {
      expectPackBitExact(openRing, s, 0, woodland, wasmScratch, tsScratch, `open-s=${s}`);
      // Warm move within cell
      expectPackBitExact(openRing, s + 0.4, -0.3, woodland, wasmScratch, tsScratch, `warm-s=${s}`);
    }
    expect(expectPackBitExact(openRing, 1200, 0, () => 0, wasmScratch, tsScratch, 'ocean')).toBe(0);
    expect(
      expectPackBitExact(
        openRing,
        1200,
        0,
        () => ceiling + 40,
        wasmScratch,
        tsScratch,
        'above-snowline',
      ),
    ).toBe(0);

    // 2. Default synthetic terrain sampler across presets including Great Ringworld (> 2^32 cells!)
    const greatRing = ringSpecFromName('great-blossom', presets.great).spec;
    for (const camS of [0, greatRing.circumferenceM - 12, -25, greatRing.circumferenceM * 0.5]) {
      expectPackBitExact(
        greatRing,
        camS,
        0,
        defaultBlossomHeightSampler,
        wasmScratch,
        tsScratch,
        `great-${camS}`,
      );
      expectPackBitExact(
        greatRing,
        camS + 1.25,
        0.5,
        defaultBlossomHeightSampler,
        wasmScratch,
        tsScratch,
        `great-warm-${camS}`,
      );
    }

    // 3. O'Neill Option A and Option B (6 strips = 3 pairs, odd 3 bands, 4 bands) + end-cap edges
    const cylBase: RingSpec = {
      ...debugRing(),
      seed: 0x4f4e45494c4cn,
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      widthM: 32_000,
      ends: 'caps',
    };
    for (const bands of [0, 3, 4, 6]) {
      const cyl: RingSpec = { ...cylBase, bands };
      const C = cyl.circumferenceM;
      for (const camS of [0, C / 12, C / 6, (3 * C) / 12, C - 4]) {
        for (const camU of [0, cyl.widthM * 0.5 - 24, -(cyl.widthM * 0.5 - 24)]) {
          expectPackBitExact(
            cyl,
            camS,
            camU,
            woodland,
            wasmScratch,
            tsScratch,
            `cyl-b${bands}-s${camS.toFixed(1)}-u${camU}`,
          );
        }
      }
    }

    // 4. Multi-scratch warm switching + small cap early termination
    const altWasm = createBlossomDriftScratch(17);
    const altTs = createBlossomDriftScratch(17);
    expectPackBitExact(openRing, 640, 24, woodland, altWasm, altTs, 'alt-cold');
    expectPackBitExact(openRing, 1200, 0, woodland, wasmScratch, tsScratch, 'primary-switch');
    expectPackBitExact(openRing, 640.3, 24.1, woodland, altWasm, altTs, 'alt-switch-warm');
  });

  it('handles NaN, -0, zero circumference, and negative seeds gracefully with TS parity', () => {
    const wasmScratch = createBlossomDriftScratch();
    const tsScratch = createBlossomDriftScratch();
    const ring: RingSpec = { ...debugRing(), seed: -0x123456789abcdef0n };
    const woodland: BlossomHeightSampler = () => 45;

    expectPackBitExact(ring, -0, -0, woodland, wasmScratch, tsScratch, 'neg-zero-and-neg-seed');
    expectPackBitExact(ring, 500, 0, () => Number.NaN, wasmScratch, tsScratch, 'nan-ground');
    expectPackBitExact(
      { ...ring, circumferenceM: 0 },
      500,
      0,
      woodland,
      wasmScratch,
      tsScratch,
      'zero-circ',
    );
    expectPackBitExact(
      { ...ring, circumferenceM: Number.NaN },
      500,
      0,
      woodland,
      wasmScratch,
      tsScratch,
      'nan-circ',
    );
  });

  it('meets Rule-9 10x CPU pack budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const woodland: BlossomHeightSampler = () => 45;
    const warmWasm = createBlossomDriftScratch();
    const warmTs = createBlossomDriftScratch();

    // Prime warm cache on both scratches.
    packBlossomDriftInto(ring, 1200, 0, woodland, warmWasm);
    packBlossomDriftIntoTs(ring, 1200, 0, woodland, warmTs);

    const warmWasmBench = await measureBudget(
      () => {
        packBlossomDriftInto(ring, 1200.5, 0.25, woodland, warmWasm);
      },
      { rounds: 8, warmups: 3 },
    );
    const warmTsBench = await measureBudget(
      () => {
        packBlossomDriftIntoTs(ring, 1200.5, 0.25, woodland, warmTs);
      },
      { rounds: 8, warmups: 3 },
    );

    const coldWasm = createBlossomDriftScratch();
    const coldTs = createBlossomDriftScratch();
    let stepW = 0;
    const coldWasmBench = await measureBudget(
      () => {
        stepW += 100;
        packBlossomDriftInto(ring, stepW, 0, woodland, coldWasm);
      },
      { rounds: 5, warmups: 2 },
    );
    let stepT = 0;
    const coldTsBench = await measureBudget(
      () => {
        stepT += 100;
        packBlossomDriftIntoTs(ring, stepT, 0, woodland, coldTs);
      },
      { rounds: 5, warmups: 2 },
    );

    console.log(
      `[blossom-drift-wasm] warm: wasm=${warmWasmBench.ms.toFixed(4)} ms (norm=${warmWasmBench.normalisedMs.toFixed(4)} ms) vs ts=${warmTsBench.ms.toFixed(4)} ms; cold: wasm=${coldWasmBench.ms.toFixed(4)} ms (norm=${coldWasmBench.normalisedMs.toFixed(4)} ms) vs ts=${coldTsBench.ms.toFixed(4)} ms`,
    );

    // Real budgets: warm pack 0.25 ms -> Rule-9 10x cap 2.5 ms; cold rebuild 0.5 ms -> Rule-9 10x cap 5.0 ms.
    expect(warmWasmBench.normalisedMs).toBeLessThan(2.5);
    expect(coldWasmBench.normalisedMs).toBeLessThan(5.0);
  });
});
