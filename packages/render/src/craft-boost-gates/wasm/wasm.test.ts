// WAT/WASM parity, binary size, fallback, and Rule-9 measureBudget tests for craft-boost-gates (`Refs #736`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOOST_GATES_HEADER_VEC4S,
  BOOST_GATES_ITEM_VEC4S,
  BOOST_GATES_UNIFORM_FLOATS,
  type BoostGateRenderInput,
  type BoostGateSpec,
  createBoostGatePackScratch,
  generateValleyBoostCourse,
  MAX_VISIBLE_GATES,
  packBoostGatesInto,
} from '../courses.ts';
import { GATES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeGatesWasmB64,
  getGatesWasmRuntime,
  isGatesWasmActive,
  setForceGatesTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'gates-kernel.wasm');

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

function expectCourseParity(actual: readonly BoostGateSpec[], expected: readonly BoostGateSpec[]) {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i];
    const e = expected[i];
    if (!a || !e) throw new Error(`missing gate at ${i}`);
    expect(a.id).toBe(e.id);
    expect(a.state).toBe(e.state);
    expect(a.pos.ts0).toBe(e.pos.ts0);
    expect(Math.abs(a.pos.s - e.pos.s)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(a.pos.u - e.pos.u)).toBeLessThanOrEqual(1e-11);
    expect(Math.abs(a.pos.h - e.pos.h)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(a.radiusM - e.radiusM)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(a.fwdS - e.fwdS)).toBeLessThanOrEqual(1e-12);
    expect(Math.abs(a.fwdU - e.fwdU)).toBeLessThanOrEqual(1e-12);
  }
}

function expectUniformsParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
  tol = 1e-4,
) {
  const totalFloats = BOOST_GATES_HEADER_VEC4S * 4 + count * BOOST_GATES_ITEM_VEC4S * 4;
  for (let i = 0; i < totalFloats; i++) {
    const a = actual[i] ?? 0;
    const e = expected[i] ?? 0;
    const scale = Math.max(1, Math.abs(e));
    expect(Math.abs(a - e)).toBeLessThanOrEqual(tol * scale);
  }
}

describe('render/craft-boost-gates zero-import WAT/WASM kernel (Refs #736)', () => {
  afterEach(() => {
    setForceGatesTsFallback(false);
  });

  it('ships a <= 4,096 B zero-import module with static memory, atob-free decode, and WebAssembly fallback', async () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const rt = getGatesWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(isGatesWasmActive()).toBe(true);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    const fallbackRing = ringSpecFromName('fallback-ring', presets.small).spec;
    const savedAtob = globalThis.atob;
    const savedWasm = globalThis.WebAssembly;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      expect(Buffer.compare(decodeGatesWasmB64(GATES_KERNEL_WASM_B64), bytes)).toBe(0);

      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRt = await import('./runtime.ts');
      const coldCourses = await import('../courses.ts');
      expect(coldRt.isGatesWasmActive()).toBe(false);
      expect(coldRt.getGatesWasmRuntime()).toBeNull();

      const course = coldCourses.generateValleyBoostCourse(fallbackRing, 250, 0);
      expect(course.length).toBeGreaterThanOrEqual(8);

      const out = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
      const res = coldCourses.packBoostGatesInto(
        out,
        coldCourses.createBoostGatePackScratch(),
        fallbackRing,
        fromAbsS(200, fallbackRing.circumferenceM, 0, 50),
        0.2,
        -0.1,
        5,
        [0, 0, 1],
        0.7,
        false,
        course,
        { instanceCount: 0 },
      );
      expect(res.instanceCount).toBe(course.length);
    } finally {
      (globalThis as { atob?: unknown }).atob = savedAtob;
      (globalThis as { WebAssembly?: unknown }).WebAssembly = savedWasm;
      vi.resetModules();
    }
  });

  it('matches pure-TS across ring & O-Neill presets, s=0 seams, >512 chunks, and edge cases', () => {
    const specs: RingSpec[] = [
      ringSpecFromName('small-slalom', presets.small).spec,
      ringSpecFromName('great-slalom', presets.great).spec,
      ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ringSpecFromName('island-banded', cylinderPresets.islandThreeBanded).spec,
    ];

    // 1. Course layout differential parity across all presets, seams, elevationAt callbacks & edge inputs.
    for (const ring of specs) {
      const C = ring.circumferenceM;
      const elev = (sM: number, uM: number) => {
        if (Math.floor(sM) % 7 === 0) throw new Error('synthetic probe miss');
        if (Math.floor(sM) % 5 === 0) return Number.NaN;
        return 15 + Math.sin(sM * 0.001) * 40 + uM * 0.005;
      };
      for (const [originS, originU, offset] of [
        [C - 350, 120, 0],
        [-500, -0, -7],
        [Number.NaN, Number.POSITIVE_INFINITY, 5e9],
      ] as const) {
        setForceGatesTsFallback(false);
        const wGates = generateValleyBoostCourse(ring, originS, originU, elev, offset);
        setForceGatesTsFallback(true);
        const tGates = generateValleyBoostCourse(ring, originS, originU, elev, offset);
        setForceGatesTsFallback(false);
        expectCourseParity(wGates, tGates);
      }
    }

    // 2. GPU uniform packing differential parity: seams, >512 multi-chunk, edge cases, extreme yaw fallback.
    for (const ring of specs) {
      const C = ring.circumferenceM;
      const camPos = fromAbsS(C - 60, C, 12, 85);
      const gates: BoostGateRenderInput[] = [];
      // 540 far gates (> 45 km) + 30 seam-straddling near gates + malformed edge entries -> tests >512 chunking!
      for (let i = 0; i < 530; i++) {
        gates.push({
          pos: fromAbsS((C * 0.5 + i * 25) % C, C, 0, 50),
          radiusM: 20,
          fwdS: 1,
          fwdU: 0,
          state: 'upcoming',
        });
      }
      gates.push(
        null as unknown as BoostGateRenderInput,
        { pos: { ts0: Number.NaN, s: 10, u: 0, h: 50 }, radiusM: 18 },
        {
          pos: { ts0: 0, s: 25, u: Number.NaN, h: Number.POSITIVE_INFINITY },
          radiusM: Number.NaN,
          fwdS: 0,
          fwdU: 0,
          state: 'next',
        },
        {
          pos: fromAbsS(C - 120, C, -0, 95),
          radiusM: 200,
          fwdS: Number.NaN,
          fwdU: 1,
          state: 'cleared',
        },
      );
      for (let i = 0; i < 28; i++) {
        gates.push({
          pos: fromAbsS((i * 110 + 15) % C, C, (i - 14) * 30, 70 + i * 3),
          radiusM: 10 + (i % 15),
          fwdS: Math.cos(i * 0.4),
          fwdU: Math.sin(i * 0.4),
          state: i === 0 ? 'next' : i % 3 === 0 ? 'cleared' : 'upcoming',
        });
      }

      for (const [yaw, pitch, sun, reduced] of [
        [0.85, -0.25, [0.3, -0.4, 0.86] as const, false],
        [-2.7, 0.42, [0, 0, 0] as const, true],
        [1e12, -0.1, [Number.NaN, 0, 1] as const, false],
        [Number.NaN, Number.POSITIVE_INFINITY, [0.5, 0.5, 0.5] as const, true],
      ] as const) {
        const wOut = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
        const tOut = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
        const wRes = { instanceCount: 0 };
        const tRes = { instanceCount: 0 };

        setForceGatesTsFallback(false);
        packBoostGatesInto(
          wOut,
          createBoostGatePackScratch(),
          ring,
          camPos,
          yaw,
          pitch,
          42.5,
          sun,
          0.75,
          reduced,
          gates,
          wRes,
        );
        setForceGatesTsFallback(true);
        packBoostGatesInto(
          tOut,
          createBoostGatePackScratch(),
          ring,
          camPos,
          yaw,
          pitch,
          42.5,
          sun,
          0.75,
          reduced,
          gates,
          tRes,
        );
        setForceGatesTsFallback(false);

        expect(wRes.instanceCount).toBe(tRes.instanceCount);
        expect(wRes.instanceCount).toBe(MAX_VISIBLE_GATES);
        expectUniformsParity(wOut, tOut, wRes.instanceCount, 1e-4);
      }
    }

    // 3. Non-finite camera position skips all gates identically.
    const small = specs[0];
    if (small) {
      const badCam: RingPos = { ts0: Number.NaN, s: 0, u: 0, h: 0 };
      const sampleGates = generateValleyBoostCourse(small, 100, 0);
      const wRes = { instanceCount: 99 };
      const tRes = { instanceCount: 99 };
      setForceGatesTsFallback(false);
      packBoostGatesInto(
        new Float32Array(BOOST_GATES_UNIFORM_FLOATS),
        createBoostGatePackScratch(),
        small,
        badCam,
        0,
        0,
        0,
        [0, 0, 1],
        0.5,
        false,
        sampleGates,
        wRes,
      );
      setForceGatesTsFallback(true);
      packBoostGatesInto(
        new Float32Array(BOOST_GATES_UNIFORM_FLOATS),
        createBoostGatePackScratch(),
        small,
        badCam,
        0,
        0,
        0,
        [0, 0, 1],
        0.5,
        false,
        sampleGates,
        tRes,
      );
      setForceGatesTsFallback(false);
      expect(wRes.instanceCount).toBe(0);
      expect(tRes.instanceCount).toBe(0);
    }
  });

  it('meets Rule-9 <= 10x CPU budgets via measureBudget without relative ratio assertions', async () => {
    const ring = ringSpecFromName('great-bench', presets.great).spec;
    const C = ring.circumferenceM;
    const camPos = fromAbsS(C - 50, C, 0, 80);
    const gates24: BoostGateRenderInput[] = Array.from({ length: 24 }, (_, i) => ({
      pos: fromAbsS((i * 150) % C, C, Math.sin(i * 0.5) * 400, 60 + (i % 7) * 8),
      radiusM: 18,
      fwdS: Math.cos(i * 0.2),
      fwdU: Math.sin(i * 0.2),
      state: i === 0 ? 'next' : i % 4 === 0 ? 'cleared' : 'upcoming',
    }));
    const out = new Float32Array(BOOST_GATES_UNIFORM_FLOATS);
    const scratch = createBoostGatePackScratch();
    const res = { instanceCount: 0 };

    setForceGatesTsFallback(false);
    const mPackWasm = await measureBudget(
      () => {
        for (let r = 0; r < 200; r++) {
          packBoostGatesInto(
            out,
            scratch,
            ring,
            camPos,
            0.35,
            -0.12,
            r * 0.016,
            [0.2, 0.3, 0.93],
            0.8,
            false,
            gates24,
            res,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceGatesTsFallback(true);
    const mPackTs = await measureBudget(
      () => {
        for (let r = 0; r < 200; r++) {
          packBoostGatesInto(
            out,
            scratch,
            ring,
            camPos,
            0.35,
            -0.12,
            r * 0.016,
            [0.2, 0.3, 0.93],
            0.8,
            false,
            gates24,
            res,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    setForceGatesTsFallback(false);
    const mCourseWasm = await measureBudget(
      () => {
        for (let r = 0; r < 200; r++) {
          generateValleyBoostCourse(ring, r * 300, 50, undefined, r);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceGatesTsFallback(true);
    const mCourseTs = await measureBudget(
      () => {
        for (let r = 0; r < 200; r++) {
          generateValleyBoostCourse(ring, r * 300, 50, undefined, r);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );
    setForceGatesTsFallback(false);

    // Real budgets: 200x packBoostGatesInto < 2 ms (< 0.01 ms/frame), 200x generateValleyBoostCourse < 2 ms; Rule-9 10x CI caps.
    expect(mPackWasm.normalisedMs).toBeLessThan(20);
    expect(mCourseWasm.normalisedMs).toBeLessThan(20);

    const packSpeedup = mPackTs.normalisedMs / Math.max(mPackWasm.normalisedMs, 1e-6);
    const courseSpeedup = mCourseTs.normalisedMs / Math.max(mCourseWasm.normalisedMs, 1e-6);
    console.info(
      `[render-boost-gates-wasm] pack200x24: WASM=${mPackWasm.normalisedMs.toFixed(3)} ms vs TS=${mPackTs.normalisedMs.toFixed(3)} ms (${packSpeedup.toFixed(2)}x); course200: WASM=${mCourseWasm.normalisedMs.toFixed(3)} ms vs TS=${mCourseTs.normalisedMs.toFixed(3)} ms (${courseSpeedup.toFixed(2)}x, runner=${mPackWasm.runnerFactor.toFixed(2)})`,
    );
  });
});
