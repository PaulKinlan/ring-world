// WAT/WASM parity, binary size, fallback, and Rule-9 measureBudget tests for sim/markings (`Refs #736`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { createVolumeStore, heightAt, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sampleMarkingSurface } from '../surface.ts';
import { MAX_MARKING_REACH_M } from '../types.ts';
import { MARKINGS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeMarkingsWasmB64,
  getMarkingsWasmRuntime,
  isMarkingsWasmActive,
  normalisePosBatch,
  normalisePosBatchTs,
  type SurfaceFrameBatchInput,
  type SurfaceFrameBatchOutput,
  setForceMarkingsTsFallback,
  solveSurfaceFrameBatch,
  solveSurfaceFrameBatchTs,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'markings-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next binary location.
    }
  }
  return null;
}

function allocFrameOut(n: number): SurfaceFrameBatchOutput {
  return {
    nx: new Float64Array(n),
    ny: new Float64Array(n),
    nz: new Float64Array(n),
    tx: new Float64Array(n),
    ty: new Float64Array(n),
    tz: new Float64Array(n),
    ceiling: new Uint8Array(n),
  };
}

describe('sim/markings zero-import WAT/WASM surface kernel (Refs #736)', () => {
  afterEach(() => {
    setForceMarkingsTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module with static memory, atob-free decode, and WebAssembly fallback', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getMarkingsWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(isMarkingsWasmActive()).toBe(true);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(Buffer.compare(decodeMarkingsWasmB64(MARKINGS_KERNEL_WASM_B64), bytes)).toBe(0);

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const cold = await import('./runtime.ts');
      expect(cold.isMarkingsWasmActive()).toBe(false);
      expect(cold.getMarkingsWasmRuntime()).toBeNull();

      const ts0 = new Float64Array([-1, 0]);
      const s = new Float64Array([70, -1e-15]);
      expect(cold.normalisePosBatch(ts0, s, 2, 16 * CIRC_QUANTUM_M)).toBe(2);
      expect(ts0[0]).toBe(0);
      expect(s[0]).toBe(6);

      const out = allocFrameOut(1);
      expect(
        cold.solveSurfaceFrameBatch(
          {
            count: 1,
            gx: new Float64Array([0]),
            gy: new Float64Array([0]),
            gz: new Float64Array([-1]),
            yaw: new Float64Array([0.5]),
            pitch: new Float64Array([-0.8]),
            roll: new Float64Array([0.3]),
          },
          out,
        ),
      ).toBe(1);
      expect(out.nz[0]).toBeCloseTo(1, 12);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }
  });

  it('matches pure-TS across ring/cylinder seams, collinear/roll/NaN/1e12 edge cases, >512 batches, and real terrain', () => {
    const specs = [
      ringSpecFromName('small-mark', presets.small).spec,
      ringSpecFromName('great-mark', presets.great).spec,
      ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ringSpecFromName('island-banded', cylinderPresets.islandThreeBanded).spec,
    ];

    // 1. 0-ULP (Object.is) normalisePosBatch parity across presets & 1,037-item multi-chunk seam wraps.
    for (const spec of specs) {
      const C = spec.circumferenceM;
      const tiles = C / TILE_BASE_M;
      const n = 1_037;
      const wTs0 = new Float64Array(n);
      const wS = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        if (i === 0) {
          wTs0[i] = tiles - 1;
          wS[i] = 70.5;
        } else if (i === 1) {
          wTs0[i] = 0;
          wS[i] = -1e-15;
        } else if (i === 2) {
          wTs0[i] = -3.25;
          wS[i] = -0;
        } else if (i === 3) {
          wTs0[i] = Number.NaN;
          wS[i] = 10;
        } else {
          wTs0[i] = (i % 5 === 0 ? tiles - 1 : 0) + (i % 7) - 3;
          wS[i] = (i % 9) * 18 - 40;
        }
      }
      const tTs0 = new Float64Array(wTs0);
      const tS = new Float64Array(wS);
      expect(normalisePosBatch(wTs0, wS, n, C)).toBe(n);
      expect(normalisePosBatchTs(tTs0, tS, n, C)).toBe(n);
      for (let i = 0; i < n; i++) {
        expect(Object.is(wTs0[i], tTs0[i])).toBe(true);
        expect(Object.is(wS[i], tS[i])).toBe(true);
      }
    }

    // 2. Differential parity for solveSurfaceFrameBatch across 1,037 edge & general frames.
    const n = 1_037;
    const input: SurfaceFrameBatchInput = {
      count: n,
      gx: new Float64Array(n),
      gy: new Float64Array(n),
      gz: new Float64Array(n),
      yaw: new Float64Array(n),
      pitch: new Float64Array(n),
      roll: new Float64Array(n),
    };
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        // Collinear normal with player right vector (yaw=0 -> ref=(0,1,0), normal=(0,1,0))
        input.gx[i] = 0;
        input.gy[i] = -1;
        input.gz[i] = 0;
        input.yaw[i] = 0;
        input.pitch[i] = 0;
        input.roll[i] = 0.4;
      } else if (i === 1) {
        // Collinear normal with |nx| >= 0.9 fallback (yaw=pi/2 -> ref=(-1,0,0), normal=(-1,0,0))
        input.gx[i] = 1;
        input.gy[i] = 0;
        input.gz[i] = 0;
        input.yaw[i] = Math.PI * 0.5;
        input.pitch[i] = 0;
        input.roll[i] = -1.2;
      } else if (i === 2) {
        // Zero gradient -> backFallback from viewDirection
        input.gx[i] = 0;
        input.gy[i] = 0;
        input.gz[i] = 0;
        input.yaw[i] = 1.1;
        input.pitch[i] = -0.7;
        input.roll[i] = Number.NaN;
      } else if (i === 3) {
        // Extreme 1e12 angle triggers exact TS fallback cleanly
        input.gx[i] = 0.2;
        input.gy[i] = -0.3;
        input.gz[i] = -0.9;
        input.yaw[i] = 1e12;
        input.pitch[i] = -0.5;
        input.roll[i] = 0.25;
      } else if (i === 4) {
        // Huge 1e200 gradient & -0 roll
        input.gx[i] = 1e200;
        input.gy[i] = -2e200;
        input.gz[i] = 0.5e200;
        input.yaw[i] = -0;
        input.pitch[i] = 0.6;
        input.roll[i] = -0;
      } else if (i === 5) {
        // Non-finite gradient & ceiling normal
        input.gx[i] = Number.NaN;
        input.gy[i] = 1;
        input.gz[i] = 1;
        input.yaw[i] = 0.3;
        input.pitch[i] = 1.2;
        input.roll[i] = 0;
      } else {
        input.gx[i] = Math.sin(i * 0.71);
        input.gy[i] = Math.cos(i * 1.13);
        input.gz[i] = Math.sin(i * 0.37) * 1.5;
        input.yaw[i] = (i % 40) * 0.23 - 4.5;
        input.pitch[i] = ((i % 20) - 10) * 0.14;
        input.roll[i] = i % 5 === 0 ? 0 : ((i % 13) - 6) * 0.41;
      }
    }
    const wOut = allocFrameOut(n);
    const tOut = allocFrameOut(n);
    expect(solveSurfaceFrameBatch(input, wOut)).toBe(n);
    expect(solveSurfaceFrameBatchTs(input, tOut)).toBe(n);
    for (let i = 0; i < n; i++) {
      expect(wOut.ceiling[i]).toBe(tOut.ceiling[i]);
      expect(Math.abs((wOut.nx[i] ?? 0) - (tOut.nx[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      expect(Math.abs((wOut.ny[i] ?? 0) - (tOut.ny[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      expect(Math.abs((wOut.nz[i] ?? 0) - (tOut.nz[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      expect(Math.abs((wOut.tx[i] ?? 0) - (tOut.tx[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      expect(Math.abs((wOut.ty[i] ?? 0) - (tOut.ty[i] ?? 0))).toBeLessThanOrEqual(1e-13);
      expect(Math.abs((wOut.tz[i] ?? 0) - (tOut.tz[i] ?? 0))).toBeLessThanOrEqual(1e-13);
    }

    // 3. Real worldgen terrain + edited rock overhang end-to-end sampleMarkingSurface parity.
    const smallSpec = specs[0];
    if (!smallSpec) return;
    const ctx = ringContext(smallSpec);
    let dryPos: RingPos | null = null;
    for (let ts0 = 0; ts0 < 400 && !dryPos; ts0 += 3) {
      const h = heightAt(ctx, ts0, 16, 0);
      if (h > 40) dryPos = { ts0, s: 16, u: 0, h };
    }
    expect(dryPos).not.toBeNull();
    if (dryPos) {
      const store = createVolumeStore(ctx);
      store.applyBrush({
        kind: 'fill',
        centre: { ts0: dryPos.ts0, s: dryPos.s, u: dryPos.u, h: dryPos.h + 5.5 },
        radiusM: 3,
        strength: 1,
        material: ctx.materialIds.rock,
      });
      for (const [view, roll] of [
        [{ pos: { ...dryPos, h: dryPos.h + 2 }, yaw: 0.4, pitch: -Math.PI * 0.48 }, Math.PI * 0.25],
        [{ pos: { ...dryPos, h: dryPos.h + 1.5 }, yaw: -1.1, pitch: Math.PI * 0.48 }, -0.7],
        [{ pos: { ...dryPos, h: dryPos.h + 2 }, yaw: 1e12, pitch: -Math.PI * 0.48 }, 0.2],
      ] as const) {
        setForceMarkingsTsFallback(false);
        const wSample = sampleMarkingSurface(ctx, store, view, MAX_MARKING_REACH_M, roll);
        setForceMarkingsTsFallback(true);
        const tSample = sampleMarkingSurface(ctx, store, view, MAX_MARKING_REACH_M, roll);
        setForceMarkingsTsFallback(false);
        expect(wSample.hit).toBe(tSample.hit);
        expect(wSample.sheltered).toBe(tSample.sheltered);
        expect(wSample.material).toBe(tSample.material);
        expect(wSample.pos.ts0).toBe(tSample.pos.ts0);
        expect(Math.abs(wSample.pos.s - tSample.pos.s)).toBeLessThanOrEqual(1e-12);
        for (let k = 0; k < 3; k++) {
          expect(Math.abs((wSample.normal[k] ?? 0) - (tSample.normal[k] ?? 0))).toBeLessThanOrEqual(
            1e-12,
          );
          expect(
            Math.abs((wSample.tangent[k] ?? 0) - (tSample.tangent[k] ?? 0)),
          ).toBeLessThanOrEqual(1e-12);
        }
      }
    }
  });

  it('meets Rule-9 <= 10x CPU budgets via measureBudget without relative ratio assertions', async () => {
    const n = 512;
    const input: SurfaceFrameBatchInput = {
      count: n,
      gx: new Float64Array(n),
      gy: new Float64Array(n),
      gz: new Float64Array(n),
      yaw: new Float64Array(n),
      pitch: new Float64Array(n),
      roll: new Float64Array(n),
    };
    const ts0 = new Float64Array(n);
    const s = new Float64Array(n);
    const C = ringSpecFromName('great-mark-bench', presets.great).spec.circumferenceM;
    const lastTile = C / TILE_BASE_M - 1;
    for (let i = 0; i < n; i++) {
      input.gx[i] = Math.sin(i * 0.3);
      input.gy[i] = Math.cos(i * 0.5);
      input.gz[i] = -0.8;
      input.yaw[i] = i * 0.05;
      input.pitch[i] = -0.4;
      input.roll[i] = i * 0.02 + 0.1;
      ts0[i] = i % 2 === 0 ? lastTile : 0;
      s[i] = i % 2 === 0 ? 70.25 : -4.5;
    }
    const out = allocFrameOut(n);
    const ts0Work = new Float64Array(n);
    const sWork = new Float64Array(n);

    setForceMarkingsTsFallback(false);
    const mFrameWasm = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) {
          solveSurfaceFrameBatch(input, out);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceMarkingsTsFallback(true);
    const mFrameTs = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) {
          solveSurfaceFrameBatch(input, out);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    setForceMarkingsTsFallback(false);
    const mNormWasm = await measureBudget(
      () => {
        for (let r = 0; r < 40; r++) {
          ts0Work.set(ts0);
          sWork.set(s);
          normalisePosBatch(ts0Work, sWork, n, C);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceMarkingsTsFallback(true);
    const mNormTs = await measureBudget(
      () => {
        for (let r = 0; r < 40; r++) {
          ts0Work.set(ts0);
          sWork.set(s);
          normalisePosBatch(ts0Work, sWork, n, C);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceMarkingsTsFallback(false);

    // Real budgets: 20x512 surface frames < 2 ms, 40x512 normalisePos < 1.5 ms; Rule-9 10x CI headroom.
    expect(mFrameWasm.normalisedMs).toBeLessThan(20);
    expect(mNormWasm.normalisedMs).toBeLessThan(15);

    const frameSpeedup = mFrameTs.normalisedMs / Math.max(mFrameWasm.normalisedMs, 1e-6);
    const normSpeedup = mNormTs.normalisedMs / Math.max(mNormWasm.normalisedMs, 1e-6);
    console.info(
      `[sim-markings-wasm] frame20x512: WASM=${mFrameWasm.normalisedMs.toFixed(3)} ms vs TS=${mFrameTs.normalisedMs.toFixed(3)} ms (${frameSpeedup.toFixed(2)}x); norm40x512: WASM=${mNormWasm.normalisedMs.toFixed(3)} ms vs TS=${mNormTs.normalisedMs.toFixed(3)} ms (${normSpeedup.toFixed(2)}x, runner=${mFrameWasm.runnerFactor.toFixed(2)})`,
    );
  });
});
