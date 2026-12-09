// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/player (#1797).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CAPSULE_RADIUS_M,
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
  evalHemisphereBatch,
  evalRimClearanceSample,
  evalWalkableNormalsBatch,
  getCapsuleWasmRuntime,
  isCapsuleWasmActive,
  setForceCapsuleTsFallback,
  stepFlatCapsuleBatch,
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

describe('sim/player WAT/WASM capsule & heightfield kernel (#1797)', () => {
  afterEach(() => {
    setForceCapsuleTsFallback(false);
  });

  it('keeps capsule-kernel.wasm strictly <= 4,096 B, zero imports, matching bytes.ts & build.ts --check', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = Uint8Array.from(atob(CAPSULE_KERNEL_WASM_B64), (ch) => ch.charCodeAt(0));
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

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
        const ok = stepFlatCapsuleBatch(
          wState,
          15_000,
          2.5,
          C,
          1,
          dir * RUN_SPEED_MPS,
          0.25,
          45,
          DT,
        );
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

  it('matches pure-TS evalRimClearanceSample, evalHemisphereBatch (>512), and evalWalkableNormalsBatch (>512)', () => {
    const inner = new Float64Array([0.1, 0.25, -0.05, 0.0, 0.42, 0.15, -0.1, 0.02]);
    const outer = new Float64Array([0.12, 0.55, -0.02, 0.0, 0.48, 0.22, -0.08, 0.11]);
    for (const hasOuter of [false, true]) {
      for (const gradSq of [0, 0.3]) {
        setForceCapsuleTsFallback(false);
        const w = evalRimClearanceSample(
          inner,
          hasOuter ? outer : null,
          0,
          CAPSULE_RADIUS_M,
          CAPSULE_RADIUS_M,
          gradSq,
          0.1,
          0,
          0,
          1,
        );
        setForceCapsuleTsFallback(true);
        const t = evalRimClearanceSample(
          inner,
          hasOuter ? outer : null,
          0,
          CAPSULE_RADIUS_M,
          CAPSULE_RADIUS_M,
          gradSq,
          0.1,
          0,
          0,
          1,
        );
        expect(Math.abs(w.clearance - t.clearance)).toBeLessThan(1e-12);
        expect(Math.abs(w.ns - t.ns)).toBeLessThan(1e-12);
        expect(Math.abs(w.nu - t.nu)).toBeLessThan(1e-12);
        expect(Math.abs(w.nh - t.nh)).toBeLessThan(1e-12);
        expect(w.hasUphillRim).toBe(t.hasUphillRim);
        expect(w.bestUphillOx).toBeCloseTo(t.bestUphillOx, 12);
        expect(w.bestUphillOy).toBeCloseTo(t.bestUphillOy, 12);
        expect(w.outerTriggered).toBe(t.outerTriggered);
        expect(w.outerDirS).toBeCloseTo(t.outerDirS, 12);
        expect(w.outerDirU).toBeCloseTo(t.outerDirU, 12);
      }
    }

    // Multi-chunk > 512 batch parity for hemisphere clearance.
    const count = 1100;
    const dx = new Float64Array(count);
    const dy = new Float64Array(count);
    const z = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const a = i * 0.37;
      const r = (i % 25) * 0.018;
      dx[i] = Math.cos(a) * r;
      dy[i] = Math.sin(a) * r;
      z[i] = ((i % 19) - 9) * 0.08;
    }
    dx[0] = 0;
    dy[0] = 0;
    z[0] = CAPSULE_RADIUS_M + 0.5; // exercises d2 <= 1e-12 when z >= cH

    setForceCapsuleTsFallback(false);
    const hw = evalHemisphereBatch(dx, dy, z, count, CAPSULE_RADIUS_M, CAPSULE_RADIUS_M, 1);
    setForceCapsuleTsFallback(true);
    const ht = evalHemisphereBatch(dx, dy, z, count, CAPSULE_RADIUS_M, CAPSULE_RADIUS_M, 1);
    expect(Math.abs(hw.clearance - ht.clearance)).toBeLessThan(1e-12);
    expect(Math.abs(hw.ns - ht.ns)).toBeLessThan(1e-12);
    expect(Math.abs(hw.nu - ht.nu)).toBeLessThan(1e-12);
    expect(Math.abs(hw.nh - ht.nh)).toBeLessThan(1e-12);

    // Multi-chunk > 512 batch parity + overflow/non-finite guards for walkable normals.
    const nx = new Float64Array(count);
    const ny = new Float64Array(count);
    const nz = new Float64Array(count);
    const outW = new Uint8Array(count);
    const outT = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      nx[i] = ((i % 17) - 8) * 0.5;
      ny[i] = (((i * 3) % 13) - 6) * 0.5;
      nz[i] = (i % 11) - 1;
    }
    nx[1] = 1e308;
    ny[1] = 0;
    nz[1] = 1e308; // steep ~45 deg overflow-safe test
    nx[2] = 0;
    ny[2] = 0;
    nz[2] = 0;
    nx[3] = Number.NaN;
    nz[3] = 1;
    nx[4] = Number.POSITIVE_INFINITY;
    nz[4] = Number.POSITIVE_INFINITY;

    setForceCapsuleTsFallback(false);
    evalWalkableNormalsBatch(nx, ny, nz, count, outW);
    setForceCapsuleTsFallback(true);
    evalWalkableNormalsBatch(nx, ny, nz, count, outT);
    expect(Buffer.compare(outW, outT)).toBe(0);

    const rt = getCapsuleWasmRuntime();
    if (rt) {
      for (let i = 0; i < 20; i++) {
        const wNorm = rt.exports.isWalkableNormal(nx[i] ?? 0, ny[i] ?? 0, nz[i] ?? 0) !== 0;
        expect(wNorm).toBe(isWalkableNormal([nx[i] ?? 0, ny[i] ?? 0, nz[i] ?? 0]));
      }
    }

    // Invalid argument guards on stepFlatCapsuleBatch.
    const guardState = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    expect(stepFlatCapsuleBatch(guardState, 0, 0, SMALL_C, 1, 0, 0, 0, DT)).toBe(false);
    expect(stepFlatCapsuleBatch(guardState, 10, 0, -1, 1, 0, 0, 0, DT)).toBe(false);
    expect(stepFlatCapsuleBatch(guardState, 10, 0, SMALL_C, 1, 0, 0, 0, 0)).toBe(false);
    guardState.localS = Number.NaN;
    expect(stepFlatCapsuleBatch(guardState, 10, 0, SMALL_C, 1, 0, 0, 0, DT)).toBe(false);
  });

  it('meets Rule-9 10x constant CPU budgets for flat batch, hemisphere batch, and walkable normal batch', async () => {
    setForceCapsuleTsFallback(false);
    const st = createCapsuleState({ ts0: 100, s: 10, u: 0, h: 0 }, GREAT_C, true);
    const flatBatchRes = await measureBudget(
      () => {
        for (let r = 0; r < 10; r++) {
          stepFlatCapsuleBatch(st, 1000, 0, GREAT_C, 1, RUN_SPEED_MPS, 0, 0, DT);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    // Real budget <= 0.30 ms for 10 x 1,000 flat ticks; Rule-9 CI ceiling 10x = 3.0 ms.
    expect(flatBatchRes.normalisedMs).toBeLessThan(3.0);

    const dx = new Float64Array(512);
    const dy = new Float64Array(512);
    const z = new Float64Array(512);
    const out = new Uint8Array(512);
    for (let i = 0; i < 512; i++) {
      dx[i] = Math.cos(i) * 0.25;
      dy[i] = Math.sin(i) * 0.25;
      z[i] = 0.05 * (i % 7);
    }

    const hemiRes = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) {
          evalHemisphereBatch(dx, dy, z, 512, CAPSULE_RADIUS_M, CAPSULE_RADIUS_M, 1);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    // Real budget <= 0.06 ms for 20 x 512 samples; Rule-9 CI ceiling 10x = 0.6 ms.
    expect(hemiRes.normalisedMs).toBeLessThan(0.6);

    const normRes = await measureBudget(
      () => {
        for (let r = 0; r < 20; r++) {
          evalWalkableNormalsBatch(dx, dy, z, 512, out);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    // Real budget <= 0.08 ms for 20 x 512 normals; Rule-9 CI ceiling 10x = 0.8 ms.
    expect(normRes.normalisedMs).toBeLessThan(0.8);
  });

  it('guards nullish/non-finite/overflowing WASM wrapper inputs without poisoning state', () => {
    // evalHemisphereBatch & evalWalkableNormalsBatch reject nullish arrays and NaN/negative counts cleanly.
    const emptyHemi = evalHemisphereBatch(
      null as unknown as Float64Array,
      new Float64Array(4),
      new Float64Array(4),
      Number.NaN,
      0.5,
      0.35,
      Number.NaN,
    );
    expect(Number.isFinite(emptyHemi.clearance)).toBe(true);
    expect(emptyHemi.nh).toBe(1);

    const out = new Uint8Array(4).fill(7);
    evalWalkableNormalsBatch(
      null as unknown as Float64Array,
      new Float64Array(4),
      new Float64Array(4),
      Number.NaN,
      out,
    );
    expect(Array.from(out)).toEqual([7, 7, 7, 7]);

    // stepFlatCapsuleBatch rejects NaN / out-of-i32 ticks (2**32 + 1) and sanitizes NaN velocity/gravity.
    const st = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    expect(stepFlatCapsuleBatch(st, Number.NaN, 0, SMALL_C, 1, 1, 0, 0, DT)).toBe(false);
    expect(stepFlatCapsuleBatch(st, 2 ** 32 + 1, 0, SMALL_C, 1, 1, 0, 0, DT)).toBe(false);
    expect(stepFlatCapsuleBatch(st, 1, Number.NaN, SMALL_C, 1, 1, 0, 0, DT)).toBe(false);
    expect(
      stepFlatCapsuleBatch(null as unknown as CapsuleState, 1, 0, SMALL_C, 1, 1, 0, 0, DT),
    ).toBe(false);

    st.velS = Number.NaN;
    st.velH = Number.POSITIVE_INFINITY;
    expect(
      stepFlatCapsuleBatch(st, 2, 0, SMALL_C, Number.NaN, Number.POSITIVE_INFINITY, 0, 0, DT),
    ).toBe(true);
    expect(Number.isFinite(st.localS)).toBe(true);
    expect(Number.isFinite(st.velS)).toBe(true);
    expect(Number.isFinite(st.velH)).toBe(true);

    // evalRimClearanceSample handles nullish innerHeights and non-finite inputs cleanly.
    const badRim = evalRimClearanceSample(
      null as unknown as Float64Array,
      null,
      Number.NaN,
      0.5,
      0.35,
      Number.NaN,
      Number.NaN,
    );
    expect(Number.isFinite(badRim.clearance)).toBe(true);
    expect(badRim.hasUphillRim).toBe(false);
  });
});
