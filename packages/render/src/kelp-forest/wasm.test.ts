// Zero-ULP Float32/Uint32 parity, zero-import WebAssembly budget, atob/Buffer-free decoding,
// multi-cache interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/render/src/kelp-forest/wasm/` (Refs #736, #3111).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  isKelpInOneillWindow,
  KELP_FOREST_INSTANCE_FLOATS,
  KELP_FOREST_MAX_CLUSTERS,
  KelpForestCellCache,
  type KelpHeightSampler,
  type PackKelpForestResult,
  packKelpForestInto,
} from './placement.ts';
import { RENDER_KELP_FOREST_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeKelpForestWasmBase64,
  getKelpForestWasmBytes,
  getKelpForestWasmKernel,
  getKelpForestWasmModule,
  isKelpForestWasmActive,
  KELP_FOREST_WASM_MAX_BYTES,
  KELP_FOREST_WASM_MAX_PAGES,
  resetKelpForestWasmForTests,
  setForceKelpForestTsFallback,
} from './wasm/index.ts';

const kelpForestDir = dirname(fileURLToPath(import.meta.url));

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

const COASTAL_SHELF: KelpHeightSampler = () => -6.5;
const BANDED_BATHYMETRY: KelpHeightSampler = (_ring, absS, u) => {
  if (Math.floor(absS / 32) % 4 === 0) return Number.NaN;
  return -8 + Math.sin(absS * 0.04 + u * 0.03) * 7.5;
};

function assertPackedZeroUlp(a: Float32Array, b: Float32Array, count: number, label: string): void {
  const n = count * KELP_FOREST_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label}[${i}] bit pattern`).toBe(ub[i]);
  }
}

describe('render/kelp-forest WASM placement kernel (#736, #3111)', () => {
  afterEach(() => {
    resetKelpForestWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, atob/Buffer-free decoding, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeKelpForestWasmBase64(RENDER_KELP_FOREST_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(KELP_FOREST_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeKelpForestWasmBase64('!!!')).toHaveLength(0);
    expect(decodeKelpForestWasmBase64('éééé')).toHaveLength(0);
    expect(decodeKelpForestWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(kelpForestDir, 'wasm', 'kelp-forest-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, getKelpForestWasmBytes())).toBe(0);

    const mod = getKelpForestWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual([
        'mem',
        'prepKelpCandidates',
        'buildKelpSlots',
        'packKelpInstances',
      ]);
    }

    const watCodeOnly = readFileSync(
      join(kelpForestDir, 'wasm', 'kelp-forest-kernel.wat'),
      'utf8',
    ).replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getKelpForestWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isKelpForestWasmActive()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outPacked.buffer.byteLength).toBe(KELP_FOREST_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(kelpForestDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('clamps out-of-range counts cleanly without trapping', () => {
    const kernel = getKelpForestWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.cfgF64.fill(0);
    kernel.cfgI32.fill(0);
    kernel.cfgF64[0] = 20_480;
    kernel.cfgI32[7] = 9_999; // slotCount
    kernel.cfgI32[8] = 9_999; // maxOut

    expect(() => kernel.prepKelpCandidates()).not.toThrow();
    expect(() => kernel.buildKelpSlots(-5)).not.toThrow();
    expect(kernel.buildKelpSlots(9_999)).toBe(96);
    expect(() => kernel.packKelpInstances()).not.toThrow();
    kernel.cfgI32[8] = 0;
    expect(kernel.packKelpInstances()).toBe(0);
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module() throws', () => {
    resetKelpForestWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getKelpForestWasmModule()).toBeNull();
      expect(getKelpForestWasmKernel()).toBeNull();
      expect(isKelpForestWasmActive()).toBe(false);

      const out = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
      const cache = new KelpForestCellCache();
      const res: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
      const ring = { ...debugRing(), seed: 282_901n };
      const view = { ...emptyViewState(), ts0: 0, s: 200, u: 0, h: 18 };
      const count = packKelpForestInto(ring, view, COASTAL_SHELF, cache, out, res);
      expect(count).toBeGreaterThan(16);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
    }

    resetKelpForestWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm disallowed');
      },
      configurable: true,
    });
    try {
      expect(getKelpForestWasmKernel()).toBeNull();
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('matches TS 0-ULP Uint32Array and Object.is slots across seams, Option B strips, NaN bathymetry, and buffer caps', () => {
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      s: number;
      u: number;
      spawnChance?: number;
      outCap?: number;
      sampler: KelpHeightSampler;
    }> = [
      {
        name: 'open ring seam wrap',
        ring: { ...debugRing(), seed: 282_901n },
        s: debugRing().circumferenceM - 12,
        u: 0,
        sampler: COASTAL_SHELF,
      },
      {
        name: 'Option B odd bands=3 high spawn',
        ring: {
          ...debugRing(),
          seed: 282_337n,
          ends: 'caps',
          bands: 3,
          radiusM: 3260,
          circumferenceM: 20_480,
          widthM: 8000,
        },
        s: 20_480 * (4 / 12),
        u: -40,
        spawnChance: 0.9,
        sampler: COASTAL_SHELF,
      },
      {
        name: 'Option B even bands=6 + partial out cap + NaN holes',
        ring: {
          ...debugRing(),
          seed: 909_091n,
          ends: 'caps',
          bands: 6,
          radiusM: 3260,
          circumferenceM: 20_480,
          widthM: 8000,
        },
        s: 1_800,
        u: 120,
        spawnChance: 0.95,
        outCap: 32,
        sampler: BANDED_BATHYMETRY,
      },
    ];

    for (const c of cases) {
      const cap = c.outCap ?? KELP_FOREST_MAX_CLUSTERS;
      const outW = new Float32Array(cap * KELP_FOREST_INSTANCE_FLOATS);
      const outT = new Float32Array(cap * KELP_FOREST_INSTANCE_FLOATS);
      const cacheW = new KelpForestCellCache();
      const cacheT = new KelpForestCellCache();
      const resW: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
      const resT: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
      const view = { ...emptyViewState(), ts0: 0, s: c.s, u: c.u, h: 18 };
      const opts = c.spawnChance !== undefined ? { spawnChance: c.spawnChance } : {};

      setForceKelpForestTsFallback(false);
      expect(isKelpForestWasmActive()).toBe(true);
      const countW = packKelpForestInto(c.ring, view, c.sampler, cacheW, outW, resW, opts);

      setForceKelpForestTsFallback(true);
      expect(isKelpForestWasmActive()).toBe(false);
      const countT = packKelpForestInto(c.ring, view, c.sampler, cacheT, outT, resT, opts);

      expect(countW, c.name).toBe(countT);
      expect(resW.probes, c.name).toBe(resT.probes);
      expect(resW.cacheHit).toBe(false);
      assertPackedZeroUlp(outW, outT, countW, c.name);

      for (let i = 0; i < countW; i++) {
        const sW = cacheW.slots[i];
        const sT = cacheT.slots[i];
        expect(sW).toBeDefined();
        expect(sT).toBeDefined();
        if (sW && sT) {
          expect(Object.is(sW.worldAbsS, sT.worldAbsS)).toBe(true);
          expect(Object.is(sW.worldU, sT.worldU)).toBe(true);
          expect(Object.is(sW.yawRad, sT.yawRad)).toBe(true);
          expect(Object.is(sW.amberTint, sT.amberTint)).toBe(true);
          expect(isKelpInOneillWindow(c.ring, sW.worldAbsS, sW.canopyRadiusM)).toBe(false);
        }
      }

      // Warm sub-cell frame parity
      const warmView = { ...view, s: c.s + 0.75, u: c.u + 0.5 };
      setForceKelpForestTsFallback(false);
      const warmW = packKelpForestInto(c.ring, warmView, c.sampler, cacheW, outW, resW, opts);
      setForceKelpForestTsFallback(true);
      const warmT = packKelpForestInto(c.ring, warmView, c.sampler, cacheT, outT, resT, opts);
      expect(resW.cacheHit).toBe(true);
      expect(resT.cacheHit).toBe(true);
      expect(warmW).toBe(warmT);
      assertPackedZeroUlp(outW, outT, warmW, `${c.name} warm`);
    }
  });

  it('isolates interleaved caches and mid-stream TS <-> WASM toggles at 0 ULP', () => {
    const ringA: RingSpec = { ...debugRing(), seed: 1001n };
    const ringB: RingSpec = { ...debugRing(), seed: 2002n };
    const outSoloA = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const outSoloB = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const outInterA = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const outInterB = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const soloA = new KelpForestCellCache();
    const soloB = new KelpForestCellCache();
    const interA = new KelpForestCellCache();
    const interB = new KelpForestCellCache();
    const r: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };

    const vA0 = { ...emptyViewState(), ts0: 0, s: 1200, u: 0, h: 18 };
    const vB0 = { ...emptyViewState(), ts0: 0, s: 2400, u: 40, h: 18 };
    const vA1 = { ...emptyViewState(), ts0: 0, s: 1202, u: 1, h: 18 };
    const vB1 = { ...emptyViewState(), ts0: 0, s: 2402, u: 41, h: 18 };

    packKelpForestInto(ringA, vA0, COASTAL_SHELF, soloA, outSoloA, r);
    const nSoloA = packKelpForestInto(ringA, vA1, COASTAL_SHELF, soloA, outSoloA, r);
    packKelpForestInto(ringB, vB0, COASTAL_SHELF, soloB, outSoloB, r);
    const nSoloB = packKelpForestInto(ringB, vB1, COASTAL_SHELF, soloB, outSoloB, r);

    packKelpForestInto(ringA, vA0, COASTAL_SHELF, interA, outInterA, r);
    packKelpForestInto(ringB, vB0, COASTAL_SHELF, interB, outInterB, r);
    const nInterA = packKelpForestInto(ringA, vA1, COASTAL_SHELF, interA, outInterA, r);
    const nInterB = packKelpForestInto(ringB, vB1, COASTAL_SHELF, interB, outInterB, r);
    expect(nInterA).toBe(nSoloA);
    expect(nInterB).toBe(nSoloB);
    assertPackedZeroUlp(outInterA, outSoloA, nInterA, 'interleaved A');
    assertPackedZeroUlp(outInterB, outSoloB, nInterB, 'interleaved B');

    // Alternating WASM <-> TS across cold & warm steps
    const refCache = new KelpForestCellCache();
    const togCache = new KelpForestCellCache();
    const outRef = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const outTog = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    for (let f = 0; f < 6; f++) {
      const view = { ...emptyViewState(), ts0: 0, s: 1200 + f * 18, u: 0, h: 18 };
      setForceKelpForestTsFallback(true);
      const nRef = packKelpForestInto(ringA, view, COASTAL_SHELF, refCache, outRef, r);
      setForceKelpForestTsFallback(f % 2 === 0);
      const nTog = packKelpForestInto(ringA, view, COASTAL_SHELF, togCache, outTog, r);
      expect(nTog).toBe(nRef);
      assertPackedZeroUlp(outTog, outRef, nTog, `toggle f=${f}`);
    }
  });

  it('meets Rule-9 warm & cold CPU pack budgets via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), seed: 282_901n };
    const outW = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const outT = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
    const warmW = new KelpForestCellCache();
    const warmT = new KelpForestCellCache();
    const coldW = new KelpForestCellCache();
    const coldT = new KelpForestCellCache();
    const res: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
    const viewWarm = { ...emptyViewState(), ts0: 0, s: 1500.5, u: 0, h: 18 };

    setForceKelpForestTsFallback(false);
    expect(isKelpForestWasmActive()).toBe(true);
    packKelpForestInto(ring, viewWarm, COASTAL_SHELF, warmW, outW, res);
    const wWarm = await measureBudget(
      () => {
        for (let f = 0; f < 50; f++) {
          packKelpForestInto(ring, viewWarm, COASTAL_SHELF, warmW, outW, res);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceKelpForestTsFallback(true);
    packKelpForestInto(ring, viewWarm, COASTAL_SHELF, warmT, outT, res);
    const tWarm = await measureBudget(
      () => {
        for (let f = 0; f < 50; f++) {
          packKelpForestInto(ring, viewWarm, COASTAL_SHELF, warmT, outT, res);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceKelpForestTsFallback(false);
    const wCold = await measureBudget(
      () => {
        coldW.invalidate();
        packKelpForestInto(ring, viewWarm, COASTAL_SHELF, coldW, outW, res);
      },
      { rounds: 8, warmups: 2, pauseMs: 5 },
    );

    setForceKelpForestTsFallback(true);
    const tCold = await measureBudget(
      () => {
        coldT.invalidate();
        packKelpForestInto(ring, viewWarm, COASTAL_SHELF, coldT, outT, res);
      },
      { rounds: 8, warmups: 2, pauseMs: 5 },
    );

    const warmWasmNorm = wWarm.normalisedMs / 50;
    const warmTsNorm = tWarm.normalisedMs / 50;
    const warmSpeedup = warmWasmNorm > 0 ? warmTsNorm / warmWasmNorm : 1;
    const coldSpeedup = wCold.normalisedMs > 0 ? tCold.normalisedMs / wCold.normalisedMs : 1;

    // Real warm budget: < 0.05 ms/frame (10x CI = 0.5 ms); cold rebuild < 0.5 ms (10x CI = 5.0 ms).
    console.log(
      `[render kelp-forest wasm] warm wasm=${(wWarm.ms / 50).toFixed(4)} ms (norm=${warmWasmNorm.toFixed(4)} ms) vs ts=${warmTsNorm.toFixed(4)} ms (${warmSpeedup.toFixed(2)}x); cold wasm=${wCold.ms.toFixed(4)} ms (norm=${wCold.normalisedMs.toFixed(4)} ms) vs ts=${tCold.normalisedMs.toFixed(4)} ms (${coldSpeedup.toFixed(2)}x)`,
    );
    expect(warmWasmNorm).toBeLessThan(0.5);
    expect(wCold.normalisedMs).toBeLessThan(5.0);
  });
});
