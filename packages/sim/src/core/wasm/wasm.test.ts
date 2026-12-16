// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/core.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS, LOOK_PITCH_LIMIT_RAD, type PathKeyframe, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyLook,
  applyLookTs,
  clampPitch,
  clampPitchTs,
  integrateLookBatch,
  wrapAngle,
  wrapAngleBatch,
  wrapAngleTs,
} from '../look.ts';
import { evalPathTrajectoryBatch, startPath, stepPath, stepPathTs } from '../path.ts';
import { wrapPos, wrapPosBatch, wrapPosTs } from '../pos.ts';
import { createWorld, setRing } from '../world.ts';
import { CORE_MATH_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CORE_MATH_WASM_IDLE_MS,
  decodeCoreKernelBase64,
  disposeCoreMathWasmInstance,
  getCoreMathWasmRuntime,
  isCoreWasmActive,
  resetCoreMathWasmCacheForTests,
  setForceCoreTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'core-math-kernel.wasm');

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

describe('sim/core WAT/WASM pos/path/look kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setForceCoreTsFallback(false);
    resetCoreMathWasmCacheForTests();
  });

  it('ships a <= 4,096 B zero-import module matching core-math-kernel.wasm, bytes.ts, fixed-width SIMD (0 relaxed), and build.ts --check', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const wat = readFileSync(join(wasmDir, 'core-math-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wat).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16|i64x2)\./);
    expect(wat).not.toMatch(/relaxed_/);
    const rtSrc = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect(rtSrc).not.toContain('Date.now');

    expect(isCoreWasmActive()).toBe(true);
    const rt = getCoreMathWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const { spec: smallSpec } = ringSpecFromName('core-fallback-small', presets.small);
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeCoreKernelBase64(CORE_MATH_KERNEL_WASM_B64);
      expect(Buffer.compare(bytes, decoded)).toBe(0);
      expect(getCoreMathWasmRuntime()).not.toBeNull();

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRuntime = await import('./runtime.ts');
      const coldPos = await import('../pos.ts');
      const coldLook = await import('../look.ts');
      expect(coldRuntime.isCoreWasmActive()).toBe(false);
      expect(coldRuntime.getCoreMathWasmRuntime()).toBeNull();

      const p = coldPos.wrapPos({ ts0: -1, s: -1, u: 0, h: 0 }, smallSpec.circumferenceM);
      expect(p.ts0).toBe(smallSpec.circumferenceM / TILE_BASE_M - 2);
      expect(p.s).toBe(63);
      expect(coldLook.wrapAngle(-Math.PI)).toBe(Math.PI);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }

    setForceCoreTsFallback(true);
    expect(isCoreWasmActive()).toBe(false);
    setForceCoreTsFallback(false);
    expect(isCoreWasmActive()).toBe(true);
  });

  it('matches wrapPosTs & deltaPosS bit-for-bit across all ring/cylinder presets, 1e12m great rings, -0, NaN, and batches', () => {
    const rt = getCoreMathWasmRuntime();
    expect(rt).not.toBeNull();

    const allPresets = [...Object.entries(presets), ...Object.entries(cylinderPresets)];
    for (const [classId, overrides] of allPresets) {
      const { spec } = ringSpecFromName(`core-pos-${classId}`, overrides);
      const C = spec.circumferenceM;
      const tiles = C / TILE_BASE_M;
      const cases: Array<[number, number]> = [
        [0, 0],
        [-0, -0],
        [0, -1e-15],
        [tiles - 1, 64 + 1e-12],
        [tiles, 63.999],
        [-1.5, -128.25],
        [tiles * 3 + 0.25, 256.75],
        [1e308, 1e308],
        [-1e308, 12.5],
        [1e308, -1e-14],
        [Number.NaN, 10],
        [10, Number.POSITIVE_INFINITY],
      ];

      for (const [ts0, s] of cases) {
        const w = wrapPos({ ts0, s, u: 1, h: 2 }, C);
        const t = wrapPosTs({ ts0, s, u: 1, h: 2 }, C);
        expect(Object.is(w.ts0, t.ts0), `${classId} ts0(${ts0}, ${s})`).toBe(true);
        expect(Object.is(w.s, t.s), `${classId} s(${ts0}, ${s})`).toBe(true);

        if (rt && Number.isFinite(ts0) && Number.isFinite(s)) {
          const wDelta = rt.exports.deltaPosS(ts0, s, tiles - 1, 32, C);
          const tDelta = deltaPosS(
            { ts0, s, u: 0, h: 0 },
            { ts0: tiles - 1, s: 32, u: 0, h: 0 },
            C,
          );
          expect(Object.is(wDelta, tDelta), `${classId} deltaPosS(${ts0}, ${s})`).toBe(true);
        }
      }
    }

    // Great-ring 1e12m & subnormal circumferenceM edge cases.
    const greatC = 1_000_000_000_000; // exact multiple of 64 (1e12 m)
    const gPos = wrapPos({ ts0: -1.5, s: -0.25, u: 0, h: 0 }, greatC);
    const gRef = wrapPosTs({ ts0: -1.5, s: -0.25, u: 0, h: 0 }, greatC);
    expect(Object.is(gPos.ts0, gRef.ts0)).toBe(true);
    expect(Object.is(gPos.s, gRef.s)).toBe(true);
    expect(wrapPos({ ts0: 5, s: 10, u: 0, h: 0 }, Number.MIN_VALUE)).toEqual({
      ts0: 5,
      s: 10,
      u: 0,
      h: 0,
    });

    // Multi-chunk batch parity (> 512).
    const count = 640;
    const inTs0 = new Float64Array(count);
    const inS = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      inTs0[i] = i % 5 === 0 ? (i - 300) * 1.25 : i * 1000;
      inS[i] = i % 7 === 0 ? -1e-15 : (i - 200) * 17.3;
    }
    const outTs0Wasm = new Float64Array(count);
    const outSWasm = new Float64Array(count);
    const outTs0Ts = new Float64Array(count);
    const outSTs = new Float64Array(count);
    expect(wrapPosBatch(inTs0, inS, count, greatC, outTs0Wasm, outSWasm)).toBe(count);
    setForceCoreTsFallback(true);
    expect(wrapPosBatch(inTs0, inS, count, greatC, outTs0Ts, outSTs)).toBe(count);
    setForceCoreTsFallback(false);
    for (let i = 0; i < count; i++) {
      expect(Object.is(outTs0Wasm[i], outTs0Ts[i])).toBe(true);
      expect(Object.is(outSWasm[i], outSTs[i])).toBe(true);
    }
  });

  it('matches wrapAngleTs, clampPitchTs, applyLookTs, and look batches bit-for-bit', () => {
    const angles = [
      0,
      -0,
      Math.PI,
      -Math.PI,
      Math.PI * 2,
      -Math.PI * 2,
      1e-15,
      -1e-15,
      123.456789,
      -987654.321,
      1e308,
      -1e308,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const a of angles) {
      expect(Object.is(wrapAngle(a), wrapAngleTs(a))).toBe(true);
      expect(Object.is(clampPitch(a), clampPitchTs(a))).toBe(true);
      const outW = { yaw: 0.5, pitch: -0.25 };
      const outT = { yaw: 0.5, pitch: -0.25 };
      applyLook(0.5, -0.25, a, -a * 0.5, outW);
      applyLookTs(0.5, -0.25, a, -a * 0.5, outT);
      expect(Object.is(outW.yaw, outT.yaw)).toBe(true);
      expect(Object.is(outW.pitch, outT.pitch)).toBe(true);
    }

    const n = 600;
    const inA = new Float64Array(n);
    const dxPx = new Float64Array(n);
    const dyPx = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      inA[i] = i % 29 === 0 ? Number.NaN : (i - 300) * 0.37;
      dxPx[i] = i % 13 === 0 ? Number.POSITIVE_INFINITY : ((i % 21) - 10) * 14.5;
      dyPx[i] = i % 17 === 0 ? -0 : ((i % 15) - 7) * 9.25;
    }
    const outW = new Float64Array(n);
    const outT = new Float64Array(n);
    wrapAngleBatch(inA, n, outW);
    setForceCoreTsFallback(true);
    wrapAngleBatch(inA, n, outT);
    setForceCoreTsFallback(false);
    for (let i = 0; i < n; i++) {
      expect(Object.is(outW[i], outT[i])).toBe(true);
    }

    const yawW = new Float64Array(n);
    const pitchW = new Float64Array(n);
    const yawT = new Float64Array(n);
    const pitchT = new Float64Array(n);
    integrateLookBatch(0.1, 0.2, dxPx, dyPx, n, yawW, pitchW);
    setForceCoreTsFallback(true);
    integrateLookBatch(0.1, 0.2, dxPx, dyPx, n, yawT, pitchT);
    setForceCoreTsFallback(false);
    for (let i = 0; i < n; i++) {
      expect(Object.is(yawW[i], yawT[i])).toBe(true);
      expect(Object.is(pitchW[i], pitchT[i])).toBe(true);
    }
  });

  it('matches stepPathTs and evalPathTrajectoryBatch across wrap seams, short-way angles, and extreme keyframes', () => {
    const { spec } = ringSpecFromName('core-path-great', presets.great);
    const C = spec.circumferenceM;
    const lastTs0 = C / TILE_BASE_M - 1;
    const keyframes: PathKeyframe[] = [
      { atS: 0, pos: { ts0: lastTs0, s: 48, u: -100, h: 20 }, look: [3.0, -0.4] },
      { atS: 2, pos: { ts0: 1, s: 16, u: 250, h: 140 }, look: [-3.0, 10] },
      { atS: 5, pos: { ts0: 4, s: 32, u: 0, h: 50 }, look: [1.2, -10] },
    ];

    const wWasm = createWorld(['fly']);
    const wTs = createWorld(['fly']);
    setRing(wWasm, spec, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    setRing(wTs, spec, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    startPath(wWasm, keyframes);
    startPath(wTs, keyframes);

    for (let tick = 0; tick < 320; tick++) {
      stepPath(wWasm, 1 / 60);
      stepPathTs(wTs, 1 / 60);
      expect(Object.is(wWasm.view.pos.ts0, wTs.view.pos.ts0)).toBe(true);
      expect(Object.is(wWasm.view.pos.s, wTs.view.pos.s)).toBe(true);
      expect(Object.is(wWasm.view.pos.u, wTs.view.pos.u)).toBe(true);
      expect(Object.is(wWasm.view.pos.h, wTs.view.pos.h)).toBe(true);
      expect(Object.is(wWasm.view.yaw, wTs.view.yaw)).toBe(true);
      expect(Object.is(wWasm.view.pitch, wTs.view.pitch)).toBe(true);
      expect(wWasm.path?.done).toBe(wTs.path?.done);
    }

    // Batch trajectory parity across > 512 steps (640 steps).
    const steps = 640;
    const makeOut = () => ({
      ts0: new Float64Array(steps),
      s: new Float64Array(steps),
      u: new Float64Array(steps),
      h: new Float64Array(steps),
      yaw: new Float64Array(steps),
      pitch: new Float64Array(steps),
    });
    const bWasm = makeOut();
    const bTs = makeOut();
    expect(evalPathTrajectoryBatch(keyframes, 0, 1 / 60, steps, C, bWasm)).toBe(steps);
    setForceCoreTsFallback(true);
    expect(evalPathTrajectoryBatch(keyframes, 0, 1 / 60, steps, C, bTs)).toBe(steps);
    setForceCoreTsFallback(false);
    for (let i = 0; i < steps; i++) {
      expect(Object.is(bWasm.ts0[i], bTs.ts0[i])).toBe(true);
      expect(Object.is(bWasm.s[i], bTs.s[i])).toBe(true);
      expect(Object.is(bWasm.u[i], bTs.u[i])).toBe(true);
      expect(Object.is(bWasm.h[i], bTs.h[i])).toBe(true);
      expect(Object.is(bWasm.yaw[i], bTs.yaw[i])).toBe(true);
      expect(Object.is(bWasm.pitch[i], bTs.pitch[i])).toBe(true);
      expect(Math.abs(bWasm.pitch[i] ?? 0)).toBeLessThanOrEqual(LOOK_PITCH_LIMIT_RAD);
    }
  });

  it('meets batch sim/core pos, look, and path budgets cleanly via measureBudget', async () => {
    const { spec } = ringSpecFromName('core-bench', presets.great);
    const C = spec.circumferenceM;
    const n = 512;
    const ts0s = new Float64Array(n);
    const ss = new Float64Array(n);
    const angles = new Float64Array(n);
    const dxPx = new Float64Array(n);
    const dyPx = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ts0s[i] = (i - 256) * 3.5;
      ss[i] = (i - 200) * 19.25;
      angles[i] = (i - 256) * 0.43;
      dxPx[i] = ((i % 21) - 10) * 7.5;
      dyPx[i] = ((i % 15) - 7) * 5.25;
    }
    const keyframes: PathKeyframe[] = [
      { atS: 0, pos: { ts0: C / TILE_BASE_M - 2, s: 10, u: -10, h: 10 }, look: [3, 0] },
      { atS: 3, pos: { ts0: 2, s: 50, u: 50, h: 100 }, look: [-3, 0.5] },
      { atS: 8, pos: { ts0: 5, s: 20, u: 10, h: 40 }, look: [0.5, -0.2] },
    ];
    const outTs0 = new Float64Array(n);
    const outS = new Float64Array(n);
    const outA = new Float64Array(n);
    const outYaw = new Float64Array(n);
    const outPitch = new Float64Array(n);
    const trajOut = {
      ts0: new Float64Array(n),
      s: new Float64Array(n),
      u: new Float64Array(n),
      h: new Float64Array(n),
      yaw: new Float64Array(n),
      pitch: new Float64Array(n),
    };
    const repeats = 200;

    // Warm up caches before timing.
    wrapPosBatch(ts0s, ss, n, C, outTs0, outS);
    wrapAngleBatch(angles, n, outA);
    integrateLookBatch(0, 0, dxPx, dyPx, n, outYaw, outPitch);
    evalPathTrajectoryBatch(keyframes, 0, 1 / 60, n, C, trajOut);

    // Real budgets (per 200 x 512 items): wrapPos <= 40 ms (0.20 ms/batch), wrapAngle <= 20 ms,
    // integrateLook <= 20 ms, trajectory <= 40 ms; Rule-9 10x CI ceilings below.
    const mWasmPos = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) wrapPosBatch(ts0s, ss, n, C, outTs0, outS);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmAngle = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) wrapAngleBatch(angles, n, outA);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmLook = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) integrateLookBatch(0, 0, dxPx, dyPx, n, outYaw, outPitch);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mWasmTraj = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          evalPathTrajectoryBatch(keyframes, 0, 1 / 60, n, C, trajOut);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceCoreTsFallback(true);
    const mTsPos = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) wrapPosBatch(ts0s, ss, n, C, outTs0, outS);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsAngle = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) wrapAngleBatch(angles, n, outA);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsLook = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) integrateLookBatch(0, 0, dxPx, dyPx, n, outYaw, outPitch);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const mTsTraj = await measureBudget(
      () => {
        for (let r = 0; r < repeats; r++) {
          evalPathTrajectoryBatch(keyframes, 0, 1 / 60, n, C, trajOut);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    setForceCoreTsFallback(false);

    const fmt = (
      label: string,
      w: { ms: number; normalisedMs: number },
      t: { ms: number; normalisedMs: number },
    ) => {
      const wMs = w.normalisedMs / repeats;
      const tMs = t.normalisedMs / repeats;
      return `${label}: wasm=${wMs.toFixed(4)} ms (raw=${(w.ms / repeats).toFixed(4)} ms) vs ts=${tMs.toFixed(4)} ms (${(tMs / Math.max(1e-6, wMs)).toFixed(2)}x)`;
    };
    console.info(
      [
        fmt('wrapPosBatch(512)', mWasmPos, mTsPos),
        fmt('wrapAngleBatch(512)', mWasmAngle, mTsAngle),
        fmt('integrateLookBatch(512)', mWasmLook, mTsLook),
        fmt('evalPathTrajectoryBatch(512)', mWasmTraj, mTsTraj),
      ].join(' | '),
    );

    expect(mWasmPos.normalisedMs).toBeLessThan(400);
    expect(mWasmAngle.normalisedMs).toBeLessThan(200);
    expect(mWasmLook.normalisedMs).toBeLessThan(200);
    expect(mWasmTraj.normalisedMs).toBeLessThan(400);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    resetCoreMathWasmCacheForTests();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const r1 = getCoreMathWasmRuntime();
    expect(r1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CORE_MATH_WASM_IDLE_MS - 50);
    expect(getCoreMathWasmRuntime()).toBe(r1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CORE_MATH_WASM_IDLE_MS + 10);
    const r2 = getCoreMathWasmRuntime();
    expect(r2).not.toBeNull();
    expect(r2).not.toBe(r1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeCoreMathWasmInstance();
    const r3 = getCoreMathWasmRuntime();
    expect(r3).not.toBeNull();
    expect(r3).not.toBe(r2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
