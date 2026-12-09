import { readFileSync } from 'node:fs';
import { emptyViewState, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  CLOUD_VIRGA_INSTANCE_FLOATS,
  CLOUD_VIRGA_MAX_SHAFTS,
  type PackCloudVirgaOptions,
  packCloudVirgaInto,
  packCloudVirgaIntoTs,
} from '../placement.ts';
import { CLOUD_VIRGA_KERNEL_WASM_B64, CLOUD_VIRGA_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  CLOUD_VIRGA_WASM_PAGE_BYTES,
  createCloudVirgaWasmKernel,
  decodeWasmBase64,
  getCloudVirgaWasmKernel,
} from './index.ts';

function assertZeroUlpArrayParity(
  actual: Float32Array,
  expected: Float32Array,
  count: number,
  label: string,
): void {
  const nFloats = count * CLOUD_VIRGA_INSTANCE_FLOATS;
  const uActual = new Uint32Array(actual.buffer, actual.byteOffset, nFloats);
  const uExpected = new Uint32Array(expected.buffer, expected.byteOffset, nFloats);
  for (let i = 0; i < nFloats; i++) {
    if (!Object.is(actual[i], expected[i]) || uActual[i] !== uExpected[i]) {
      throw new Error(
        `${label}: mismatch at float ${i}: actual=${actual[i]} (0x${uActual[i]?.toString(16)}) expected=${expected[i]} (0x${uExpected[i]?.toString(16)})`,
      );
    }
  }
}

describe('CloudVirga WAT/WASM placement kernel', () => {
  it('enforces <= 4,096 B sync budget, zero imports, 1-page static memory, and pure-JS runtime', () => {
    expect(CLOUD_VIRGA_KERNEL_WASM_BYTES).toBeLessThanOrEqual(4096);
    const bytes = decodeWasmBase64(CLOUD_VIRGA_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBe(CLOUD_VIRGA_KERNEL_WASM_BYTES);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'packCloudVirga']);

    const kernel = createCloudVirgaWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.memoryBytes).toBe(CLOUD_VIRGA_WASM_PAGE_BYTES);

    const watRaw = readFileSync(new URL('./cloud-virga-kernel.wat', import.meta.url), 'utf8');
    const watNoComments = watRaw.replace(/;;.*$/gm, '');
    expect(watNoComments).toContain('(memory (export "mem") 1 1)');
    expect(watNoComments).not.toContain('memory.grow');

    const indexSrc = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(indexSrc).not.toMatch(/\batob\b/);
    expect(indexSrc).not.toMatch(/\bBuffer\b/);
    expect(indexSrc).not.toMatch(/\bfetch\b/);
    expect(indexSrc).not.toContain('performance.now');
  });

  it('matches TS reference bit-for-bit (0-ULP Uint32Array) across seam wraps, O’Neill Option A/B, and custom limits', () => {
    const base = debugRing();
    const oneillOptionB: RingSpec = {
      ...base,
      seed: 912048n,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8_000,
    };
    const oneillOptionA: RingSpec = {
      ...base,
      seed: 448812n,
      ends: 'caps',
      bands: 1,
      radiusM: 6_400,
      circumferenceM: 40_960,
      widthM: 18_000,
    };
    const smallOpenRing: RingSpec = {
      ...base,
      seed: 100200300n,
      circumferenceM: 8_000,
      widthM: 3_200,
      atmosphere: { ...base.atmosphere, density: 1.8 },
    };

    const scenarios: Array<{
      readonly name: string;
      readonly ring: RingSpec;
      readonly view: ReturnType<typeof emptyViewState>;
      readonly maxFloats: number;
      readonly opts: PackCloudVirgaOptions;
    }> = [
      {
        name: 'open-seam-neg-s',
        ring: { ...base, seed: 506316n },
        view: { ...emptyViewState(), s: -120.5, u: -450.25 },
        maxFloats: CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS,
        opts: {},
      },
      {
        name: 'open-seam-high-s',
        ring: { ...base, seed: 506316n },
        view: { ...emptyViewState(), s: base.circumferenceM - 120, u: 300 },
        maxFloats: 10 * CLOUD_VIRGA_INSTANCE_FLOATS,
        opts: { spawnChance: 0.72 },
      },
      {
        name: 'oneill-option-b-bands-3',
        ring: oneillOptionB,
        view: { ...emptyViewState(), s: 1_700, u: -600 },
        maxFloats: CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS,
        opts: { minDistM: 300, maxDistM: 9_000, spawnChance: 0.8 },
      },
      {
        name: 'oneill-option-a-high-r',
        ring: oneillOptionA,
        view: { ...emptyViewState(), s: 20_480, u: 1_500 },
        maxFloats: CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS,
        opts: {},
      },
      {
        name: 'small-circ-dense-air',
        ring: smallOpenRing,
        view: { ...emptyViewState(), s: 4_000, u: 0 },
        maxFloats: CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS,
        opts: { minDistM: 500, maxDistM: 6_000, spawnChance: 0.9 },
      },
    ];

    for (const sc of scenarios) {
      const outWasm = new Float32Array(sc.maxFloats);
      const outTs = new Float32Array(sc.maxFloats);
      const nWasm = packCloudVirgaInto(sc.ring, sc.view, outWasm, sc.opts);
      const nTs = packCloudVirgaIntoTs(sc.ring, sc.view, outTs, sc.opts);
      expect(nWasm).toBe(nTs);
      expect(nWasm).toBeGreaterThan(0);
      assertZeroUlpArrayParity(outWasm, outTs, nWasm, sc.name);
    }
  });

  it('guards skip/invalid rings and falls back cleanly when WebAssembly is unavailable', () => {
    const ring = { ...debugRing(), seed: 506316n };
    const view = { ...emptyViewState(), s: 2_000, u: 120 };
    const len = CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS;
    const outRef = new Float32Array(len);
    const nRef = packCloudVirgaIntoTs(ring, view, outRef);
    expect(nRef).toBeGreaterThan(0);

    expect(packCloudVirgaInto({ ...ring, circumferenceM: 0 }, view, new Float32Array(len))).toBe(0);
    expect(packCloudVirgaInto({ ...ring, condition: 'wrecked' }, view, new Float32Array(len))).toBe(
      0,
    );
    expect(packCloudVirgaInto(ring, view, new Float32Array(4))).toBe(0);

    const savedWebAssembly = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      expect(getCloudVirgaWasmKernel()).toBeNull();
      const outFb = new Float32Array(len);
      const nFb = packCloudVirgaInto(ring, view, outFb);
      expect(nFb).toBe(nRef);
      assertZeroUlpArrayParity(outFb, outRef, nFb, 'ts-fallback-parity');
    } finally {
      if (savedWebAssembly) {
        Object.defineProperty(globalThis, 'WebAssembly', savedWebAssembly);
      }
    }
    expect(getCloudVirgaWasmKernel()).not.toBeNull();
  });

  it('meets Rule-9 10x CPU budget (< 1.5 ms)', async () => {
    const ring = { ...debugRing(), seed: 506316n };
    const view = { ...emptyViewState(), s: ring.circumferenceM - 120, u: 0, h: 420 };
    const len = CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS;
    const outWasm = new Float32Array(len);
    const outTs = new Float32Array(len);

    // Real budget: 0.15 ms (Rule-9 10x CI cap: 1.5 ms).
    const mWasm = await measureBudget(() => packCloudVirgaInto(ring, view, outWasm), {
      rounds: 20,
      warmups: 5,
      pauseMs: 2,
    });
    const mTs = await measureBudget(() => packCloudVirgaIntoTs(ring, view, outTs), {
      rounds: 20,
      warmups: 5,
      pauseMs: 2,
    });
    console.info(
      `[cloud-virga-wasm] pack=${mWasm.ms.toFixed(4)} ms (norm=${mWasm.normalisedMs.toFixed(4)} ms) vs ts=${mTs.ms.toFixed(4)} ms (factor=${mWasm.runnerFactor.toFixed(2)})`,
    );
    expect(mWasm.normalisedMs).toBeLessThan(1.5);
  });
});
