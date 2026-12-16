// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/player (#1797).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CapsuleState,
  createCapsuleState,
  createFlatGround,
  createHeightFieldGround,
  getFootPos,
  isWalkableNormal,
  JUMP_HEIGHT_AT_1G_M,
  REBASE_DISTANCE_M,
  RUN_SPEED_MPS,
  stepCapsule,
  WALK_SPEED_MPS,
} from './capsule.ts';
import { CAPSULE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CAPSULE_WASM_IDLE_MS,
  disposeCapsuleWasmInstance,
  getCapsuleWasmRuntime,
  isCapsuleWasmActive,
  resetCapsuleWasmCacheForTests,
  setForceCapsuleTsFallback,
} from './wasm.ts';

const playerDir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(playerDir, 'wasm');
const wasmPath = join(wasmDir, 'capsule-kernel.wasm');

const SMALL_C = 16 * CIRC_QUANTUM_M;
const GREAT_C = 3_662_109 * CIRC_QUANTUM_M;
const DT = 1 / 60;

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

function cloneState(s: CapsuleState): CapsuleState {
  return {
    origin: { ...s.origin },
    localS: s.localS,
    localU: s.localU,
    localH: s.localH,
    velS: s.velS,
    velU: s.velU,
    velH: s.velH,
    grounded: s.grounded,
    onSteepSlope: s.onSteepSlope,
    groundNormal: [s.groundNormal[0], s.groundNormal[1], s.groundNormal[2]],
    rebaseCount: s.rebaseCount,
  };
}

function expectStateClose(actual: CapsuleState, expected: CapsuleState, tol = 1e-12): void {
  expect(actual.origin.ts0).toBe(expected.origin.ts0);
  expect(Math.abs(actual.origin.s - expected.origin.s)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.origin.u - expected.origin.u)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.origin.h - expected.origin.h)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.localS - expected.localS)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.localU - expected.localU)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.localH - expected.localH)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.velS - expected.velS)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.velU - expected.velU)).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.velH - expected.velH)).toBeLessThanOrEqual(tol);
  expect(actual.grounded).toBe(expected.grounded);
  expect(actual.onSteepSlope).toBe(expected.onSteepSlope);
  expect(actual.rebaseCount).toBe(expected.rebaseCount);
  expect(Math.abs(actual.groundNormal[0] - expected.groundNormal[0])).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.groundNormal[1] - expected.groundNormal[1])).toBeLessThanOrEqual(tol);
  expect(Math.abs(actual.groundNormal[2] - expected.groundNormal[2])).toBeLessThanOrEqual(tol);
}

function runFlatBatchWasm(
  state: CapsuleState,
  ticks: number,
  heightM: number,
  circumferenceM: number,
  gravityG: number,
  moveS: number,
  moveU: number,
  jumpPeriod: number,
  dtS: number,
): boolean {
  const rt = getCapsuleWasmRuntime();
  if (!rt) return false;
  const f = rt.stF64;
  const i32 = rt.stI32;
  f[0] = state.origin.ts0;
  f[1] = state.origin.s;
  f[2] = state.origin.u;
  f[3] = state.origin.h;
  f[4] = state.localS;
  f[5] = state.localU;
  f[6] = state.localH;
  f[7] = state.velS;
  f[8] = state.velU;
  f[9] = state.velH;
  f[10] = state.groundNormal[0];
  f[11] = state.groundNormal[1];
  f[12] = state.groundNormal[2];
  i32[0] = state.grounded ? 1 : 0;
  i32[1] = state.onSteepSlope ? 1 : 0;
  i32[2] = state.rebaseCount | 0;
  const ok =
    rt.exports.stepCapsuleFlatBatch(
      ticks,
      heightM,
      circumferenceM,
      gravityG,
      moveS,
      moveU,
      jumpPeriod,
      dtS,
    ) !== 0;
  if (!ok) return false;
  state.origin.ts0 = f[0] ?? state.origin.ts0;
  state.origin.s = f[1] ?? state.origin.s;
  state.origin.u = f[2] ?? state.origin.u;
  state.origin.h = f[3] ?? state.origin.h;
  state.localS = f[4] ?? state.localS;
  state.localU = f[5] ?? state.localU;
  state.localH = f[6] ?? state.localH;
  state.velS = f[7] ?? 0;
  state.velU = f[8] ?? 0;
  state.velH = f[9] ?? 0;
  state.groundNormal[0] = f[10] ?? 0;
  state.groundNormal[1] = f[11] ?? 0;
  state.groundNormal[2] = f[12] ?? 1;
  state.grounded = i32[0] !== 0;
  state.onSteepSlope = i32[1] !== 0;
  state.rebaseCount = i32[2] ?? state.rebaseCount;
  return true;
}

describe('sim/player WAT/WASM capsule & heightfield kernel (#1797)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setForceCapsuleTsFallback(false);
    resetCapsuleWasmCacheForTests();
  });

  it('keeps capsule-kernel.wasm strictly <= 4,096 B, zero imports, fixed-width SIMD (0 relaxed), matching bytes.ts & build.ts --check', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = Uint8Array.from(atob(CAPSULE_KERNEL_WASM_B64), (ch) => ch.charCodeAt(0));
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const wat = readFileSync(join(wasmDir, 'capsule-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wat).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16|i64x2)\./);
    expect(wat).not.toMatch(/relaxed_/);
    const wrapper = readFileSync(join(playerDir, 'wasm.ts'), 'utf8');
    expect(wrapper).not.toContain('Date.now');
    expect(
      WebAssembly.Module.exports(mod)
        .map((e) => e.name)
        .sort(),
    ).toEqual([
      'beginCapsuleStep',
      'isWalkableNormal',
      'mem',
      'resolveSlideHit',
      'stepCapsuleFlatBatch',
    ]);

    expect(isCapsuleWasmActive()).toBe(true);
    const rt = getCapsuleWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setForceCapsuleTsFallback(true);
    expect(isCapsuleWasmActive()).toBe(false);
    expect(getCapsuleWasmRuntime()).toBeNull();
  });

  it('matches pure-TS stepCapsule across flat walk/run, seam crossings, rebases, and gravity jumps', () => {
    for (const C of [SMALL_C, GREAT_C]) {
      const flat = createFlatGround(C, 2.5);
      const lastTs0 = C / TILE_BASE_M - 2;
      for (const dir of [1, -1] as const) {
        const start: RingPos =
          dir > 0
            ? { ts0: lastTs0, s: TILE_BASE_M - 3, u: -4, h: 2.5 }
            : { ts0: 1, s: 3, u: 7, h: 2.5 };

        setForceCapsuleTsFallback(false);
        const wState = createCapsuleState(start, C, true);
        setForceCapsuleTsFallback(true);
        const tState = createCapsuleState(start, C, true);

        // 15,000 ticks at 5 m/s guarantees >1,250 m traversal, seam wraps, and REBASE_DISTANCE_M rebases.
        setForceCapsuleTsFallback(false);
        const ok = runFlatBatchWasm(wState, 15_000, 2.5, C, 1, dir * RUN_SPEED_MPS, 0.25, 45, DT);
        expect(ok).toBe(true);

        setForceCapsuleTsFallback(true);
        for (let t = 0; t < 15_000; t++) {
          stepCapsule(tState, flat, C, 1, dir * RUN_SPEED_MPS, 0.25, t % 45 === 0, DT);
        }

        expect(wState.rebaseCount).toBeGreaterThanOrEqual(1);
        expectStateClose(wState, tState, 1e-10);
        expect(Math.abs(deltaPosS(getFootPos(wState, C), getFootPos(tState, C), C))).toBeLessThan(
          1e-10,
        );
      }

      // Single-step flat parity across jump apex, airborne fall onto elevated plane, and idle stand.
      for (const g of [0.5, 1.0, 2.0]) {
        const s0: RingPos = { ts0: 5, s: 12, u: 0, h: -1 };
        const w1 = createCapsuleState(s0, C, true);
        const t1 = createCapsuleState(s0, C, true);
        const gFlat = createFlatGround(C, -1);
        let wApex = -Infinity;
        let tApex = -Infinity;
        for (let t = 0; t < 320; t++) {
          const jmp = t === 2 || t === 140;
          const mS = t < 80 ? 0 : t < 180 ? WALK_SPEED_MPS : 0;
          setForceCapsuleTsFallback(false);
          stepCapsule(w1, gFlat, C, g, mS, 0, jmp, DT);
          setForceCapsuleTsFallback(true);
          stepCapsule(t1, gFlat, C, g, mS, 0, jmp, DT);
          expectStateClose(w1, t1, 1e-12);
          wApex = Math.max(wApex, getFootPos(w1, C).h + 1);
          tApex = Math.max(tApex, getFootPos(t1, C).h + 1);
        }
        expect(wApex).toBeCloseTo(JUMP_HEIGHT_AT_1G_M / g, 2);
        expect(Math.abs(wApex - tApex)).toBeLessThan(1e-12);
      }
    }
  });

  it('matches pure-TS stepCapsule on slopes, cliffs, steep walls, convex lips, and corrupted Ground returns', () => {
    const signedS = (ts0: number, s: number): number =>
      deltaPosS({ ts0: 0, s: 0, u: 0, h: 0 }, { ts0, s, u: 0, h: 0 }, SMALL_C);
    const ramp30 = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s);
      return x > 2 ? (x - 2) * Math.tan((30 * Math.PI) / 180) : 0;
    }, SMALL_C);
    const ramp60 = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s);
      return x > 3 ? (x - 3) * Math.tan((60 * Math.PI) / 180) : 0;
    }, SMALL_C);
    const lip = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s);
      return x <= 2 ? 4 : 4 - (x - 2) * 0.8;
    }, SMALL_C);

    const scenarios = [
      {
        ground: ramp30,
        start: { ts0: 0, s: 0.5, u: 0, h: 0 },
        grounded: true,
        mS: WALK_SPEED_MPS,
        mU: 0,
        ticks: 180,
      },
      {
        ground: ramp60,
        start: { ts0: 0, s: 1, u: 0, h: 0 },
        grounded: true,
        mS: RUN_SPEED_MPS * Math.SQRT1_2,
        mU: RUN_SPEED_MPS * Math.SQRT1_2,
        ticks: 90,
      },
      {
        ground: lip,
        start: { ts0: 0, s: 0.5, u: 0, h: 4 },
        grounded: true,
        mS: WALK_SPEED_MPS,
        mU: 0,
        ticks: 180,
      },
      {
        ground: ramp60,
        start: { ts0: 0, s: 10, u: 0, h: ramp60.heightAt(0, 10, 0) + 1 },
        grounded: false,
        mS: 0,
        mU: 0,
        ticks: 90,
      },
    ];

    for (const sc of scenarios) {
      const w = createCapsuleState(sc.start, SMALL_C, sc.grounded);
      const t = cloneState(w);
      for (let i = 0; i < sc.ticks; i++) {
        setForceCapsuleTsFallback(false);
        stepCapsule(w, sc.ground, SMALL_C, 1, sc.mS, sc.mU, i === 30, DT);
        setForceCapsuleTsFallback(true);
        stepCapsule(t, sc.ground, SMALL_C, 1, sc.mS, sc.mU, i === 30, DT);
        expectStateClose(w, t, 1e-11);
      }
    }

    // Ceiling / overhang normal (nh < -0.01) + malformed hit normal fallback.
    const overhangGround = {
      heightAt: () => 0,
      sweepCapsule: (_from: RingPos, to: RingPos) =>
        to.h > 2
          ? { pos: { ts0: to.ts0, s: to.s, u: to.u, h: 2 }, hitNormal: [0.1, 0, -1] as const }
          : { pos: to },
    };
    const wCeil = createCapsuleState({ ts0: 0, s: 5, u: 0, h: 1.5 }, SMALL_C, true);
    const tCeil = cloneState(wCeil);
    for (let i = 0; i < 40; i++) {
      setForceCapsuleTsFallback(false);
      stepCapsule(wCeil, overhangGround, SMALL_C, 1, WALK_SPEED_MPS, 0, i === 0, DT);
      setForceCapsuleTsFallback(true);
      stepCapsule(tCeil, overhangGround, SMALL_C, 1, WALK_SPEED_MPS, 0, i === 0, DT);
      expectStateClose(wCeil, tCeil, 1e-12);
    }

    // Rebase boundary check (> REBASE_DISTANCE_M) on stepCapsule flat & general.
    const flat = createFlatGround(GREAT_C, 0);
    const wReb = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, GREAT_C, true);
    const tReb = cloneState(wReb);
    wReb.localS = REBASE_DISTANCE_M - 0.05;
    tReb.localS = REBASE_DISTANCE_M - 0.05;
    setForceCapsuleTsFallback(false);
    stepCapsule(wReb, flat, GREAT_C, 1, RUN_SPEED_MPS, 0, false, DT);
    setForceCapsuleTsFallback(true);
    stepCapsule(tReb, flat, GREAT_C, 1, RUN_SPEED_MPS, 0, false, DT);
    expect(wReb.rebaseCount).toBe(1);
    expectStateClose(wReb, tReb, 1e-12);
  });

  it('matches pure-TS isWalkableNormal across overflow/non-finite inputs and guards invalid stepCapsuleFlatBatch inputs', () => {
    const samples: readonly (readonly [number, number, number])[] = [
      [0, 0, 1],
      [1e308, 0, 1e308],
      [0, 0, 0],
      [Number.NaN, 0, 1],
      [Number.POSITIVE_INFINITY, 0, Number.POSITIVE_INFINITY],
      [0.7, 0.1, 0.72],
      [0.8, 0.1, 0.5],
      [0, 0, -1],
      [-0.5, 0.5, 0.9],
      [1, 1, 1],
    ];
    const rt = getCapsuleWasmRuntime();
    expect(rt).not.toBeNull();
    if (rt) {
      for (const [nx, ny, nz] of samples) {
        const wNorm = rt.exports.isWalkableNormal(nx, ny, nz) !== 0;
        expect(wNorm).toBe(isWalkableNormal([nx, ny, nz]));
      }
    }

    // Invalid argument guards on stepCapsuleFlatBatch WAT export.
    const guardState = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    expect(runFlatBatchWasm(guardState, 0, 0, SMALL_C, 1, 0, 0, 0, DT)).toBe(false);
    expect(runFlatBatchWasm(guardState, 10, 0, -1, 1, 0, 0, 0, DT)).toBe(false);
    expect(runFlatBatchWasm(guardState, 10, 0, SMALL_C, 1, 0, 0, 0, 0)).toBe(false);
    guardState.localS = Number.NaN;
    expect(runFlatBatchWasm(guardState, 10, 0, SMALL_C, 1, 0, 0, 0, DT)).toBe(false);

    // Non-finite velocity/gravity/move inputs are sanitized by stepCapsuleFlatBatch without poisoning state.
    const st = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    st.velS = Number.NaN;
    st.velH = Number.POSITIVE_INFINITY;
    expect(
      runFlatBatchWasm(st, 2, 0, SMALL_C, Number.NaN, Number.POSITIVE_INFINITY, 0, 0, DT),
    ).toBe(true);
    expect(Number.isFinite(st.localS)).toBe(true);
    expect(Number.isFinite(st.velS)).toBe(true);
    expect(Number.isFinite(st.velH)).toBe(true);
  });

  it('meets Rule-9 10x constant CPU budget for flat batch stepping', async () => {
    setForceCapsuleTsFallback(false);
    const st = createCapsuleState({ ts0: 100, s: 10, u: 0, h: 0 }, GREAT_C, true);
    const flatBatchRes = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          runFlatBatchWasm(st, 1000, 0, GREAT_C, 1, RUN_SPEED_MPS, 0, 0, DT);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    // Real budget <= 0.30 ms for 10 x 1,000 flat ticks; Rule-9 CI ceiling 10x = 3.0 ms.
    expect(flatBatchRes.normalisedMs).toBeLessThan(3.0);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    resetCapsuleWasmCacheForTests();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const r1 = getCapsuleWasmRuntime();
    expect(r1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CAPSULE_WASM_IDLE_MS - 50);
    expect(getCapsuleWasmRuntime()).toBe(r1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(CAPSULE_WASM_IDLE_MS + 10);
    const r2 = getCapsuleWasmRuntime();
    expect(r2).not.toBeNull();
    expect(r2).not.toBe(r1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeCapsuleWasmInstance();
    const r3 = getCapsuleWasmRuntime();
    expect(r3).not.toBeNull();
    expect(r3).not.toBe(r2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
