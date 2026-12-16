// Bitwise 0-ULP parity, contract, fallback, and Rule-9 CPU budget tests
// for the zero-import <= 4,096 B `noctilucent-clouds` WAT/WASM kernel.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, type RingSpec, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import {
  NOCTILUCENT_UNIFORM_FLOATS,
  type NoctilucentPackInput,
  packNoctilucentCloudsInto,
  packNoctilucentCloudsIntoTs,
} from '../model.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  disposeNoctilucentCloudsWasmInstance,
  getNoctilucentCloudsWasmBytes,
  getNoctilucentCloudsWasmKernel,
  resetNoctilucentCloudsWasmCacheForTests,
  setNoctilucentCloudsWasmFallbackForTest,
} from './index.ts';

function baseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 350,
    yaw: 0,
    pitch: 0.14,
    fovRad: 1.15,
    timeS: 20,
    ...overrides,
  };
}

function assertZeroUlpParity(
  a: Float32Array,
  b: Float32Array,
  floatCount: number,
  label: string,
): void {
  const bitsA = new Uint32Array(a.buffer, a.byteOffset, floatCount);
  const bitsB = new Uint32Array(b.buffer, b.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    if (bitsA[i] !== bitsB[i]) {
      throw new Error(
        `Bitwise mismatch (${label}) at index ${i}: ${a[i]} (0x${bitsA[i]?.toString(16)}) vs ${b[i]} (0x${bitsB[i]?.toString(16)})`,
      );
    }
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setNoctilucentCloudsWasmFallbackForTest(false);
  resetNoctilucentCloudsWasmCacheForTests();
});

describe('noctilucent-clouds zero-import WASM kernel (#3111)', () => {
  it('enforces <= 4,096 B sync budget, zero imports, static 1-page memory, fixed-width SIMD (0 relaxed), pure-JS B64 LUT, and build.ts --check', () => {
    const bytes = getNoctilucentCloudsWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const dir = dirname(fileURLToPath(import.meta.url));
    const wat = readFileSync(join(dir, 'noctilucent-clouds-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wat).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16)\./);
    expect(wat).not.toMatch(/relaxed_/);

    const indexSrc = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(indexSrc).toContain('B64_LUT');
    expect(indexSrc).not.toContain('atob(');
    expect(indexSrc).not.toContain('Date.now');

    if (resolveWat2Wasm() !== null) {
      const buildOut = execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(dir, 'build.ts'), '--check'],
        { encoding: 'utf8' },
      );
      expect(buildOut).toContain('wasm check passed');
    }
  });

  it('matches packNoctilucentCloudsIntoTs with exact 0-ULP bitwise parity across angles, twilight elevations, skip gates, and reducedMotion', () => {
    const base = debugRing();
    const ring: RingSpec = {
      ...base,
      seed: 0x00506366n,
      atmosphere: { ...base.atmosphere, density: 1.0 },
      star: { ...base.star, colorRGB: [1.05, 0.94, 0.88] },
    };
    const vacuumRing: RingSpec = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing: RingSpec = { ...ring, condition: 'wrecked' };
    const optBRing: RingSpec = { ...ring, ends: 'caps', bands: 6 };

    const inputs: Array<{ label: string; input: NoctilucentPackInput }> = [
      {
        label: 'active-origin',
        input: {
          ring,
          view: baseView({ yaw: 0.28, pitch: 0.12, fovRad: 1.15 }),
          width: 1600,
          height: 900,
          sunDir: [Math.cos(-0.175), 0.18, Math.sin(-0.175)],
          timeS: 420.5,
          active: true,
          reducedMotion: false,
        },
      },
      {
        label: 'active-wide-yaw-reduced-motion',
        input: {
          ring,
          view: baseView({ yaw: -1.1, pitch: -0.25, fovRad: 1.85 }),
          width: 1280,
          height: 720,
          sunDir: [-Math.cos(-0.14), 0.3, Math.sin(-0.14)],
          timeS: 9999.25,
          active: true,
          reducedMotion: true,
        },
      },
      {
        label: 'away-from-solar-horizon',
        input: {
          ring,
          view: baseView({ yaw: Math.PI, pitch: 0.1 }),
          width: 1280,
          height: 720,
          sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)],
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
      },
      {
        label: 'vacuum',
        input: {
          ring: vacuumRing,
          view: baseView(),
          width: 1280,
          height: 720,
          sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)],
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
      },
      {
        label: 'wrecked',
        input: {
          ring: wreckedRing,
          view: baseView(),
          width: 1280,
          height: 720,
          sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)],
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
      },
      {
        label: 'cylinder',
        input: {
          ring: optBRing,
          view: baseView(),
          width: 1280,
          height: 720,
          sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)],
          timeS: 12,
          active: true,
          reducedMotion: false,
        },
      },
    ];

    expect(getNoctilucentCloudsWasmKernel()).not.toBeNull();
    const wasmOut = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const tsOut = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    for (const c of inputs) {
      wasmOut.fill(-9);
      tsOut.fill(-9);
      const rW = packNoctilucentCloudsInto(c.input, wasmOut);
      const rT = packNoctilucentCloudsIntoTs(c.input, tsOut);
      expect(rW.skipReason).toBe(rT.skipReason);
      expect(Object.is(rW.strength, rT.strength)).toBe(true);
      if (rW.skipReason === 'ok') {
        assertZeroUlpParity(wasmOut, tsOut, NOCTILUCENT_UNIFORM_FLOATS, c.label);
      }
    }
  });

  it('falls back cleanly to pure TypeScript when WebAssembly is unavailable', () => {
    const ring = debugRing();
    const input: NoctilucentPackInput = {
      ring,
      view: baseView({ yaw: 0.3, pitch: 0.1 }),
      width: 1280,
      height: 720,
      sunDir: [Math.cos(-0.175), 0, Math.sin(-0.175)],
      timeS: 45,
      active: true,
      reducedMotion: false,
    };
    const outRef = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const outFb = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const rRef = packNoctilucentCloudsIntoTs(input, outRef);

    const prevWasm = globalThis.WebAssembly;
    try {
      resetNoctilucentCloudsWasmCacheForTests();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      expect(getNoctilucentCloudsWasmKernel()).toBeNull();
      const rFb = packNoctilucentCloudsInto(input, outFb);
      expect(rFb.skipReason).toBe(rRef.skipReason);
      expect(Object.is(rFb.strength, rRef.strength)).toBe(true);
      assertZeroUlpParity(outFb, outRef, NOCTILUCENT_UNIFORM_FLOATS, 'no-wasm');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: prevWasm, configurable: true });
      resetNoctilucentCloudsWasmCacheForTests();
    }
  });

  it('meets Rule-9 10x CPU pack budget (< 0.05 ms real / < 0.50 ms 10x limit)', async () => {
    const ring = debugRing();
    const input: NoctilucentPackInput = {
      ring,
      view: baseView({ yaw: 0.25, pitch: 0.1 }),
      width: 1600,
      height: 900,
      sunDir: [Math.cos(-0.175), 0.12, Math.sin(-0.175)],
      timeS: 120,
      active: true,
      reducedMotion: false,
    };
    const out = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
    const reusable = { skipReason: 'uninitialized' as const, strength: 0 };

    const mWasm = await measureBudget(
      () => {
        packNoctilucentCloudsInto(input, out, reusable);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    const mTs = await measureBudget(
      () => {
        packNoctilucentCloudsIntoTs(input, out, reusable);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    console.log(
      `[noctilucent-clouds-wasm] packNoctilucentCloudsInto: wasm=${mWasm.normalisedMs.toFixed(6)} ms (${mWasm.ms.toFixed(6)} raw) vs ts=${mTs.normalisedMs.toFixed(6)} ms (${mTs.ms.toFixed(6)} raw), factor=${mWasm.runnerFactor.toFixed(2)}`,
    );
    // Real budget: 0.05 ms/frame (Rule-9 10x CI cap = 0.50 ms/frame).
    expect(mWasm.normalisedMs).toBeLessThan(0.5);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const k1 = getNoctilucentCloudsWasmKernel();
    expect(k1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
    expect(getNoctilucentCloudsWasmKernel()).toBe(k1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS + 10);
    const k2 = getNoctilucentCloudsWasmKernel();
    expect(k2).not.toBeNull();
    expect(k2).not.toBe(k1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeNoctilucentCloudsWasmInstance();
    const k3 = getNoctilucentCloudsWasmKernel();
    expect(k3).not.toBeNull();
    expect(k3).not.toBe(k2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
