// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/survey/arch.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ArchRayBatchInput,
  type ArchRayBatchOutput,
  intersectRingArch,
  intersectRingArchBatch,
  intersectRingArchTs,
  sectorCoordsAt,
  sweepArchYawPitchBatch,
  viewDirection,
  viewDirectionBatch,
  viewDirectionTs,
} from '../arch.ts';
import { bandRaySpan, bandRaySpanBatch, bandRaySpanTs } from '../survey.ts';
import { ARCH_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeArchKernelBase64,
  getArchWasmRuntime,
  isArchWasmActive,
  setForceArchTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'arch-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

function makeBatchOutput(n: number, withSectors = true): ArchRayBatchOutput {
  return {
    distanceM: new Float64Array(n),
    sNorm: new Float64Array(n),
    uNorm: new Float64Array(n),
    absSM: new Float64Array(n),
    uM: new Float64Array(n),
    phiRad: new Float64Array(n),
    hit: new Uint8Array(n),
    ...(withSectors ? { sectorI: new Int32Array(n), sectorJ: new Int32Array(n) } : {}),
  };
}

describe('sim/survey WAT/WASM arch kernel', () => {
  afterEach(() => {
    setForceArchTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module matching arch-kernel.wasm, bytes.ts, and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isArchWasmActive()).toBe(true);
    const rt = getArchWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    // Verify atob-free B64_LUT decode when globalThis.atob is absent.
    const { spec: fallbackSpec } = ringSpecFromName('fallback-small', presets.small);
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeArchKernelBase64(ARCH_KERNEL_WASM_B64);
      expect(Buffer.compare(bytes, decoded)).toBe(0);
      expect(getArchWasmRuntime()).not.toBeNull();

      // Verify clean automatic TS fallback when WebAssembly is absent.
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRuntime = await import('./runtime.ts');
      const coldArch = await import('../arch.ts');
      expect(coldRuntime.isArchWasmActive()).toBe(false);
      expect(coldRuntime.getArchWasmRuntime()).toBeNull();

      const d = coldArch.viewDirection(0, Math.PI / 6);
      expect(d[0]).toBeCloseTo(Math.cos(Math.PI / 6), 14);
      const hit = coldArch.intersectRingArch(fallbackSpec, { ts0: 2, s: 10, u: 0, h: 5 }, d);
      expect(hit).not.toBeNull();
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }

    setForceArchTsFallback(true);
    expect(isArchWasmActive()).toBe(false);
    setForceArchTsFallback(false);
    expect(isArchWasmActive()).toBe(true);
  });

  it('matches viewDirectionTs (< 1e-14 error) across quadrants, wrap angles, -0, NaN, Inf, and batches', () => {
    const angles: readonly [number, number][] = [
      [0, 0],
      [-0, -0],
      [0, Math.PI / 2],
      [0, -Math.PI / 2],
      [Math.PI, 0],
      [-Math.PI, Math.PI / 4],
      [Math.PI / 2, -Math.PI / 3],
      [25.132741228718345, -1.234567890123456],
      [-12345.6789, 876.54321],
      [9.99e8, -9.99e8],
      [1e12, 0.25], // > 1e9 falls back cleanly to JS Math.sin/cos
      [1e-12, -1e-12],
      [Number.NaN, 0.3],
      [0.3, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.NaN],
    ];

    for (const [yaw, pitch] of angles) {
      const wasmDirVec = viewDirection(yaw, pitch);
      const tsDirVec = viewDirectionTs(yaw, pitch);
      for (let c = 0; c < 3; c++) {
        const w = wasmDirVec[c] ?? Number.NaN;
        const t = tsDirVec[c] ?? Number.NaN;
        if (Object.is(t, -0) || Object.is(t, 0)) {
          expect(Object.is(w, t)).toBe(true);
        } else {
          expect(Math.abs(w - t)).toBeLessThan(1e-14);
        }
      }
    }

    // Multi-chunk batch parity (600 > 512).
    const count = 600;
    const yaws = new Float64Array(count);
    const pitches = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      yaws[i] = i % 73 === 0 ? Number.NaN : (i - 300) * 0.137;
      pitches[i] = i % 97 === 0 ? -0 : ((i % 31) - 15) * 0.1;
    }
    const batchOut = {
      dirX: new Float64Array(count),
      dirY: new Float64Array(count),
      dirZ: new Float64Array(count),
    };
    expect(viewDirectionBatch(yaws, pitches, count, batchOut)).toBe(count);
    for (let i = 0; i < count; i++) {
      const ref = viewDirectionTs(yaws[i] ?? 0, pitches[i] ?? 0);
      expect(Math.abs((batchOut.dirX[i] ?? 0) - ref[0])).toBeLessThan(1e-14);
      expect(Math.abs((batchOut.dirY[i] ?? 0) - ref[1])).toBeLessThan(1e-14);
      expect(Math.abs((batchOut.dirZ[i] ?? 0) - ref[2])).toBeLessThan(1e-14);
    }
  });

  it('matches bandRaySpanTs bit-for-bit (0 ULP) for single queries and multi-chunk batches', () => {
    const cases: readonly [number, number, number, number][] = [
      [0, 0, 5000, 10000],
      [5000, 1e-13, 5000, 10000],
      [5000.1, 0, 5000, 10000],
      [-4500, 0.8, 5000, 50000],
      [4500, 0.8, 5000, 50000],
      [-5500, 0.8, 5000, 50000],
      [-5500, -0.8, 5000, 50000],
      [-0, -0, 5000, 10000],
      [Number.NaN, 0.5, 5000, 10000],
      [0, Number.POSITIVE_INFINITY, 5000, 10000],
      [0, 0.5, 0, 10000],
      [0, 0.5, 5000, 0],
    ];
    for (const [u0, du, hw, maxD] of cases) {
      const w = bandRaySpan(u0, du, hw, maxD);
      const t = bandRaySpanTs(u0, du, hw, maxD);
      if (t === null) {
        expect(w).toBeNull();
      } else {
        expect(w).not.toBeNull();
        expect(Object.is(w?.[0], t[0])).toBe(true);
        expect(Object.is(w?.[1], t[1])).toBe(true);
      }
    }

    const n = 600;
    const u0s = new Float64Array(n);
    const dus = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      u0s[i] = i % 11 === 0 ? Number.NaN : ((i % 25) - 12) * 500;
      dus[i] = i % 17 === 0 ? 0 : ((i % 19) - 9) * 0.11;
    }
    const outStart = new Float64Array(n);
    const outEnd = new Float64Array(n);
    const outHit = new Uint8Array(n);
    const hits = bandRaySpanBatch(u0s, dus, n, 5000, 20000, outStart, outEnd, outHit);
    let expectedHits = 0;
    for (let i = 0; i < n; i++) {
      const t = bandRaySpanTs(u0s[i] ?? 0, dus[i] ?? 0, 5000, 20000);
      if (t === null) {
        expect(outHit[i]).toBe(0);
      } else {
        expectedHits++;
        expect(outHit[i]).toBe(1);
        expect(Object.is(outStart[i], t[0])).toBe(true);
        expect(Object.is(outEnd[i], t[1])).toBe(true);
      }
    }
    expect(hits).toBe(expectedHits);
  });

  it("matches intersectRingArchTs across all ring & O'Neill cylinder presets, wrap seams, grazing/miss rays, and extreme edge cases", () => {
    const allPresets = [...Object.entries(presets), ...Object.entries(cylinderPresets)];
    for (const [classId, overrides] of allPresets) {
      const { spec } = ringSpecFromName(`wasm-arch-${classId}`, overrides);
      const tiles = spec.circumferenceM / TILE_BASE_M;
      const positions: RingPos[] = [
        { ts0: 0, s: 0, u: 0, h: 0 },
        { ts0: tiles - 1, s: TILE_BASE_M - 0.25, u: spec.widthM * 0.25, h: 1200 },
        { ts0: 1e308, s: 12, u: -0, h: 0 },
        { ts0: 1e308, s: 1e308, u: 0, h: 50 },
        { ts0: 10, s: 32, u: -spec.widthM * 0.49, h: spec.radiusM * 0.5 },
      ];
      const dirs: readonly [number, number, number][] = [
        viewDirectionTs(0, Math.PI / 6),
        viewDirectionTs(Math.PI, Math.PI / 4),
        viewDirectionTs(0.2, 0.35),
        viewDirectionTs(-0.4, -0.15),
        viewDirectionTs(Math.PI / 2, 0.4), // rim miss
        [0, 1, 0], // straight across (a <= 1e-18)
        [0, 0, 0], // zero vector
        [1e200, 2e200, 3e200], // huge unnormalized direction
        [1e-200, 0, 1e-200], // tiny unnormalized direction
        [-0, -0, 1],
        [Number.NaN, 0, 1],
      ];

      for (const pos of positions) {
        for (const dir of dirs) {
          const w = intersectRingArch(spec, pos, dir);
          const t = intersectRingArchTs(spec, pos, dir);
          if (t === null) {
            expect(w, `${classId} miss`).toBeNull();
          } else {
            expect(w, `${classId} hit`).not.toBeNull();
            if (!w) continue;
            expect(Math.abs(w.distanceM - t.distanceM) / Math.max(1, t.distanceM)).toBeLessThan(
              1e-13,
            );
            expect(Math.abs(w.sNorm - t.sNorm)).toBeLessThan(1e-13);
            expect(Math.abs(w.uNorm - t.uNorm)).toBeLessThan(1e-13);
            expect(Math.abs(w.absSM - t.absSM) / Math.max(1, spec.circumferenceM)).toBeLessThan(
              1e-13,
            );
            expect(Math.abs(w.uM - t.uM) / Math.max(1, spec.widthM)).toBeLessThan(1e-13);
            expect(Math.abs(w.phiRad - t.phiRad)).toBeLessThan(1e-13);
          }
        }
      }
    }

    // Extreme R = 1e200 discriminant overflow must return null cleanly.
    const { spec: base } = ringSpecFromName('wasm-arch-overflow', presets.small);
    expect(
      intersectRingArch({ ...base, radiusM: 1e200 }, { ts0: 0, s: 0, u: 0, h: 1e199 }, [1, 0, 1]),
    ).toBeNull();
  });

  it('matches intersectRingArchBatch & sweepArchYawPitchBatch (incl. sectors & >512 chunks) vs pure TS', () => {
    const { spec } = ringSpecFromName('wasm-sweep', presets.orbital);
    const pos: RingPos = {
      ts0: spec.circumferenceM / TILE_BASE_M - 2,
      s: 45,
      u: spec.widthM * 0.1,
      h: 500,
    };
    const count = 640;
    const yaws = new Float64Array(count);
    const pitches = new Float64Array(count);
    const ts0s = new Float64Array(count);
    const ss = new Float64Array(count);
    const us = new Float64Array(count);
    const hs = new Float64Array(count);
    const dirXs = new Float64Array(count);
    const dirYs = new Float64Array(count);
    const dirZs = new Float64Array(count);

    for (let i = 0; i < count; i++) {
      yaws[i] = ((i % 32) - 16) * 0.2;
      pitches[i] = -0.3 + (i / count) * 1.8;
      ts0s[i] = pos.ts0 + (i % 5);
      ss[i] = pos.s;
      us[i] = pos.u;
      hs[i] = pos.h;
      const d = viewDirectionTs(yaws[i] ?? 0, pitches[i] ?? 0);
      dirXs[i] = d[0];
      dirYs[i] = d[1];
      dirZs[i] = d[2];
    }

    // 1. sweepArchYawPitchBatch parity (WASM vs TS fallback).
    const sweepWasm = makeBatchOutput(count, true);
    const hitsWasm = sweepArchYawPitchBatch(spec, pos, yaws, pitches, count, sweepWasm);
    setForceArchTsFallback(true);
    const sweepTs = makeBatchOutput(count, true);
    const hitsTs = sweepArchYawPitchBatch(spec, pos, yaws, pitches, count, sweepTs);
    setForceArchTsFallback(false);

    expect(hitsWasm).toBe(hitsTs);
    expect(hitsWasm).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      expect(sweepWasm.hit[i]).toBe(sweepTs.hit[i]);
      if (sweepTs.hit[i]) {
        expect(
          Math.abs((sweepWasm.distanceM[i] ?? 0) - (sweepTs.distanceM[i] ?? 0)) /
            Math.max(1, sweepTs.distanceM[i] ?? 1),
        ).toBeLessThan(1e-13);
        expect(Math.abs((sweepWasm.sNorm[i] ?? 0) - (sweepTs.sNorm[i] ?? 0))).toBeLessThan(1e-13);
        expect(Math.abs((sweepWasm.uM[i] ?? 0) - (sweepTs.uM[i] ?? 0))).toBeLessThan(1e-8);
        const expectedSector = sectorCoordsAt(spec, sweepWasm.absSM[i] ?? 0, sweepWasm.uM[i] ?? 0);
        expect(sweepWasm.sectorI?.[i]).toBe(expectedSector.i);
        expect(sweepWasm.sectorJ?.[i]).toBe(expectedSector.j);
      }
    }

    // 2. intersectRingArchBatch parity.
    const rayIn: ArchRayBatchInput = {
      ts0: ts0s,
      s: ss,
      u: us,
      h: hs,
      dirX: dirXs,
      dirY: dirYs,
      dirZ: dirZs,
    };
    const batchWasm = makeBatchOutput(count, false);
    const batchTs = makeBatchOutput(count, false);
    const batchHitsWasm = intersectRingArchBatch(spec, rayIn, count, batchWasm);
    setForceArchTsFallback(true);
    const batchHitsTs = intersectRingArchBatch(spec, rayIn, count, batchTs);
    setForceArchTsFallback(false);
    expect(batchHitsWasm).toBe(batchHitsTs);
    for (let i = 0; i < count; i++) {
      expect(batchWasm.hit[i]).toBe(batchTs.hit[i]);
      if (batchTs.hit[i]) {
        expect(
          Math.abs((batchWasm.distanceM[i] ?? 0) - (batchTs.distanceM[i] ?? 0)) /
            Math.max(1, batchTs.distanceM[i] ?? 1),
        ).toBeLessThan(1e-13);
      }
    }
  });

  it('meets batch arch-ray sweep budget cleanly via measureBudget', async () => {
    const { spec } = ringSpecFromName('wasm-bench', presets.orbital);
    const pos: RingPos = { ts0: 100, s: 12.5, u: 0, h: 150 };
    const n = 512;
    const yaws = new Float64Array(n);
    const pitches = new Float64Array(n);
    const u0s = new Float64Array(n);
    const dus = new Float64Array(n);
    const ts0s = new Float64Array(n);
    const ss = new Float64Array(n);
    const us = new Float64Array(n);
    const hs = new Float64Array(n);
    const dirXs = new Float64Array(n);
    const dirYs = new Float64Array(n);
    const dirZs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      yaws[i] = ((i % 32) - 16) * 0.08;
      pitches[i] = 0.05 + (i / n) * 1.3;
      const d = viewDirectionTs(yaws[i] ?? 0, pitches[i] ?? 0);
      dirXs[i] = d[0];
      dirYs[i] = d[1];
      dirZs[i] = d[2];
      u0s[i] = ((i % 20) - 10) * 500;
      dus[i] = d[1];
      ts0s[i] = pos.ts0 + (i % 4);
      ss[i] = pos.s;
      us[i] = pos.u;
      hs[i] = pos.h;
    }
    const out = makeBatchOutput(n, true);
    const dirOut = {
      dirX: new Float64Array(n),
      dirY: new Float64Array(n),
      dirZ: new Float64Array(n),
    };
    const spanStart = new Float64Array(n);
    const spanEnd = new Float64Array(n);
    const spanHit = new Uint8Array(n);
    const rayIn: ArchRayBatchInput = {
      ts0: ts0s,
      s: ss,
      u: us,
      h: hs,
      dirX: dirXs,
      dirY: dirYs,
      dirZ: dirZs,
    };
    const sweepRepeats = 200;

    // Warm up runtime before measurement.
    sweepArchYawPitchBatch(spec, pos, yaws, pitches, n, out);
    intersectRingArchBatch(spec, rayIn, n, out);
    viewDirectionBatch(yaws, pitches, n, dirOut);
    bandRaySpanBatch(u0s, dus, n, spec.widthM * 0.5, 50_000, spanStart, spanEnd, spanHit);

    // Real budget: 0.25 ms per 512-ray sweep (50 ms for 200 sweeps); Rule-9 CI ceiling: 10x (500 ms).
    const mWasmSweep = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          sweepArchYawPitchBatch(spec, pos, yaws, pitches, n, out);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmArch = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          intersectRingArchBatch(spec, rayIn, n, out);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmDir = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          viewDirectionBatch(yaws, pitches, n, dirOut);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmBand = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          bandRaySpanBatch(u0s, dus, n, spec.widthM * 0.5, 50_000, spanStart, spanEnd, spanHit);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceArchTsFallback(true);
    const mTsSweep = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          sweepArchYawPitchBatch(spec, pos, yaws, pitches, n, out);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsArch = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          intersectRingArchBatch(spec, rayIn, n, out);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsDir = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          viewDirectionBatch(yaws, pitches, n, dirOut);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsBand = await measureBudget(
      () => {
        for (let r = 0; r < sweepRepeats; r++) {
          bandRaySpanBatch(u0s, dus, n, spec.widthM * 0.5, 50_000, spanStart, spanEnd, spanHit);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setForceArchTsFallback(false);

    const fmt = (
      label: string,
      w: { ms: number; normalisedMs: number },
      t: { ms: number; normalisedMs: number },
    ) => {
      const wMs = w.normalisedMs / sweepRepeats;
      const tMs = t.normalisedMs / sweepRepeats;
      return `${label}: wasm=${wMs.toFixed(4)} ms (raw=${(w.ms / sweepRepeats).toFixed(4)} ms) vs ts=${tMs.toFixed(4)} ms (${(tMs / Math.max(1e-6, wMs)).toFixed(2)}x)`;
    };
    console.info(
      [
        fmt('sweepArchYawPitchBatch(512)', mWasmSweep, mTsSweep),
        fmt('intersectRingArchBatch(512)', mWasmArch, mTsArch),
        fmt('viewDirectionBatch(512)', mWasmDir, mTsDir),
        fmt('bandRaySpanBatch(512)', mWasmBand, mTsBand),
      ].join(' | '),
    );
    expect(mWasmSweep.normalisedMs).toBeLessThan(500);
    expect(mWasmArch.normalisedMs).toBeLessThan(500);
    expect(mWasmDir.normalisedMs).toBeLessThan(200);
    expect(mWasmBand.normalisedMs).toBeLessThan(100);
  });
});
