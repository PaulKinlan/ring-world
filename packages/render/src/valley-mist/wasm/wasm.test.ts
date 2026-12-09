import { readFileSync } from 'node:fs';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  computeValleyMistStrength,
  computeValleyMistStrengthTs,
  packValleyMistUniforms,
  packValleyMistUniformsTs,
  type ValleyMistUniformInput,
} from '../model.ts';
import { VALLEY_MIST_UNIFORM_FLOATS } from '../types.ts';
import { VALLEY_MIST_KERNEL_WASM_B64, VALLEY_MIST_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  createValleyMistWasmKernel,
  decodeWasmBase64,
  getValleyMistWasmKernel,
  VALLEY_MIST_WASM_PAGE_BYTES,
} from './index.ts';

function assertZeroUlpArrayParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
  label: string,
): void {
  const uActual = new Uint32Array(actual.buffer, actual.byteOffset, count);
  const uExpected = new Uint32Array(expected.buffer, expected.byteOffset, count);
  for (let i = 0; i < count; i++) {
    if (!Object.is(actual[i], expected[i]) || uActual[i] !== uExpected[i]) {
      throw new Error(
        `${label}: mismatch at float ${i}: actual=${actual[i]} (0x${uActual[i]?.toString(16)}) expected=${expected[i]} (0x${uExpected[i]?.toString(16)})`,
      );
    }
  }
}

describe('ValleyMist WAT/WASM uniform & strength kernel', () => {
  it('enforces <= 4,096 B sync budget, zero imports, 1-page static memory, and pure-JS runtime', () => {
    expect(VALLEY_MIST_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);
    const bytes = decodeWasmBase64(VALLEY_MIST_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBe(VALLEY_MIST_KERNEL_WASM_BYTES);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['computeValleyMistStrength', 'mem', 'packValleyMistUniforms']);

    const kernel = createValleyMistWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.memoryBytes).toBe(VALLEY_MIST_WASM_PAGE_BYTES);

    const watRaw = readFileSync(new URL('./valley-mist-kernel.wat', import.meta.url), 'utf8');
    const watNoComments = watRaw.replace(/;;.*$/gm, '');
    expect(watNoComments).toContain('(memory (export "mem") 1 1)');
    expect(watNoComments).not.toContain('memory.grow');

    const indexSrc = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(indexSrc).not.toMatch(/\batob\b/);
    expect(indexSrc).not.toMatch(/\bBuffer\b/);
    expect(indexSrc).not.toMatch(/\bfetch\b/);
    expect(indexSrc).not.toContain('performance.now');
  });

  it('matches TS reference bit-for-bit across strength & uniform edge cases (wraps, non-finite, extreme norm)', () => {
    const strengthCases = [
      [0.12, 0.9, 0.7, 1.0],
      [-0.35, 0.2, 0.4, 0.8],
      [-0.5, 0.0, 1.0, 0.4],
      [0.24, 1.0, 0.5, 1.5],
      [0.55, 1.0, 1.0, 1.0],
      [0.56, 1.0, 1.0, 1.0],
      [0.1, 0.9, 0.9, 0.02],
      [Number.NaN, 1, 1, 1],
      [0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    ] as const;

    for (const [sz, vis, sky, dens] of strengthCases) {
      const a = computeValleyMistStrength(sz, vis, sky, dens);
      const b = computeValleyMistStrengthTs(sz, vis, sky, dens);
      expect(Object.is(a, b)).toBe(true);
    }

    const uniformInputs: Array<{ readonly name: string; readonly input: ValleyMistUniformInput }> =
      [
        {
          name: 'dawn-golden-hour',
          input: {
            camAbsS: -123.45,
            camU: 8_512.75,
            camH: 95,
            animTimeS: 4_123.5,
            mistStrength: 0.82,
            sunDir: [0.95, 0.1, 0.14],
            sunVis: 0.85,
            starRGB: [1, 0.96, 0.9],
            warmth: 0.75,
            tintRGB: [0.45, 0.65, 0.95],
            skyLight: 0.65,
            windS: 2.4,
            windU: -0.5,
            radiusM: 120_000,
            reducedMotion: false,
          },
        },
        {
          name: 'reduced-motion-and-degenerate-sun',
          input: {
            camAbsS: 0,
            camU: -4_096,
            camH: -0,
            animTimeS: 999,
            mistStrength: 1.5,
            sunDir: [0, 0, 0],
            sunVis: -0.2,
            starRGB: [-1, 0, 2],
            warmth: -0.5,
            tintRGB: [0, -0.5, 1.2],
            skyLight: 2,
            windS: -1.1,
            windU: 0.3,
            radiusM: 250,
            reducedMotion: true,
          },
        },
        {
          name: 'all-non-finite-sanitization',
          input: {
            camAbsS: Number.NaN,
            camU: Number.POSITIVE_INFINITY,
            camH: Number.NEGATIVE_INFINITY,
            animTimeS: Number.NaN,
            mistStrength: Number.NaN,
            sunDir: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
            sunVis: Number.NaN,
            starRGB: [Number.NaN, -1, Number.POSITIVE_INFINITY],
            warmth: Number.NaN,
            tintRGB: [Number.NaN, Number.NaN, -5],
            skyLight: Number.NaN,
            windS: Number.NaN,
            windU: Number.NaN,
            radiusM: -100,
            reducedMotion: false,
          },
        },
        {
          name: 'large-scale-hypot3-safe',
          input: {
            camAbsS: 4_095.9,
            camU: -0.5,
            camH: 380,
            animTimeS: -12.25,
            mistStrength: 0.41,
            sunDir: [1e200, 2e200, -1e200],
            sunVis: 0.5,
            starRGB: [0.8, 0.9, 1.1],
            warmth: 0.3,
            tintRGB: [0.4, 0.5, 0.6],
            skyLight: 0.45,
            windS: 1.8,
            windU: 0.2,
            radiusM: 3_260,
            reducedMotion: false,
          },
        },
      ];

    const outWasm = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    const outTs = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    for (const sc of uniformInputs) {
      packValleyMistUniforms(outWasm, sc.input);
      packValleyMistUniformsTs(outTs, sc.input);
      assertZeroUlpArrayParity(outWasm, outTs, VALLEY_MIST_UNIFORM_FLOATS, sc.name);
    }
  });

  it('falls back seamlessly when WebAssembly is unavailable', () => {
    const input: ValleyMistUniformInput = {
      camAbsS: 1_024.5,
      camU: -256.25,
      camH: 110,
      animTimeS: 42.5,
      mistStrength: 0.72,
      sunDir: [0.9, 0.2, 0.39],
      sunVis: 0.9,
      starRGB: [1, 0.96, 0.9],
      warmth: 0.65,
      tintRGB: [0.45, 0.65, 0.95],
      skyLight: 0.7,
      windS: 2.2,
      windU: 0.6,
      radiusM: 60_000,
      reducedMotion: false,
    };
    const outRef = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    packValleyMistUniformsTs(outRef, input);
    const strengthRef = computeValleyMistStrengthTs(0.12, 0.9, 0.7, 1.0);

    const savedWebAssembly = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(getValleyMistWasmKernel()).toBeNull();
      const outFb = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
      packValleyMistUniforms(outFb, input);
      assertZeroUlpArrayParity(outFb, outRef, VALLEY_MIST_UNIFORM_FLOATS, 'ts-fallback-uniforms');
      expect(Object.is(computeValleyMistStrength(0.12, 0.9, 0.7, 1.0), strengthRef)).toBe(true);
    } finally {
      if (savedWebAssembly) {
        Object.defineProperty(globalThis, 'WebAssembly', savedWebAssembly);
      }
    }
    expect(getValleyMistWasmKernel()).not.toBeNull();
  });

  it('meets Rule-9 10x CPU budget (<= 15,000 ns/frame)', async () => {
    const bufWasm = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    const bufTs = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    const input: ValleyMistUniformInput = {
      camAbsS: 19.1,
      camU: 14,
      camH: 95,
      animTimeS: 1.5,
      mistStrength: 0.85,
      sunDir: [0.95, 0.1, 0.14],
      sunVis: 0.85,
      starRGB: [1, 0.96, 0.9],
      warmth: 0.75,
      tintRGB: [0.45, 0.65, 0.95],
      skyLight: 0.65,
      windS: 2.4,
      windU: -0.5,
      radiusM: 120_000,
      reducedMotion: false,
    };

    const n = 25_000;
    const mWasm = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          packValleyMistUniforms(bufWasm, input);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const mTs = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          packValleyMistUniformsTs(bufTs, input);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const nsWasm = (mWasm.normalisedMs * 1e6) / n;
    const nsTs = (mTs.normalisedMs * 1e6) / n;
    console.info(
      `[valley-mist-wasm] pack=${nsWasm.toFixed(0)} ns/frame vs ts=${nsTs.toFixed(0)} ns/frame (factor=${mWasm.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 1,500 ns/frame (Rule-9 10x CI cap: 15,000 ns/frame).
    expect(nsWasm).toBeLessThan(15_000);
  });
});
