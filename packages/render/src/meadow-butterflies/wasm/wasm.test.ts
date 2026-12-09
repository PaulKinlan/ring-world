// Parity, fallback, binary hygiene, and Rule-9 budget tests for the
// `render/meadow-butterflies` linear-memory WAT/WASM placement & packing kernel (`#736`, `#3111`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createMeadowButterfliesScratch,
  MEADOW_BUTTERFLIES_INSTANCE_FLOATS,
  packMeadowButterfliesInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeMeadowButterfliesKernelBytes,
  resetMeadowButterfliesWasmModuleCache,
  setForceMeadowButterfliesTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(wasmDir, '../../../../..');

function sunlitMeadowSampler(_ring: RingSpec, absS: number, u: number): number {
  return 28 + 5 * Math.sin(absS * 0.008) + 4 * Math.cos(u * 0.009);
}

function meadowWithHolesSampler(ring: RingSpec, absS: number, u: number): number {
  if (Math.abs((absS % 100) - 50) < 6) return Number.NaN;
  return sunlitMeadowSampler(ring, absS, u);
}

function bandedCylinder(bands: number): RingSpec {
  const circumferenceM = 18_000;
  return {
    ...debugRing(),
    generator: 'terraced-garden-v1',
    seed: 0x7766_5544_3322_1100n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 24_000,
    ends: 'caps',
    bands,
  };
}

function expectBitExactPacked(
  a: Float32Array,
  b: Float32Array,
  count: number,
  label: string,
): void {
  const n = count * MEADOW_BUTTERFLIES_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label} float[${i}] bit mismatch (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

afterEach(() => {
  setForceMeadowButterfliesTsFallback(false);
  resetMeadowButterfliesWasmModuleCache();
});

describe('render/meadow-butterflies WASM placement kernel', () => {
  it('stays <= 4,096 B, zero-import, decodes without atob/Buffer, matches .wat, and clamps bounds safely', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'meadow-butterflies-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4_096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const origAtob = globalThis.atob;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    let decoded: Uint8Array;
    try {
      decoded = decodeMeadowButterfliesKernelBytes();
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
    }
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(wasmBytes))).toBe(0);
    expect(decodeMeadowButterfliesKernelBytes('!!!').byteLength).toBe(0);
    expect(decodeMeadowButterfliesKernelBytes('A').byteLength).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportsList = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportsList).toEqual([
      'checkButterflyCell',
      'evalButterflyCell',
      'mem',
      'packButterflies',
    ]);

    const inst = new WebAssembly.Instance(mod, {});
    const mem = inst.exports.mem as WebAssembly.Memory;
    const evalButterflyCell = inst.exports.evalButterflyCell as (
      centerS: number,
      centerU: number,
      actualCellS: number,
      circ: number,
      hC: number,
      hSP: number,
      hSM: number,
      hUP: number,
      hUM: number,
    ) => number;
    const packButterflies = inst.exports.packButterflies as (
      recordCount: number,
      cap: number,
      camAbsS: number,
      camU: number,
      circ: number,
    ) => number;

    expect(mem.buffer.byteLength).toBe(65_536);

    // Out-of-range / NaN bounds checks (zero traps, zero growth).
    expect(evalButterflyCell(7, 7, 14, 0, 20, 20, 20, 20, 20)).toBe(0);
    expect(evalButterflyCell(7, 7, 14, Number.NaN, 20, 20, 20, 20, 20)).toBe(0);
    expect(evalButterflyCell(7, 7, 14, 1000, 20, Number.NaN, 20, 20, 20)).toBe(0);
    expect(packButterflies(0, 144, 0, 0, 1000)).toBe(0);
    expect(packButterflies(-5, 144, 0, 0, 1000)).toBe(0);
    expect(packButterflies(999, 999, 0, 0, 0)).toBe(0);
    expect(packButterflies(144, 144, Number.NaN, 0, 10_000)).toBe(0);
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'meadow-butterflies-kernel.wat'), 'utf8');
    expect(watSrc).toContain('(memory (export "mem") 1)');
    expect(watSrc).not.toContain('memory.grow');

    const runtimeSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    const placementSrc = readFileSync(join(wasmDir, '../placement.ts'), 'utf8');
    expect(runtimeSrc).not.toMatch(/\batob\b/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\b/);
    expect(placementSrc).not.toMatch(/\batob\b/);
    expect(placementSrc).not.toMatch(/\bBuffer\b/);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
        cwd: repoRoot,
        stdio: 'pipe',
      });
    }
  });

  it('produces 0-ULP bit-exact records & packed Float32 buffers vs TS across lush/low-cap/holes/seam/banded/dual cases', () => {
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      sampler: (r: RingSpec, s: number, u: number) => number;
      cams: ReadonlyArray<{ absS: number; u: number; quality: 'low' | 'high' }>;
    }> = [
      {
        name: 'terraced-garden-seam-and-low-sort',
        ring: { ...debugRing(), seed: 0x0f1e_2d3c_4b5a_6978n, generator: 'terraced-garden-v1' },
        sampler: sunlitMeadowSampler,
        cams: [
          { absS: debugRing().circumferenceM - 5, u: 0, quality: 'high' },
          { absS: 8, u: 2, quality: 'low' }, // triggers partial selection sort when candidates > 64
          { absS: 10, u: 3, quality: 'high' },
        ],
      },
      {
        name: 'cloud-forest-nan-holes-neg-u',
        ring: { ...debugRing(), seed: 0xdead_beef_0102_0304n, generator: 'cloud-forest-v1' },
        sampler: meadowWithHolesSampler,
        cams: [
          { absS: 2_400, u: -120, quality: 'high' },
          { absS: 2_405, u: -118, quality: 'low' },
        ],
      },
      {
        name: 'banded-cyl-even-6',
        ring: bandedCylinder(6),
        sampler: sunlitMeadowSampler,
        cams: [
          { absS: 18_000 / 12, u: 30, quality: 'high' },
          { absS: (3 * 18_000) / 12, u: 0, quality: 'high' },
        ],
      },
      {
        name: 'banded-cyl-odd-3',
        ring: bandedCylinder(3),
        sampler: sunlitMeadowSampler,
        cams: [{ absS: 18_000 / 12, u: -40, quality: 'high' }],
      },
      {
        name: 'standard-non-lush',
        ring: { ...debugRing(), seed: 0x1357_2468_ace0_bdf9n, generator: 'coastal-plain-v1' },
        sampler: sunlitMeadowSampler,
        cams: [{ absS: 6_200, u: 15, quality: 'high' }],
      },
    ];

    for (const c of cases) {
      setForceMeadowButterfliesTsFallback(false);
      const sW = createMeadowButterfliesScratch();
      expect(sW.wasmViews.hasWasm).toBe(true);

      setForceMeadowButterfliesTsFallback(true);
      const sT = createMeadowButterfliesScratch();
      expect(sT.wasmViews.hasWasm).toBe(true);

      for (let i = 0; i < c.cams.length; i++) {
        const cam = c.cams[i];
        if (!cam) continue;
        setForceMeadowButterfliesTsFallback(false);
        const rW = packMeadowButterfliesInto(
          c.ring,
          cam.absS,
          cam.u,
          35,
          cam.quality,
          true,
          sW,
          c.sampler,
        );
        setForceMeadowButterfliesTsFallback(true);
        const rT = packMeadowButterfliesInto(
          c.ring,
          cam.absS,
          cam.u,
          35,
          cam.quality,
          true,
          sT,
          c.sampler,
        );

        expect(rW.skipReason, `${c.name}[${i}] skipReason`).toBe(rT.skipReason);
        expect(rW.cacheHit, `${c.name}[${i}] cacheHit`).toBe(rT.cacheHit);
        expect(rW.visibleCount, `${c.name}[${i}] visibleCount`).toBe(rT.visibleCount);
        expect(sW.recordCount).toBe(sT.recordCount);
        for (let k = 0; k < sW.recordCount; k++) {
          expect(Object.is(sW.records[k]?.absS, sT.records[k]?.absS)).toBe(true);
          expect(Object.is(sW.records[k]?.species, sT.records[k]?.species)).toBe(true);
        }
        expectBitExactPacked(sW.packed, sT.packed, rW.visibleCount, `${c.name}[${i}]`);
      }
    }

    // Dual interleaved scratch buffers + mid-stream WASM <-> TS switching.
    setForceMeadowButterfliesTsFallback(false);
    const sA = createMeadowButterfliesScratch();
    const sB = createMeadowButterfliesScratch();
    const sRef = createMeadowButterfliesScratch();
    const ringA: RingSpec = { ...debugRing(), generator: 'terraced-garden-v1', seed: 101n };
    const ringB: RingSpec = { ...debugRing(), generator: 'cloud-forest-v1', seed: 202n };

    packMeadowButterfliesInto(ringA, 1500, 0, 35, 'high', true, sA, sunlitMeadowSampler);
    for (let step = 0; step < 8; step++) {
      setForceMeadowButterfliesTsFallback(step % 2 === 1);
      const rA = packMeadowButterfliesInto(
        ringA,
        1500 + step * 0.4,
        step * 0.2,
        35,
        step % 2 === 0 ? 'high' : 'low',
        true,
        sA,
        sunlitMeadowSampler,
      );
      const rB = packMeadowButterfliesInto(
        ringB,
        3600 + step * 0.5,
        -step * 0.2,
        35,
        'low',
        true,
        sB,
        sunlitMeadowSampler,
      );
      setForceMeadowButterfliesTsFallback(true);
      const rRef = packMeadowButterfliesInto(
        ringB,
        3600 + step * 0.5,
        -step * 0.2,
        35,
        'low',
        true,
        sRef,
        sunlitMeadowSampler,
      );
      expect(rA.visibleCount).toBeGreaterThan(20);
      expect(rB.visibleCount).toBe(rRef.visibleCount);
      expectBitExactPacked(sB.packed, sRef.packed, rB.visibleCount, `interleaved-B-${step}`);
    }
  });

  it('degrades cleanly to pure-TS linear arrays when WebAssembly is missing or throws', () => {
    const origWa = globalThis.WebAssembly;
    const ring: RingSpec = { ...debugRing(), generator: 'terraced-garden-v1', seed: 0x9999n };

    try {
      resetMeadowButterfliesWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      const noWaScratch = createMeadowButterfliesScratch();
      expect(noWaScratch.wasmViews.hasWasm).toBe(false);
      const r1 = packMeadowButterfliesInto(
        ring,
        1500,
        0,
        35,
        'high',
        true,
        noWaScratch,
        sunlitMeadowSampler,
      );
      expect(r1.visibleCount).toBeGreaterThan(25);

      resetMeadowButterfliesWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          ...origWa,
          Module: function ThrowingModule() {
            throw new Error('WASM disabled');
          },
        },
        configurable: true,
      });
      const throwScratch = createMeadowButterfliesScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const r2 = packMeadowButterfliesInto(
        ring,
        1500,
        0,
        35,
        'high',
        true,
        throwScratch,
        sunlitMeadowSampler,
      );
      expect(r2.visibleCount).toBe(r1.visibleCount);
      expectBitExactPacked(
        noWaScratch.packed,
        throwScratch.packed,
        r1.visibleCount,
        'fallback-parity',
      );
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWa, configurable: true });
      resetMeadowButterfliesWasmModuleCache();
    }
  });

  it('meets Rule-9 warm pack CPU budget via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'terraced-garden-v1', seed: 0x3333n };
    setForceMeadowButterfliesTsFallback(false);
    const sW = createMeadowButterfliesScratch();
    setForceMeadowButterfliesTsFallback(true);
    const sT = createMeadowButterfliesScratch();

    setForceMeadowButterfliesTsFallback(false);
    packMeadowButterfliesInto(ring, 1500, 0, 35, 'high', true, sW, sunlitMeadowSampler);
    setForceMeadowButterfliesTsFallback(true);
    packMeadowButterfliesInto(ring, 1500, 0, 35, 'high', true, sT, sunlitMeadowSampler);

    const iters = 200;
    setForceMeadowButterfliesTsFallback(false);
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packMeadowButterfliesInto(
            ring,
            1500 + (i % 8) * 0.1,
            0,
            35,
            'high',
            true,
            sW,
            sunlitMeadowSampler,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceMeadowButterfliesTsFallback(true);
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packMeadowButterfliesInto(
            ring,
            1500 + (i % 8) * 0.1,
            0,
            35,
            'high',
            true,
            sT,
            sunlitMeadowSampler,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (warmWasm.ms / iters) * 1_000;
    const tsUs = (warmTs.ms / iters) * 1_000;
    const normMs = warmWasm.normalisedMs / iters;
    const ratio = tsUs / Math.max(0.01, wasmUs);
    console.info(
      `[meadow-butterflies-wasm] warmPack: WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${ratio.toFixed(2)}x), norm=${(normMs * 1_000).toFixed(2)} us`,
    );
    // Real warm pack budget: < 0.15 ms / call; Rule-9 10x CI failure cap = 1.5 ms.
    expect(normMs).toBeLessThan(1.5);
  });
});
