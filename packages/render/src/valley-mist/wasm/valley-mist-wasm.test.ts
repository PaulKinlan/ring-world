// Bitwise 0-ULP parity, contract, fallback, and Rule-9 CPU budget tests
// for the zero-import <= 4,096 B `valley-mist` WAT/WASM kernel.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import {
  computeValleyMistStrength,
  computeValleyMistStrengthTs,
  packValleyMistUniforms,
  packValleyMistUniformsTs,
  type ValleyMistUniformInput,
  wrapValleyMistAbsS,
  wrapValleyMistAbsSTs,
} from '../model.ts';
import { VALLEY_MIST_UNIFORM_FLOATS } from '../types.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  disposeValleyMistWasmInstance,
  getValleyMistWasmBytes,
  getValleyMistWasmKernel,
  resetValleyMistWasmCacheForTests,
  setValleyMistWasmFallbackForTest,
} from './index.ts';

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
  setValleyMistWasmFallbackForTest(false);
  resetValleyMistWasmCacheForTests();
});

describe('valley-mist zero-import WASM kernel (#3111)', () => {
  it('enforces <= 4,096 B sync budget, zero imports, static 1-page memory, fixed-width SIMD (0 relaxed), pure-JS B64 LUT, and build.ts --check', () => {
    const bytes = getValleyMistWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const dir = dirname(fileURLToPath(import.meta.url));
    const wat = readFileSync(join(dir, 'valley-mist-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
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

  it('matches wrapValleyMistAbsSTs, computeValleyMistStrengthTs, and packValleyMistUniformsTs with exact 0-ULP / Object.is parity', () => {
    expect(getValleyMistWasmKernel()).not.toBeNull();

    const wrapCases = [
      { pos: { ts0: 0, s: 0 }, c: 40_000 },
      { pos: { ts0: -12, s: -3.5 }, c: 40_000 },
      { pos: { ts0: 1e305, s: 25.5 }, c: 120_000 },
      { pos: { ts0: Number.NaN, s: 10 }, c: 40_000 },
      { pos: { ts0: 5, s: 10 }, c: -10 },
    ];
    for (const wc of wrapCases) {
      expect(Object.is(wrapValleyMistAbsS(wc.pos, wc.c), wrapValleyMistAbsSTs(wc.pos, wc.c))).toBe(
        true,
      );
    }

    const strengthCases: Array<[number, number, number, number]> = [
      [0.12, 0.9, 0.7, 1.0],
      [0.42, 1.0, 0.9, 1.0],
      [0.65, 1.0, 1.0, 1.0],
      [-0.2, 0.05, 0.8, 0.5],
      [0.12, Number.NaN, Number.NaN, 0.01],
      [Number.NaN, 1.0, 1.0, 1.0],
    ];
    for (const sc of strengthCases) {
      const w = computeValleyMistStrength(...sc);
      const t = computeValleyMistStrengthTs(...sc);
      expect(Object.is(w, t)).toBe(true);
    }

    const uniformInputs: ValleyMistUniformInput[] = [
      {
        camAbsS: 12_345.67,
        camU: -890.25,
        camH: 140,
        animTimeS: 4_123.5,
        mistStrength: 0.82,
        sunDir: [0.85, -0.35, 0.14],
        sunVis: 0.92,
        starRGB: [1.05, 0.95, 0.88],
        warmth: 0.64,
        tintRGB: [0.55, 0.72, 0.98],
        skyLight: 0.76,
        windS: 3.1,
        windU: -0.9,
        radiusM: 320_000,
        reducedMotion: false,
      },
      {
        camAbsS: Number.NaN,
        camU: Number.POSITIVE_INFINITY,
        camH: Number.NEGATIVE_INFINITY,
        animTimeS: Number.NaN,
        mistStrength: Number.NaN,
        sunDir: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
        sunVis: Number.NaN,
        starRGB: [Number.NaN, -1, 10],
        warmth: Number.NaN,
        tintRGB: [Number.NaN, Number.NaN, -5],
        skyLight: Number.NaN,
        windS: Number.NaN,
        windU: Number.NaN,
        radiusM: 25,
        reducedMotion: true,
      },
    ];

    const wasmOut = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    const tsOut = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    for (const [idx, input] of uniformInputs.entries()) {
      wasmOut.fill(-1);
      tsOut.fill(-1);
      packValleyMistUniforms(wasmOut, input);
      packValleyMistUniformsTs(tsOut, input);
      assertZeroUlpParity(wasmOut, tsOut, VALLEY_MIST_UNIFORM_FLOATS, `uniform-case-${idx}`);
    }
  });

  it('falls back cleanly to pure TypeScript when WebAssembly is unavailable', () => {
    const input: ValleyMistUniformInput = {
      camAbsS: 500,
      camU: -20,
      camH: 60,
      animTimeS: 10,
      mistStrength: 0.65,
      sunDir: [0.9, 0.2, 0.1],
      sunVis: 1,
      starRGB: [1, 0.96, 0.9],
      warmth: 0.5,
      tintRGB: [0.45, 0.65, 0.95],
      skyLight: 0.7,
      windS: 2.2,
      windU: 0.6,
      radiusM: 100_000,
      reducedMotion: false,
    };
    const outRef = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    const outFb = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    packValleyMistUniformsTs(outRef, input);

    const prevWasm = globalThis.WebAssembly;
    try {
      resetValleyMistWasmCacheForTests();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      expect(getValleyMistWasmKernel()).toBeNull();
      packValleyMistUniforms(outFb, input);
      assertZeroUlpParity(outFb, outRef, VALLEY_MIST_UNIFORM_FLOATS, 'no-wasm');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: prevWasm, configurable: true });
      resetValleyMistWasmCacheForTests();
    }
  });

  it('meets Rule-9 10x CPU pack budget (< 0.05 ms real / < 0.50 ms 10x limit)', async () => {
    const input: ValleyMistUniformInput = {
      camAbsS: 12_345,
      camU: 45,
      camH: 120,
      animTimeS: 321,
      mistStrength: 0.78,
      sunDir: [0.8, 0.1, 0.12],
      sunVis: 0.9,
      starRGB: [1, 0.95, 0.9],
      warmth: 0.45,
      tintRGB: [0.5, 0.7, 0.95],
      skyLight: 0.8,
      windS: 2.5,
      windU: 0.4,
      radiusM: 150_000,
      reducedMotion: false,
    };
    const out = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);

    const mWasm = await measureBudget(
      () => {
        packValleyMistUniforms(out, input);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    const mTs = await measureBudget(
      () => {
        packValleyMistUniformsTs(out, input);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    console.log(
      `[valley-mist-wasm] packValleyMistUniforms: wasm=${mWasm.normalisedMs.toFixed(6)} ms (${mWasm.ms.toFixed(6)} raw) vs ts=${mTs.normalisedMs.toFixed(6)} ms (${mTs.ms.toFixed(6)} raw), factor=${mWasm.runnerFactor.toFixed(2)}`,
    );
    // Real budget: 0.05 ms/frame (Rule-9 10x CI cap = 0.50 ms/frame).
    expect(mWasm.normalisedMs).toBeLessThan(0.5);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const k1 = getValleyMistWasmKernel();
    expect(k1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
    expect(getValleyMistWasmKernel()).toBe(k1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS + 10);
    const k2 = getValleyMistWasmKernel();
    expect(k2).not.toBeNull();
    expect(k2).not.toBe(k1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeValleyMistWasmInstance();
    const k3 = getValleyMistWasmKernel();
    expect(k3).not.toBeNull();
    expect(k3).not.toBe(k2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
