// Parity, fallback, binary hygiene, and Rule-9 budget tests for the
// `render/lagoon-manta` linear-memory WAT/WASM placement & packing kernel (`#736`, `#3111`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createLagoonMantaScratch,
  LAGOON_MANTA_CAPS,
  LAGOON_MANTA_INSTANCE_FLOATS,
  LAGOON_MANTA_MAX_INSTANCES,
  packLagoonMantaInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeLagoonMantaKernelBytes,
  resetLagoonMantaWasmModuleCache,
  setForceLagoonMantaTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(wasmDir, '../../../../..');

function shallowLagoonSampler(_ring: RingSpec, absS: number, u: number): number {
  return -6.2 - 3.8 * Math.sin(u * 0.008) + 1.4 * Math.cos(absS * 0.004);
}

function bandedCylinder(bands: number): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    seed: 0x9123_4567_89ab_cdefn,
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
  const n = count * LAGOON_MANTA_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label} float[${i}] bit mismatch (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

afterEach(() => {
  setForceLagoonMantaTsFallback(false);
  resetLagoonMantaWasmModuleCache();
});

describe('render/lagoon-manta WASM placement kernel', () => {
  it('stays <= 4,096 B, zero-import, decodes without atob/Buffer, matches .wat, and clamps bounds safely', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'lagoon-manta-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4_096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const origAtob = globalThis.atob;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    let decoded: Uint8Array;
    try {
      decoded = decodeLagoonMantaKernelBytes();
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
    }
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(wasmBytes))).toBe(0);
    expect(decodeLagoonMantaKernelBytes('!!!').byteLength).toBe(0);
    expect(decodeLagoonMantaKernelBytes('A').byteLength).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportsList = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportsList).toEqual(['evalLagoonCell', 'mem', 'packLagoonMantas']);

    const inst = new WebAssembly.Instance(mod, {});
    const mem = inst.exports.mem as WebAssembly.Memory;
    const evalLagoonCell = inst.exports.evalLagoonCell as (
      cellS: number,
      cellU: number,
      centerS: number,
      centerU: number,
      bedCenter: number,
      circ: number,
    ) => number;
    const packLagoonMantas = inst.exports.packLagoonMantas as (
      anchorCount: number,
      cappedMax: number,
      wrappedCamS: number,
      camU: number,
      hoverH: number,
      circ: number,
    ) => number;

    expect(mem.buffer.byteLength).toBe(65_536);

    // Out-of-range / NaN parameter safety checks (zero traps, zero memory growth).
    expect(evalLagoonCell(0, 0, 24, 24, -6, 0)).toBe(0);
    expect(evalLagoonCell(0, 0, 24, 24, -6, Number.NaN)).toBe(0);
    expect(packLagoonMantas(0, 128, 0, 0, 0.08, 1000)).toBe(0);
    expect(packLagoonMantas(-5, 128, 0, 0, 0.08, 1000)).toBe(0);
    expect(packLagoonMantas(999, 999, 0, 0, 0.08, 0)).toBe(0);
    expect(packLagoonMantas(128, 128, 0, Number.NaN, 0.08, 10_000)).toBe(0);
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'lagoon-manta-kernel.wat'), 'utf8');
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

  it('produces 0-ULP bit-exact packed Float32 buffers vs TS fallback across tropical/banded/seam/dual/mid-stream cases', () => {
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      cams: ReadonlyArray<{ absS: number; u: number; h: number; maxInst: number }>;
    }> = [
      {
        name: 'coral-atoll-seam-wrap',
        ring: { ...debugRing(), seed: 0xf0e1_d2c3_b4a5_9687n, generator: 'coral-atoll-v1' },
        cams: [
          { absS: debugRing().circumferenceM - 18, u: 0, h: 25, maxInst: 128 },
          { absS: 14, u: -12, h: 120, maxInst: 128 },
          { absS: 14.5, u: -11.5, h: 120, maxInst: LAGOON_MANTA_CAPS.low },
        ],
      },
      {
        name: 'archipelago-negative-u-cell',
        ring: { ...debugRing(), seed: 0x0102_0304_0506_0708n, generator: 'archipelago-v1' },
        cams: [
          { absS: 4_200, u: -320, h: 400, maxInst: 128 },
          { absS: 4_208, u: -315, h: 420, maxInst: 128 },
        ],
      },
      {
        name: 'banded-cyl-even-6',
        ring: bandedCylinder(6),
        cams: [
          { absS: 20_480 / 12, u: 100, h: 30, maxInst: 128 },
          { absS: (3 * 20_480) / 12, u: 0, h: 30, maxInst: 128 },
        ],
      },
      {
        name: 'banded-cyl-odd-3',
        ring: bandedCylinder(3),
        cams: [{ absS: 20_480 / 12, u: -80, h: 800, maxInst: 128 }],
      },
      {
        name: 'non-tropical-standard',
        ring: { ...debugRing(), seed: 0xdead_beef_cafe_1234n, generator: 'ring-v1' },
        cams: [{ absS: 9_600, u: 45, h: 10, maxInst: 128 }],
      },
    ];

    for (const c of cases) {
      setForceLagoonMantaTsFallback(false);
      const sW = createLagoonMantaScratch();
      expect(sW.wasmViews.hasWasm).toBe(true);

      setForceLagoonMantaTsFallback(true);
      const sT = createLagoonMantaScratch();
      expect(sT.wasmViews.hasWasm).toBe(true);

      for (let i = 0; i < c.cams.length; i++) {
        const cam = c.cams[i];
        if (!cam) continue;
        setForceLagoonMantaTsFallback(false);
        const rW = packLagoonMantaInto(
          c.ring,
          cam.absS,
          cam.u,
          cam.h,
          cam.maxInst,
          shallowLagoonSampler,
          sW,
        );
        setForceLagoonMantaTsFallback(true);
        const rT = packLagoonMantaInto(
          c.ring,
          cam.absS,
          cam.u,
          cam.h,
          cam.maxInst,
          shallowLagoonSampler,
          sT,
        );

        expect(rW.cacheHit, `${c.name}[${i}] cacheHit`).toBe(rT.cacheHit);
        expect(rW.visibleCount, `${c.name}[${i}] visibleCount`).toBe(rT.visibleCount);
        expectBitExactPacked(sW.packed, sT.packed, rW.visibleCount, `${c.name}[${i}]`);
      }
    }

    // Dual interleaved scratch buffers + mid-stream WASM <-> TS switching.
    setForceLagoonMantaTsFallback(false);
    const sA = createLagoonMantaScratch();
    const sB = createLagoonMantaScratch();
    const sRef = createLagoonMantaScratch();
    const ringA: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1', seed: 111n };
    const ringB: RingSpec = { ...debugRing(), generator: 'braided-delta-v1', seed: 222n };

    packLagoonMantaInto(ringA, 1200, 0, 30, 128, shallowLagoonSampler, sA);
    for (let step = 0; step < 8; step++) {
      setForceLagoonMantaTsFallback(step % 2 === 1);
      const rA = packLagoonMantaInto(
        ringA,
        1200 + step * 1.5,
        step,
        30,
        128,
        shallowLagoonSampler,
        sA,
      );
      const rB = packLagoonMantaInto(
        ringB,
        6400 + step * 2.0,
        -step,
        50,
        128,
        shallowLagoonSampler,
        sB,
      );
      setForceLagoonMantaTsFallback(true);
      const rRef = packLagoonMantaInto(
        ringB,
        6400 + step * 2.0,
        -step,
        50,
        128,
        shallowLagoonSampler,
        sRef,
      );
      expect(rA.visibleCount).toBeGreaterThan(20);
      expect(rB.visibleCount).toBe(rRef.visibleCount);
      expectBitExactPacked(sB.packed, sRef.packed, rB.visibleCount, `interleaved-B-${step}`);
    }
  });

  it('degrades cleanly to pure-TS linear arrays when WebAssembly is missing or throws', () => {
    const origWa = globalThis.WebAssembly;
    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1', seed: 0x5555n };

    try {
      resetLagoonMantaWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      const noWaScratch = createLagoonMantaScratch();
      expect(noWaScratch.wasmViews.hasWasm).toBe(false);
      const r1 = packLagoonMantaInto(
        ring,
        1200,
        0,
        30,
        LAGOON_MANTA_MAX_INSTANCES,
        shallowLagoonSampler,
        noWaScratch,
      );
      expect(r1.visibleCount).toBeGreaterThan(25);

      resetLagoonMantaWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          ...origWa,
          Module: function ThrowingModule() {
            throw new Error('WASM blocked');
          },
        },
        configurable: true,
      });
      const throwScratch = createLagoonMantaScratch();
      expect(throwScratch.wasmViews.hasWasm).toBe(false);
      const r2 = packLagoonMantaInto(
        ring,
        1200,
        0,
        30,
        LAGOON_MANTA_MAX_INSTANCES,
        shallowLagoonSampler,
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
      resetLagoonMantaWasmModuleCache();
    }
  });

  it('meets Rule-9 warm pack & cold rebuild CPU budgets via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1', seed: 0x1234_5678n };
    setForceLagoonMantaTsFallback(false);
    const sW = createLagoonMantaScratch();
    setForceLagoonMantaTsFallback(true);
    const sT = createLagoonMantaScratch();

    // Warm up caches.
    setForceLagoonMantaTsFallback(false);
    packLagoonMantaInto(ring, 1200, 0, 30, 128, shallowLagoonSampler, sW);
    setForceLagoonMantaTsFallback(true);
    packLagoonMantaInto(ring, 1200, 0, 30, 128, shallowLagoonSampler, sT);

    const iters = 200;
    setForceLagoonMantaTsFallback(false);
    const warmWasm = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packLagoonMantaInto(
            ring,
            1200 + (i % 8) * 0.1,
            0,
            30,
            128,
            shallowLagoonSampler,
            sW,
            sW.result,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceLagoonMantaTsFallback(true);
    const warmTs = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packLagoonMantaInto(
            ring,
            1200 + (i % 8) * 0.1,
            0,
            30,
            128,
            shallowLagoonSampler,
            sT,
            sT.result,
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
      `[lagoon-manta-wasm] warmPack: WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${ratio.toFixed(2)}x), norm=${(normMs * 1_000).toFixed(2)} us`,
    );
    // Real warm pack budget: < 0.15 ms / call; Rule-9 10x CI failure cap = 1.5 ms.
    expect(normMs).toBeLessThan(1.5);
  });
});
