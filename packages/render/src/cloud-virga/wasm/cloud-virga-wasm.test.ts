// Bitwise 0-ULP parity, contract, fallback, and Rule-9 CPU budget tests
// for the zero-import <= 4,096 B `cloud-virga` WAT/WASM placement kernel.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyViewState, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import {
  CLOUD_VIRGA_INSTANCE_FLOATS,
  CLOUD_VIRGA_MAX_SHAFTS,
  packCloudVirgaInto,
  packCloudVirgaIntoTs,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import {
  disposeCloudVirgaWasmInstance,
  getCloudVirgaWasmBytes,
  getCloudVirgaWasmKernel,
  resetCloudVirgaWasmCacheForTests,
  setCloudVirgaWasmFallbackForTest,
} from './index.ts';

function makeView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ...emptyViewState(),
    h: 120,
    yaw: 0.4,
    pitch: 0.05,
    fovRad: 1.1,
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
  setCloudVirgaWasmFallbackForTest(false);
  resetCloudVirgaWasmCacheForTests();
});

describe('cloud-virga zero-import WASM placement kernel (#3111)', () => {
  it('enforces <= 4,096 B sync budget, zero imports, static 1-page memory, fixed-width SIMD (0 relaxed), pure-JS B64 LUT, and build.ts --check', () => {
    const bytes = getCloudVirgaWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const dir = dirname(fileURLToPath(import.meta.url));
    const wat = readFileSync(join(dir, 'cloud-virga-kernel.wat'), 'utf8').replace(/;;.*$/gm, '');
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

  it('matches packCloudVirgaIntoTs with exact 0-ULP bitwise parity across open rings, s=0 wrap, extreme ts0, and Option B glass bands', () => {
    const base = debugRing();
    const openRing: RingSpec = {
      ...base,
      seed: 0x1234abcd5678ef01n,
      atmosphere: { ...base.atmosphere, density: 1.1 },
    };
    const oneillOptB: RingSpec = {
      ...base,
      seed: 0x9988776655443322n,
      ends: 'caps',
      bands: 6,
      radiusM: 4_000,
      widthM: 28_000,
      circumferenceM: Math.round(2 * Math.PI * 4_000),
      generator: 'oneill-banded-v1',
      atmosphere: { ...base.atmosphere, density: 1.0 },
    };
    const oneillDefault: RingSpec = {
      ...oneillOptB,
      bands: undefined,
    };

    const cases: Array<{ label: string; ring: RingSpec; view: ViewState }> = [
      { label: 'open-origin', ring: openRing, view: makeView({ ts0: 0, s: 120, u: 0 }) },
      {
        label: 'open-wrap-seam',
        ring: openRing,
        view: makeView({
          ts0: Math.floor((openRing.circumferenceM - 200) / TILE_BASE_M),
          s: 12,
          u: -2500,
        }),
      },
      {
        label: 'open-extreme-ts0',
        ring: openRing,
        view: makeView({ ts0: 1e305, s: 44, u: 1200 }),
      },
      { label: 'oneill-opt-b-6band', ring: oneillOptB, view: makeView({ ts0: 10, s: 24, u: 0 }) },
      {
        label: 'oneill-defaulted',
        ring: oneillDefault,
        view: makeView({ ts0: 12, s: 8, u: -400 }),
      },
    ];

    const wasmOut = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);
    const tsOut = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);

    expect(getCloudVirgaWasmKernel()).not.toBeNull();
    for (const c of cases) {
      wasmOut.fill(-999);
      tsOut.fill(-999);
      const countW = packCloudVirgaInto(c.ring, c.view, wasmOut);
      const countT = packCloudVirgaIntoTs(c.ring, c.view, tsOut);
      expect(countW).toBe(countT);
      expect(countW).toBeGreaterThan(0);
      assertZeroUlpParity(wasmOut, tsOut, countW * CLOUD_VIRGA_INSTANCE_FLOATS, c.label);
    }
  });

  it('falls back cleanly to pure TypeScript when WebAssembly is unavailable or disabled', () => {
    const ring = debugRing();
    const view = makeView({ ts0: 5, s: 18, u: 100 });
    const outRef = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);
    const outFallback = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);

    const nRef = packCloudVirgaIntoTs(ring, view, outRef);
    setCloudVirgaWasmFallbackForTest(true);
    const nDisabled = packCloudVirgaInto(ring, view, outFallback);
    expect(nDisabled).toBe(nRef);
    assertZeroUlpParity(outFallback, outRef, nRef * CLOUD_VIRGA_INSTANCE_FLOATS, 'test-fallback');

    const prevWasm = globalThis.WebAssembly;
    try {
      setCloudVirgaWasmFallbackForTest(false);
      resetCloudVirgaWasmCacheForTests();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      outFallback.fill(0);
      const nNoWasm = packCloudVirgaInto(ring, view, outFallback);
      expect(nNoWasm).toBe(nRef);
      assertZeroUlpParity(outFallback, outRef, nRef * CLOUD_VIRGA_INSTANCE_FLOATS, 'no-wasm');
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: prevWasm, configurable: true });
      resetCloudVirgaWasmCacheForTests();
    }
  });

  it('meets Rule-9 10x wall-clock CPU budget (0.05 ms real / 0.50 ms 10x limit)', async () => {
    const ring = { ...debugRing(), seed: 0x42424242n };
    const view = makeView({ ts0: 32, s: 20, u: 0 });
    const out = new Float32Array(CLOUD_VIRGA_MAX_SHAFTS * CLOUD_VIRGA_INSTANCE_FLOATS);

    const k = getCloudVirgaWasmKernel();
    expect(k).not.toBeNull();
    // Warm.
    packCloudVirgaInto(ring, view, out);
    packCloudVirgaIntoTs(ring, view, out);

    const mWasm = await measureBudget(
      () => {
        packCloudVirgaInto(ring, view, out);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    const mTs = await measureBudget(
      () => {
        packCloudVirgaIntoTs(ring, view, out);
      },
      { warmups: 2, rounds: 5, pauseMs: 5 },
    );
    console.log(
      `[cloud-virga-wasm] packCloudVirgaInto: wasm=${mWasm.normalisedMs.toFixed(5)} ms (${mWasm.ms.toFixed(5)} raw) vs ts=${mTs.normalisedMs.toFixed(5)} ms (${mTs.ms.toFixed(5)} raw), factor=${mWasm.runnerFactor.toFixed(2)}`,
    );
    // Real budget: 0.05 ms/frame (Rule-9 10x CI cap = 0.50 ms/frame).
    expect(mWasm.normalisedMs).toBeLessThan(0.5);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    const k1 = getCloudVirgaWasmKernel();
    expect(k1).not.toBeNull();
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS - 50);
    expect(getCloudVirgaWasmKernel()).toBe(k1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RENDER_WASM_TIER1B_IDLE_MS + 10);
    const k2 = getCloudVirgaWasmKernel();
    expect(k2).not.toBeNull();
    expect(k2).not.toBe(k1);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeCloudVirgaWasmInstance();
    const k3 = getCloudVirgaWasmKernel();
    expect(k3).not.toBeNull();
    expect(k3).not.toBe(k2);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
