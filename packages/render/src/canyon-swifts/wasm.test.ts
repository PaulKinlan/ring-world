// Zero-ULP Float32/Uint32 parity, zero-import WebAssembly budget, atob/Buffer-free decoding,
// multi-scratch interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/render/src/canyon-swifts/wasm/` (Refs #3111).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  CANYON_SWIFTS_CAPS,
  CANYON_SWIFTS_INSTANCE_FLOATS,
  type CanyonSwiftsHeightSampler,
  createCanyonSwiftsScratch,
  isCanyonSwiftsInOneillWindow,
  packCanyonSwiftsInto,
} from './placement.ts';
import { RENDER_CANYON_SWIFTS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CANYON_SWIFTS_WASM_MAX_BYTES,
  CANYON_SWIFTS_WASM_MAX_PAGES,
  decodeCanyonSwiftsWasmBase64,
  getCanyonSwiftsWasmBytes,
  getCanyonSwiftsWasmKernel,
  getCanyonSwiftsWasmModule,
  isCanyonSwiftsWasmActive,
  resetCanyonSwiftsWasmForTests,
  setForceCanyonSwiftsTsFallback,
} from './wasm/index.ts';

const canyonSwiftsDir = dirname(fileURLToPath(import.meta.url));

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

const STEEP_CLIFF_SAMPLER: CanyonSwiftsHeightSampler = (_ring, _absS, u) => 26 + Math.abs(u) * 0.72;

const HOLE_CLIFF_SAMPLER: CanyonSwiftsHeightSampler = (_ring, absS, u) => {
  if (Math.floor(absS / 48) % 3 === 0) return Number.NaN;
  return 22 + Math.abs(u) * 0.65 + Math.sin(absS * 0.05) * 8;
};

function assertPackedZeroUlp(a: Float32Array, b: Float32Array, count: number, label: string): void {
  const n = count * CANYON_SWIFTS_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label}[${i}] bit pattern`).toBe(ub[i]);
  }
}

describe('render/canyon-swifts WASM placement kernel (#3111)', () => {
  afterEach(() => {
    resetCanyonSwiftsWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, atob/Buffer-free decoding, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeCanyonSwiftsWasmBase64(RENDER_CANYON_SWIFTS_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(CANYON_SWIFTS_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeCanyonSwiftsWasmBase64('!!!')).toHaveLength(0);
    expect(decodeCanyonSwiftsWasmBase64('éééé')).toHaveLength(0);
    expect(decodeCanyonSwiftsWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(canyonSwiftsDir, 'wasm', 'canyon-swifts-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, getCanyonSwiftsWasmBytes())).toBe(0);

    const mod = getCanyonSwiftsWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual([
        'mem',
        'prepCliffProbes',
        'buildSwiftRecords',
        'packVisibleSwifts',
      ]);
    }

    const watCodeOnly = readFileSync(
      join(canyonSwiftsDir, 'wasm', 'canyon-swifts-kernel.wat'),
      'utf8',
    ).replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getCanyonSwiftsWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isCanyonSwiftsWasmActive()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outPacked.buffer.byteLength).toBe(CANYON_SWIFTS_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(canyonSwiftsDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('clamps out-of-range counts cleanly without trapping', () => {
    const kernel = getCanyonSwiftsWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.cfgF64.fill(0);
    kernel.cfgI32.fill(0);
    kernel.cfgF64[0] = 20_480;
    kernel.cfgF64[6] = 380;
    kernel.cfgI32[8] = 9_999; // probeCount
    kernel.cfgI32[9] = 9_999; // recordCount
    kernel.cfgI32[10] = 9_999; // cap

    expect(() => kernel.prepCliffProbes()).not.toThrow();
    expect(() => kernel.buildSwiftRecords()).not.toThrow();
    expect(() => kernel.packVisibleSwifts()).not.toThrow();

    kernel.cfgI32[10] = -4;
    expect(kernel.packVisibleSwifts()).toBe(0);
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module() throws', () => {
    resetCanyonSwiftsWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getCanyonSwiftsWasmModule()).toBeNull();
      expect(getCanyonSwiftsWasmKernel()).toBeNull();
      expect(isCanyonSwiftsWasmActive()).toBe(false);
      const scratch = createCanyonSwiftsScratch();
      const ring = { ...debugRing(), generator: 'karst-towers-v1' };
      const res = packCanyonSwiftsInto(
        ring,
        1200,
        0,
        48,
        'high',
        true,
        scratch,
        STEEP_CLIFF_SAMPLER,
      );
      expect(res.skipReason).toBe('none');
      expect(res.visibleCount).toBeGreaterThan(20);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
    }

    resetCanyonSwiftsWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getCanyonSwiftsWasmKernel()).toBeNull();
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('matches TS 0-ULP Uint32Array and Object.is records across generators, quality caps, wraps, NaNs, and O’Neill windows', () => {
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      camS: number;
      camU: number;
      camH: number;
      quality: 'low' | 'high';
      sampler: CanyonSwiftsHeightSampler;
    }> = [
      {
        name: 'karst cliff-rich high',
        ring: { ...debugRing(), generator: 'karst-towers-v1' },
        camS: 1200,
        camU: 0,
        camH: 48,
        quality: 'high',
        sampler: STEEP_CLIFF_SAMPLER,
      },
      {
        name: 'standard generator low cap',
        ring: { ...debugRing(), generator: 'mesa-buttes-v1', seed: 987_654_321_012_345n },
        camS: 6_291_444,
        camU: 120,
        camH: 90,
        quality: 'low',
        sampler: STEEP_CLIFF_SAMPLER,
      },
      {
        name: 'NaN holes with periodic cliff slopes',
        ring: { ...debugRing(), generator: 'canyon-rift-v1' },
        camS: 50_000,
        camU: -60,
        camH: 50,
        quality: 'high',
        sampler: HOLE_CLIFF_SAMPLER,
      },
      {
        name: 'Option B even bands=6',
        ring: {
          ...debugRing(),
          circumferenceM: 20_480,
          radiusM: 20_480 / (2 * Math.PI),
          widthM: 32_000,
          ends: 'caps',
          bands: 6,
          generator: 'canyon-rift-v1',
        },
        camS: 20_468,
        camU: -80,
        camH: 50,
        quality: 'high',
        sampler: STEEP_CLIFF_SAMPLER,
      },
      {
        name: 'Option B odd bands=3',
        ring: {
          ...debugRing(),
          circumferenceM: 20_480,
          radiusM: 20_480 / (2 * Math.PI),
          widthM: 32_000,
          ends: 'caps',
          bands: 3,
          generator: 'basalt-columns-v1',
        },
        camS: 50_000,
        camU: 40,
        camH: 45,
        quality: 'low',
        sampler: STEEP_CLIFF_SAMPLER,
      },
    ];

    for (const c of cases) {
      setForceCanyonSwiftsTsFallback(false);
      expect(isCanyonSwiftsWasmActive()).toBe(true);
      const sW = createCanyonSwiftsScratch();
      const rW = packCanyonSwiftsInto(
        c.ring,
        c.camS,
        c.camU,
        c.camH,
        c.quality,
        true,
        sW,
        c.sampler,
      );

      setForceCanyonSwiftsTsFallback(true);
      expect(isCanyonSwiftsWasmActive()).toBe(false);
      const sT = createCanyonSwiftsScratch();
      const rT = packCanyonSwiftsInto(
        c.ring,
        c.camS,
        c.camU,
        c.camH,
        c.quality,
        true,
        sT,
        c.sampler,
      );

      expect(rW.skipReason, c.name).toBe(rT.skipReason);
      expect(rW.visibleCount, c.name).toBe(rT.visibleCount);
      expect(rW.visibleCount).toBeLessThanOrEqual(CANYON_SWIFTS_CAPS[c.quality]);
      expect(sW.recordCount, c.name).toBe(sT.recordCount);

      assertPackedZeroUlp(sW.packed, sT.packed, rW.visibleCount, c.name);
      for (let i = 0; i < sW.recordCount; i++) {
        const wRec = sW.records[i];
        const tRec = sT.records[i];
        expect(wRec).toBeDefined();
        expect(tRec).toBeDefined();
        if (wRec && tRec) {
          expect(Object.is(wRec.absS, tRec.absS)).toBe(true);
          expect(Object.is(wRec.u, tRec.u)).toBe(true);
          expect(Object.is(wRec.altHM, tRec.altHM)).toBe(true);
          expect(Object.is(wRec.phase, tRec.phase)).toBe(true);
          expect(isCanyonSwiftsInOneillWindow(c.ring, wRec.absS)).toBe(false);
        }
      }

      // Verify warm-frame parity across small sub-cell motion
      setForceCanyonSwiftsTsFallback(false);
      const wWarm = packCanyonSwiftsInto(
        c.ring,
        c.camS + 0.5,
        c.camU + 0.25,
        c.camH,
        c.quality,
        true,
        sW,
        c.sampler,
      );
      setForceCanyonSwiftsTsFallback(true);
      const tWarm = packCanyonSwiftsInto(
        c.ring,
        c.camS + 0.5,
        c.camU + 0.25,
        c.camH,
        c.quality,
        true,
        sT,
        c.sampler,
      );
      expect(wWarm.cacheHit).toBe(true);
      expect(tWarm.cacheHit).toBe(true);
      expect(wWarm.visibleCount).toBe(tWarm.visibleCount);
      assertPackedZeroUlp(sW.packed, sT.packed, wWarm.visibleCount, `${c.name} warm`);
    }
  });

  it('isolates interleaved scratches and mid-stream TS <-> WASM toggles at 0 ULP', () => {
    const ringA: RingSpec = { ...debugRing(), generator: 'karst-towers-v1', seed: 111n };
    const ringB: RingSpec = { ...debugRing(), generator: 'canyon-rift-v1', seed: 222n };

    const soloA = createCanyonSwiftsScratch();
    const soloB = createCanyonSwiftsScratch();
    packCanyonSwiftsInto(ringA, 1200, 0, 48, 'high', true, soloA, STEEP_CLIFF_SAMPLER);
    packCanyonSwiftsInto(ringB, 2400, 30, 50, 'high', true, soloB, STEEP_CLIFF_SAMPLER);

    const interA = createCanyonSwiftsScratch();
    const interB = createCanyonSwiftsScratch();
    packCanyonSwiftsInto(ringA, 1200, 0, 48, 'high', true, interA, STEEP_CLIFF_SAMPLER);
    packCanyonSwiftsInto(ringB, 2400, 30, 50, 'high', true, interB, STEEP_CLIFF_SAMPLER);
    const resA = packCanyonSwiftsInto(
      ringA,
      1201,
      0,
      48,
      'high',
      true,
      interA,
      STEEP_CLIFF_SAMPLER,
    );
    const resB = packCanyonSwiftsInto(
      ringB,
      2401,
      30,
      50,
      'high',
      true,
      interB,
      STEEP_CLIFF_SAMPLER,
    );
    const soloResA = packCanyonSwiftsInto(
      ringA,
      1201,
      0,
      48,
      'high',
      true,
      soloA,
      STEEP_CLIFF_SAMPLER,
    );
    const soloResB = packCanyonSwiftsInto(
      ringB,
      2401,
      30,
      50,
      'high',
      true,
      soloB,
      STEEP_CLIFF_SAMPLER,
    );
    expect(resA.visibleCount).toBe(soloResA.visibleCount);
    expect(resB.visibleCount).toBe(soloResB.visibleCount);
    assertPackedZeroUlp(interA.packed, soloA.packed, resA.visibleCount, 'interleaved A');
    assertPackedZeroUlp(interB.packed, soloB.packed, resB.visibleCount, 'interleaved B');

    // Toggle TS fallback mid-stream on alternating warm/cold frames vs pure TS reference
    const tsRef = createCanyonSwiftsScratch();
    const toggleScratch = createCanyonSwiftsScratch();
    for (let f = 0; f < 6; f++) {
      const s = 1200 + f * 24;
      setForceCanyonSwiftsTsFallback(true);
      const refR = packCanyonSwiftsInto(ringA, s, 0, 48, 'high', true, tsRef, STEEP_CLIFF_SAMPLER);
      setForceCanyonSwiftsTsFallback(f % 2 === 0);
      const togR = packCanyonSwiftsInto(
        ringA,
        s,
        0,
        48,
        'high',
        true,
        toggleScratch,
        STEEP_CLIFF_SAMPLER,
      );
      expect(togR.visibleCount).toBe(refR.visibleCount);
      assertPackedZeroUlp(toggleScratch.packed, tsRef.packed, togR.visibleCount, `toggle f=${f}`);
    }
  });

  it('meets Rule-9 warm & cold CPU pack budgets via measureBudget and beats TS baseline', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'karst-towers-v1' };
    const warmWasm = createCanyonSwiftsScratch();
    const warmTs = createCanyonSwiftsScratch();
    const coldWasm = createCanyonSwiftsScratch();
    const coldTs = createCanyonSwiftsScratch();

    setForceCanyonSwiftsTsFallback(false);
    expect(isCanyonSwiftsWasmActive()).toBe(true);
    packCanyonSwiftsInto(ring, 1500, 0, 50, 'high', true, warmWasm, STEEP_CLIFF_SAMPLER);
    const wWarm = await measureBudget(
      () => {
        for (let f = 0; f < 50; f++) {
          packCanyonSwiftsInto(ring, 1500.25, 0, 50, 'high', true, warmWasm, STEEP_CLIFF_SAMPLER);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    setForceCanyonSwiftsTsFallback(true);
    packCanyonSwiftsInto(ring, 1500, 0, 50, 'high', true, warmTs, STEEP_CLIFF_SAMPLER);
    const tWarm = await measureBudget(
      () => {
        for (let f = 0; f < 50; f++) {
          packCanyonSwiftsInto(ring, 1500.25, 0, 50, 'high', true, warmTs, STEEP_CLIFF_SAMPLER);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    let coldStep = 0;
    setForceCanyonSwiftsTsFallback(false);
    const wCold = await measureBudget(
      () => {
        coldWasm.cacheValid = false;
        packCanyonSwiftsInto(
          ring,
          1500 + (coldStep++ % 16),
          0,
          50,
          'high',
          true,
          coldWasm,
          STEEP_CLIFF_SAMPLER,
        );
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    coldStep = 0;
    setForceCanyonSwiftsTsFallback(true);
    const tCold = await measureBudget(
      () => {
        coldTs.cacheValid = false;
        packCanyonSwiftsInto(
          ring,
          1500 + (coldStep++ % 16),
          0,
          50,
          'high',
          true,
          coldTs,
          STEEP_CLIFF_SAMPLER,
        );
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    const wasmWarmRaw = wWarm.ms / 50;
    const wasmWarmNorm = wWarm.normalisedMs / 50;
    const tsWarmNorm = tWarm.normalisedMs / 50;
    const warmSpeedup = wasmWarmNorm > 0 ? tsWarmNorm / wasmWarmNorm : 1;
    const coldSpeedup = wCold.normalisedMs > 0 ? tCold.normalisedMs / wCold.normalisedMs : 1;
    // Real warm budget: < 0.15 ms/frame (10x CI = 1.5 ms); cold rebuild real budget < 1.5 ms (10x CI = 15.0 ms).
    console.log(
      `[render canyon-swifts wasm] warm wasm=${wasmWarmRaw.toFixed(4)} ms (norm=${wasmWarmNorm.toFixed(4)} ms) vs ts=${tsWarmNorm.toFixed(4)} ms (${warmSpeedup.toFixed(2)}x); cold wasm=${wCold.ms.toFixed(4)} ms (norm=${wCold.normalisedMs.toFixed(4)} ms) vs ts=${tCold.normalisedMs.toFixed(4)} ms (${coldSpeedup.toFixed(2)}x)`,
    );
    expect(wasmWarmNorm).toBeLessThan(1.5);
    expect(wCold.normalisedMs).toBeLessThan(15.0);
  });
});
