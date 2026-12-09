// Parity, fallback, binary hygiene, and Rule-9 budget tests for the
// `render/glacier-calving` linear-memory WAT/WASM placement & packing kernel (`#736`, `#3111`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  GLACIER_CALVING_INSTANCE_FLOATS,
  GLACIER_CALVING_LOW_INSTANCES,
  GLACIER_CALVING_MAX_INSTANCES,
  GlacierCalvingCellCache,
  packGlacierCalvingInto,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  decodeGlacierCalvingKernelBytes,
  resetGlacierCalvingWasmModuleCache,
  setForceGlacierCalvingTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(wasmDir, '../../../../..');

/** Steep tidewater glacier ice-cliff shelf dipping smoothly into cold fjord water. */
function fjordIceCliffSampler(_ring: RingSpec, absS: number, u: number): number {
  const sWave = Math.sin(absS * 0.015) * 35;
  return -8 + 18 * Math.tanh((u + sWave - 40) * 0.06);
}

function bandedCylinder(bands: number): RingSpec {
  const circumferenceM = 20_480;
  return {
    ...debugRing(),
    generator: 'alpine-fjord-v1',
    seed: 0x3344_5566_7788_99aan,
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
  const n = count * GLACIER_CALVING_INSTANCE_FLOATS;
  const ua = new Uint32Array(a.buffer, a.byteOffset, n);
  const ub = new Uint32Array(b.buffer, b.byteOffset, n);
  for (let i = 0; i < n; i++) {
    expect(ua[i], `${label} float[${i}] bit mismatch (${a[i]} vs ${b[i]})`).toBe(ub[i]);
  }
}

afterEach(() => {
  setForceGlacierCalvingTsFallback(false);
  resetGlacierCalvingWasmModuleCache();
});

describe('render/glacier-calving WASM placement kernel', () => {
  it('stays <= 4,096 B, zero-import, decodes without atob/Buffer, matches .wat, and clamps bounds safely', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'glacier-calving-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4_096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const origAtob = globalThis.atob;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    let decoded: Uint8Array;
    try {
      decoded = decodeGlacierCalvingKernelBytes();
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
    }
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(wasmBytes))).toBe(0);
    expect(decodeGlacierCalvingKernelBytes('!!!').byteLength).toBe(0);
    expect(decodeGlacierCalvingKernelBytes('A').byteLength).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportsList = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportsList).toEqual([
      'commitGlacierCliff',
      'evalGlacierSpawn',
      'mem',
      'packGlacierAnchors',
    ]);

    const inst = new WebAssembly.Instance(mod, {});
    const mem = inst.exports.mem as WebAssembly.Memory;
    const evalGlacierSpawn = inst.exports.evalGlacierSpawn as (
      seedLo: number,
      isWrap: number,
      iu: number,
      cellCenterS: number,
      cellCenterU: number,
      cellSizeM: number,
      circ: number,
      effectiveSpawn: number,
    ) => number;
    const commitGlacierCliff = inst.exports.commitGlacierCliff as (
      anchorIdx: number,
      seedLo: number,
      isWrap: number,
      iu: number,
      absS: number,
      absU: number,
      h: number,
      hSp: number,
      hSm: number,
      hUp: number,
      hUm: number,
      invTwoStep: number,
      minSlope: number,
      baseIntensity: number,
    ) => number;
    const packGlacierAnchors = inst.exports.packGlacierAnchors as (
      anchorCount: number,
      maxInstances: number,
      camS: number,
      camU: number,
      circ: number,
      maxDistM: number,
    ) => number;

    expect(mem.buffer.byteLength).toBe(65_536);

    // Out-of-range / NaN bounds checks (zero traps, zero growth).
    expect(evalGlacierSpawn(1, 0, 0, 18, 18, 36, 0, 1)).toBe(0);
    expect(evalGlacierSpawn(1, 0, 0, 18, 18, 36, Number.NaN, 1)).toBe(0);
    expect(commitGlacierCliff(-1, 1, 0, 0, 0, 0, 4, 12, -2, 8, -3, 1 / 48, 0.35, 0.72)).toBe(0);
    expect(commitGlacierCliff(1024, 1, 0, 0, 0, 0, 4, 12, -2, 8, -3, 1 / 48, 0.35, 0.72)).toBe(0);
    expect(commitGlacierCliff(0, 1, 0, 0, 0, 0, 4, Number.NaN, -2, 8, -3, 1 / 48, 0.35, 0.72)).toBe(
      0,
    );
    expect(packGlacierAnchors(0, 96, 0, 0, 1000, 400)).toBe(0);
    expect(packGlacierAnchors(-4, 96, 0, 0, 1000, 400)).toBe(0);
    expect(packGlacierAnchors(2000, 500, Number.NaN, 0, 1000, 400)).toBe(0);
    expect(packGlacierAnchors(10, 96, 0, 0, 1000, -10)).toBe(0);
    expect(mem.buffer.byteLength).toBe(65_536);

    const watSrc = readFileSync(join(wasmDir, 'glacier-calving-kernel.wat'), 'utf8');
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

  it('produces 0-ULP bit-exact packed Float32 buffers vs TS fallback across glacial/fjord/selective/seam/banded/dual/mid-stream cases', () => {
    const cases: ReadonlyArray<{
      name: string;
      ring: RingSpec;
      cams: ReadonlyArray<{ absS: number; u: number; maxInst: number }>;
    }> = [
      {
        name: 'glacial-icecap-seam-wrap',
        ring: { ...debugRing(), seed: 0x0a1b_2c3d_4e5f_6071n, generator: 'glacial-icecap-v1' },
        cams: [
          { absS: debugRing().circumferenceM - 15, u: 40, maxInst: GLACIER_CALVING_MAX_INSTANCES },
          { absS: 12, u: 42, maxInst: GLACIER_CALVING_MAX_INSTANCES },
          { absS: 14, u: 45, maxInst: GLACIER_CALVING_LOW_INSTANCES },
        ],
      },
      {
        name: 'selective-ring-v1',
        ring: { ...debugRing(), seed: 0xfeed_face_dead_beefn, generator: 'ring-v1' },
        cams: [
          { absS: 3_600, u: 40, maxInst: GLACIER_CALVING_MAX_INSTANCES },
          { absS: 3_610, u: 44, maxInst: GLACIER_CALVING_MAX_INSTANCES },
        ],
      },
      {
        name: 'banded-fjord-even-6',
        ring: bandedCylinder(6),
        cams: [
          { absS: 20_480 / 12, u: 40, maxInst: 96 },
          { absS: (3 * 20_480) / 12, u: 40, maxInst: 96 },
        ],
      },
      {
        name: 'banded-fjord-odd-3',
        ring: bandedCylinder(3),
        cams: [{ absS: 20_480 / 12, u: 40, maxInst: 96 }],
      },
    ];

    const outW = new Float32Array(GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS);
    const outT = new Float32Array(GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS);

    for (const c of cases) {
      setForceGlacierCalvingTsFallback(false);
      const cacheW = new GlacierCalvingCellCache();
      expect(cacheW.usesWasm).toBe(true);

      setForceGlacierCalvingTsFallback(true);
      const cacheT = new GlacierCalvingCellCache();
      expect(cacheT.usesWasm).toBe(false);

      for (let i = 0; i < c.cams.length; i++) {
        const cam = c.cams[i];
        if (!cam) continue;
        setForceGlacierCalvingTsFallback(false);
        const rW = packGlacierCalvingInto(
          c.ring,
          cam.absS,
          cam.u,
          40,
          true,
          fjordIceCliffSampler,
          cacheW,
          outW,
          { maxInstances: cam.maxInst, spawnChance: 1 },
        );
        setForceGlacierCalvingTsFallback(true);
        const rT = packGlacierCalvingInto(
          c.ring,
          cam.absS,
          cam.u,
          40,
          true,
          fjordIceCliffSampler,
          cacheT,
          outT,
          { maxInstances: cam.maxInst, spawnChance: 1 },
        );

        expect(rW.skipReason, `${c.name}[${i}] skipReason`).toBe(rT.skipReason);
        expect(rW.cacheHit, `${c.name}[${i}] cacheHit`).toBe(rT.cacheHit);
        expect(rW.probesThisFrame, `${c.name}[${i}] probes`).toBe(rT.probesThisFrame);
        expect(rW.visibleCount, `${c.name}[${i}] visibleCount`).toBe(rT.visibleCount);
        expectBitExactPacked(outW, outT, rW.visibleCount, `${c.name}[${i}]`);
      }
    }

    // Dual interleaved caches + mid-stream WASM <-> TS switching.
    setForceGlacierCalvingTsFallback(false);
    const cacheA = new GlacierCalvingCellCache();
    const cacheB = new GlacierCalvingCellCache();
    const cacheRef = new GlacierCalvingCellCache();
    const ringA: RingSpec = { ...debugRing(), generator: 'glacial-icecap-v1', seed: 101n };
    const ringB: RingSpec = { ...debugRing(), generator: 'alpine-fjord-v1', seed: 202n };
    const bufA = new Float32Array(96 * 12);
    const bufB = new Float32Array(96 * 12);
    const bufRef = new Float32Array(96 * 12);

    packGlacierCalvingInto(ringA, 800, 40, 30, true, fjordIceCliffSampler, cacheA, bufA, {
      spawnChance: 1,
    });
    for (let step = 0; step < 8; step++) {
      setForceGlacierCalvingTsFallback(step % 2 === 1);
      const rA = packGlacierCalvingInto(
        ringA,
        800 + step,
        40,
        30,
        true,
        fjordIceCliffSampler,
        cacheA,
        bufA,
        { spawnChance: 1 },
      );
      const rB = packGlacierCalvingInto(
        ringB,
        4000 + step * 2,
        42,
        40,
        true,
        fjordIceCliffSampler,
        cacheB,
        bufB,
        { spawnChance: 1 },
      );
      setForceGlacierCalvingTsFallback(true);
      const rRef = packGlacierCalvingInto(
        ringB,
        4000 + step * 2,
        42,
        40,
        true,
        fjordIceCliffSampler,
        cacheRef,
        bufRef,
        { spawnChance: 1 },
      );
      expect(rA.visibleCount).toBeGreaterThan(8);
      expect(rB.visibleCount).toBe(rRef.visibleCount);
      expectBitExactPacked(bufB, bufRef, rB.visibleCount, `interleaved-B-${step}`);
    }
  });

  it('degrades cleanly to pure-TS linear arrays when WebAssembly is missing or throws', () => {
    const origWa = globalThis.WebAssembly;
    const ring: RingSpec = { ...debugRing(), generator: 'glacial-icecap-v1', seed: 0x7777n };
    const out1 = new Float32Array(GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS);
    const out2 = new Float32Array(GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS);

    try {
      resetGlacierCalvingWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      const noWaCache = new GlacierCalvingCellCache();
      expect(noWaCache.usesWasm).toBe(false);
      const r1 = packGlacierCalvingInto(
        ring,
        0,
        40,
        30,
        true,
        fjordIceCliffSampler,
        noWaCache,
        out1,
        {
          spawnChance: 1,
        },
      );
      expect(r1.visibleCount).toBeGreaterThan(8);

      resetGlacierCalvingWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          ...origWa,
          Module: function ThrowingModule() {
            throw new Error('WASM disabled');
          },
        },
        configurable: true,
      });
      const throwCache = new GlacierCalvingCellCache();
      expect(throwCache.usesWasm).toBe(false);
      const r2 = packGlacierCalvingInto(
        ring,
        0,
        40,
        30,
        true,
        fjordIceCliffSampler,
        throwCache,
        out2,
        { spawnChance: 1 },
      );
      expect(r2.visibleCount).toBe(r1.visibleCount);
      expectBitExactPacked(out1, out2, r1.visibleCount, 'fallback-parity');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWa, configurable: true });
      resetGlacierCalvingWasmModuleCache();
    }
  });

  it('meets Rule-9 warm pack CPU budget via measureBudget', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'glacial-icecap-v1', seed: 0x4567n };
    setForceGlacierCalvingTsFallback(false);
    const cacheW = new GlacierCalvingCellCache();
    setForceGlacierCalvingTsFallback(true);
    const cacheT = new GlacierCalvingCellCache();

    const out = new Float32Array(GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS);
    const resOut = {
      skipReason: 'ok' as const,
      visibleCount: 0,
      cacheHit: false,
      probesThisFrame: 0,
    };

    setForceGlacierCalvingTsFallback(false);
    packGlacierCalvingInto(
      ring,
      0,
      40,
      30,
      true,
      fjordIceCliffSampler,
      cacheW,
      out,
      { spawnChance: 1 },
      resOut,
    );
    setForceGlacierCalvingTsFallback(true);
    packGlacierCalvingInto(
      ring,
      0,
      40,
      30,
      true,
      fjordIceCliffSampler,
      cacheT,
      out,
      { spawnChance: 1 },
      resOut,
    );

    const iters = 200;
    setForceGlacierCalvingTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packGlacierCalvingInto(
            ring,
            (i % 8) * 0.25,
            40,
            30,
            true,
            fjordIceCliffSampler,
            cacheW,
            out,
            { spawnChance: 1 },
            resOut,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceGlacierCalvingTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          packGlacierCalvingInto(
            ring,
            (i % 8) * 0.25,
            40,
            30,
            true,
            fjordIceCliffSampler,
            cacheT,
            out,
            { spawnChance: 1 },
            resOut,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (wasmRes.ms / iters) * 1_000;
    const tsUs = (tsRes.ms / iters) * 1_000;
    const normMs = wasmRes.normalisedMs / iters;
    const ratio = tsUs / Math.max(0.01, wasmUs);
    console.info(
      `[glacier-calving-wasm] warmPack: WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${ratio.toFixed(2)}x), norm=${(normMs * 1_000).toFixed(2)} us`,
    );
    // Real warm budget: < 0.20 ms / call; Rule-9 10x CI failure cap = 2.0 ms.
    expect(normMs).toBeLessThan(2.0);
  });
});
