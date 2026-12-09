// Parity, fallback, binary hygiene, and Rule-9 budget tests for the
// `render/ocean-dolphins` linear-memory WAT/WASM placement & packing kernel (`#736`, `#3111`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createOceanDolphinsScratch,
  OCEAN_DOLPHINS_CAPS,
  OCEAN_DOLPHINS_INSTANCE_FLOATS,
  OCEAN_DOLPHINS_MAX_INSTANCES,
  packOceanDolphinsInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeOceanDolphinsKernelBytes,
  resetOceanDolphinsWasmModuleCache,
  setForceOceanDolphinsTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(wasmDir, '../../../../..');

function coastalBaySampler(_ring: RingSpec, absS: number, u: number): number {
  return -20 - 12 * Math.sin(u * 0.005) + 4 * Math.cos(absS * 0.003);
}

function bandedCylinder(bands: number): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    generator: 'archipelago-v1',
    seed: 0x1122_3344_5566_7788n,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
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
  const n = count * OCEAN_DOLPHINS_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label} float[${i}] bit mismatch (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

afterEach(() => {
  setForceOceanDolphinsTsFallback(false);
  resetOceanDolphinsWasmModuleCache();
});

describe('render/ocean-dolphins WASM placement kernel', () => {
  it('stays <= 4,096 B, zero-import, decodes without atob/Buffer, matches .wat, and clamps bounds safely', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'ocean-dolphins-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4_096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const origAtob = globalThis.atob;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    let decoded: Uint8Array;
    try {
      decoded = decodeOceanDolphinsKernelBytes();
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
    }
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(wasmBytes))).toBe(0);
    expect(decodeOceanDolphinsKernelBytes('!!!').byteLength).toBe(0);
    expect(decodeOceanDolphinsKernelBytes('A').byteLength).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportsList = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportsList).toEqual(['evalDolphinPod', 'mem', 'packOceanDolphins']);

    const inst = new WebAssembly.Instance(mod, {});
    const mem = inst.exports.mem as WebAssembly.Memory;
    const evalDolphinPod = inst.exports.evalDolphinPod as (
      cellS: number,
      cellU: number,
      centerS: number,
      centerU: number,
      circ: number,
    ) => number;
    const packOceanDolphins = inst.exports.packOceanDolphins as (
      anchorCount: number,
      cappedMax: number,
      wrappedCamS: number,
      camU: number,
      circ: number,
    ) => number;

    expect(mem.buffer.byteLength).toBe(65_536);

    // Out-of-range / NaN bounds checks (zero traps, zero memory growth).
    expect(evalDolphinPod(0, 0, 40, 40, 0)).toBe(0);
    expect(evalDolphinPod(0, 0, 40, 40, Number.NaN)).toBe(0);
    expect(packOceanDolphins(0, 128, 0, 0, 1000)).toBe(0);
    expect(packOceanDolphins(-5, 128, 0, 0, 1000)).toBe(0);
    expect(packOceanDolphins(999, 999, 0, 0, 0)).toBe(0);
    expect(packOceanDolphins(128, 128, 0, Number.NaN, 10_000)).toBe(0);
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'ocean-dolphins-kernel.wat'), 'utf8');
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

  it('produces 0-ULP bit-exact packed Float32 buffers vs TS fallback across coastal/seam/banded/dual/mid-stream cases', () => {
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      cams: ReadonlyArray<{ absS: number; u: number; maxInst: number }>;
    }> = [
      {
        name: 'archipelago-seam-wrap',
        ring: { ...debugRing(), seed: 0xc0a5_7a1b_4e5f_6071n, generator: 'archipelago-v1' },
        cams: [
          { absS: debugRing().circumferenceM - 20, u: 0, maxInst: 128 },
          { absS: 18, u: -15, maxInst: 128 },
          { absS: 19, u: -14, maxInst: OCEAN_DOLPHINS_CAPS.low },
        ],
      },
      {
        name: 'basalt-columns-negative-u',
        ring: { ...debugRing(), seed: 0x0908_0706_0504_0302n, generator: 'basalt-columns-v1' },
        cams: [
          { absS: 5_200, u: -280, maxInst: 128 },
          { absS: 5_212, u: -275, maxInst: 128 },
        ],
      },
      {
        name: 'banded-cyl-even-6',
        ring: bandedCylinder(6),
        cams: [
          { absS: 20_480 / 12, u: 50, maxInst: 128 },
          { absS: (3 * 20_480) / 12, u: 0, maxInst: 128 },
        ],
      },
      {
        name: 'banded-cyl-odd-3',
        ring: bandedCylinder(3),
        cams: [{ absS: 20_480 / 12, u: -60, maxInst: 128 }],
      },
      {
        name: 'non-coastal-ring-v1',
        ring: { ...debugRing(), seed: 0xaaaa_bbbb_cccc_ddddn, generator: 'ring-v1' },
        cams: [{ absS: 7_200, u: 25, maxInst: 128 }],
      },
    ];

    for (const c of cases) {
      setForceOceanDolphinsTsFallback(false);
      const sW = createOceanDolphinsScratch();
      expect(sW.wasmViews.hasWasm).toBe(true);

      setForceOceanDolphinsTsFallback(true);
      const sT = createOceanDolphinsScratch();
      expect(sT.wasmViews.hasWasm).toBe(true);

      for (let i = 0; i < c.cams.length; i++) {
        const cam = c.cams[i];
        if (!cam) continue;
        setForceOceanDolphinsTsFallback(false);
        const rW = packOceanDolphinsInto(
          c.ring,
          cam.absS,
          cam.u,
          cam.maxInst,
          coastalBaySampler,
          sW,
        );
        setForceOceanDolphinsTsFallback(true);
        const rT = packOceanDolphinsInto(
          c.ring,
          cam.absS,
          cam.u,
          cam.maxInst,
          coastalBaySampler,
          sT,
        );

        expect(rW.cacheHit, `${c.name}[${i}] cacheHit`).toBe(rT.cacheHit);
        expect(rW.visibleCount, `${c.name}[${i}] visibleCount`).toBe(rT.visibleCount);
        expectBitExactPacked(sW.packed, sT.packed, rW.visibleCount, `${c.name}[${i}]`);
      }
    }

    // Dual interleaved scratch buffers + mid-stream WASM <-> TS switching.
    setForceOceanDolphinsTsFallback(false);
    const sA = createOceanDolphinsScratch();
    const sB = createOceanDolphinsScratch();
    const sRef = createOceanDolphinsScratch();
    const ringA: RingSpec = { ...debugRing(), generator: 'archipelago-v1', seed: 101n };
    const ringB: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1', seed: 202n };

    packOceanDolphinsInto(ringA, 1200, 0, 128, coastalBaySampler, sA);
    for (let step = 0; step < 8; step++) {
      setForceOceanDolphinsTsFallback(step % 2 === 1);
      const rA = packOceanDolphinsInto(ringA, 1200 + step * 2, step, 128, coastalBaySampler, sA);
      const rB = packOceanDolphinsInto(ringB, 6400 + step * 2, -step, 128, coastalBaySampler, sB);
      setForceOceanDolphinsTsFallback(true);
      const rRef = packOceanDolphinsInto(
        ringB,
        6400 + step * 2,
        -step,
        128,
        coastalBaySampler,
        sRef,
      );
      expect(rA.visibleCount).toBeGreaterThan(20);
      expect(rB.visibleCount).toBe(rRef.visibleCount);
      expectBitExactPacked(sB.packed, sRef.packed, rB.visibleCount, `interleaved-B-${step}`);
    }
  });

  it('degrades cleanly to pure-TS linear arrays when WebAssembly is missing or throws', () => {
    const origWa = globalThis.WebAssembly;
    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1', seed: 0x8888n };

    try {
      resetOceanDolphinsWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      const noWaScratch = createOceanDolphinsScratch();
      expect(noWaScratch.wasmViews.hasWasm).toBe(false);
      const r1 = packOceanDolphinsInto(
        ring,
        1200,
        0,
        OCEAN_DOLPHINS_MAX_INSTANCES,
        coastalBaySampler,
        noWaScratch,
      );
      expect(r1.visibleCount).toBeGreaterThan(20);

      resetOceanDolphinsWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          ...origWa,
          Module: function ThrowingModule() {
            throw new Error('WASM blocked');
          },
        },
        configurable: true,
      });
      const throwScratch = createOceanDolphinsScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const r2 = packOceanDolphinsInto(
        ring,
        1200,
        0,
        OCEAN_DOLPHINS_MAX_INSTANCES,
        coastalBaySampler,
        throwScratch,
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
      resetOceanDolphinsWasmModuleCache();
    }
  });

  it('meets Rule-9 warm pack CPU budget via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'archipelago-v1', seed: 0x1357_9bdfn };
    setForceOceanDolphinsTsFallback(false);
    const sW = createOceanDolphinsScratch();
    setForceOceanDolphinsTsFallback(true);
    const sT = createOceanDolphinsScratch();

    setForceOceanDolphinsTsFallback(false);
    packOceanDolphinsInto(ring, 1200, 0, 128, coastalBaySampler, sW);
    setForceOceanDolphinsTsFallback(true);
    packOceanDolphinsInto(ring, 1200, 0, 128, coastalBaySampler, sT);

    const iters = 200;
    setForceOceanDolphinsTsFallback(false);
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packOceanDolphinsInto(ring, 1200 + (i % 8) * 0.1, 0, 128, coastalBaySampler, sW);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceOceanDolphinsTsFallback(true);
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packOceanDolphinsInto(ring, 1200 + (i % 8) * 0.1, 0, 128, coastalBaySampler, sT);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (warmWasm.ms / iters) * 1_000;
    const tsUs = (warmTs.ms / iters) * 1_000;
    const normMs = warmWasm.normalisedMs / iters;
    const ratio = tsUs / Math.max(0.01, wasmUs);
    console.info(
      `[ocean-dolphins-wasm] warmPack: WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${ratio.toFixed(2)}x), norm=${(normMs * 1_000).toFixed(2)} us`,
    );
    // Real warm budget: < 0.15 ms / call; Rule-9 10x CI failure cap = 1.5 ms.
    expect(normMs).toBeLessThan(1.5);
  });
});
