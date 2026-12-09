// Contract, 0-ULP bit-exact parity, fallback, and Rule-9 budget tests for
// `reef-shoals` WAT/WASM placement kernel (`packages/render/src/reef-shoals/wasm/`, #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createReefShoalsScratch,
  packReefShoalsInto,
  packReefShoalsIntoTs,
  REEF_SHOALS_INSTANCE_FLOATS,
  type ReefHeightSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { REEF_SHOALS_KERNEL_WASM_B64, REEF_SHOALS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  getReefShoalsWasmBytes,
  isReefShoalsWasmSupported,
  resetReefShoalsWasmForTests,
  setReefShoalsWasmEnabledForTests,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'reef-shoals-kernel.wasm');
const buildScriptPath = join(wasmDir, 'build.ts');

const shallowLagoon: ReefHeightSampler = (_ring, absS, u) =>
  -5.5 + 3.2 * Math.sin(absS * 0.025) * Math.cos(u * 0.03);

function assertUint32BitEqual(
  actual: Float32Array,
  expected: Float32Array,
  floatCount: number,
): void {
  const aBits = new Uint32Array(actual.buffer, actual.byteOffset, floatCount);
  const eBits = new Uint32Array(expected.buffer, expected.byteOffset, floatCount);
  expect(aBits).toEqual(eBits);
}

describe('reef-shoals WAT/WASM kernel (#736)', () => {
  afterEach(() => {
    setReefShoalsWasmEnabledForTests(true);
    resetReefShoalsWasmForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('compiles synchronously <= 4,096 B with zero imports, matches .wasm on disk, and decodes without atob', () => {
    const bytes = getReefShoalsWasmBytes();
    expect(bytes.byteLength).toBe(REEF_SHOALS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(
      expect.arrayContaining(['mem', 'packReefShoals']),
    );

    const onDisk = readFileSync(wasmPath);
    const decoded = Buffer.from(REEF_SHOALS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decoded, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);
    expect(isReefShoalsWasmSupported()).toBe(true);

    // Pure-JS B64_LUT works without global atob.
    resetReefShoalsWasmForTests();
    vi.stubGlobal('atob', undefined);
    expect(isReefShoalsWasmSupported()).toBe(true);
    expect(Buffer.compare(Buffer.from(getReefShoalsWasmBytes()), onDisk)).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WASM is disabled, undefined, CSP-blocked, or capacity > 256', () => {
    const ring = debugRing();
    const sRef = createReefShoalsScratch();
    const nRef = packReefShoalsIntoTs(ring, 1200, 0, shallowLagoon, sRef);
    expect(nRef).toBeGreaterThan(20);

    // 1. Disabled via test toggle.
    setReefShoalsWasmEnabledForTests(false);
    expect(isReefShoalsWasmSupported()).toBe(false);
    const sDis = createReefShoalsScratch();
    const nDis = packReefShoalsInto(ring, 1200, 0, shallowLagoon, sDis);
    expect(nDis).toBe(nRef);
    assertUint32BitEqual(sDis.instances, sRef.instances, nRef * REEF_SHOALS_INSTANCE_FLOATS);

    // 2. WebAssembly = undefined.
    setReefShoalsWasmEnabledForTests(true);
    resetReefShoalsWasmForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isReefShoalsWasmSupported()).toBe(false);
    const sUndef = createReefShoalsScratch();
    const nUndef = packReefShoalsInto(ring, 1200, 0, shallowLagoon, sUndef);
    expect(nUndef).toBe(nRef);
    assertUint32BitEqual(sUndef.instances, sRef.instances, nRef * REEF_SHOALS_INSTANCE_FLOATS);

    // 3. Throwing WebAssembly.Module (workerd/CSP).
    resetReefShoalsWasmForTests();
    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    expect(isReefShoalsWasmSupported()).toBe(false);
    const sCsp = createReefShoalsScratch();
    const nCsp = packReefShoalsInto(ring, 1200, 0, shallowLagoon, sCsp);
    expect(nCsp).toBe(nRef);
    assertUint32BitEqual(sCsp.instances, sRef.instances, nRef * REEF_SHOALS_INSTANCE_FLOATS);

    // 4. Capacity > 256 safely falls back to pure TS.
    vi.unstubAllGlobals();
    resetReefShoalsWasmForTests();
    const sLargeW = createReefShoalsScratch(300);
    const sLargeT = createReefShoalsScratch(300);
    const nLW = packReefShoalsInto(ring, 1200, 0, () => -4.5, sLargeW);
    const nLT = packReefShoalsIntoTs(ring, 1200, 0, () => -4.5, sLargeT);
    expect(nLW).toBe(nLT);
    assertUint32BitEqual(sLargeW.instances, sLargeT.instances, nLT * REEF_SHOALS_INSTANCE_FLOATS);
  });

  it('maintains 0-ULP Uint32Array parity across seam wraps, O’Neill Option B, radial culls, and dual-scratch switching', () => {
    const base = debugRing();
    const smallRing: RingSpec = {
      ...base,
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      widthM: 32_000,
    };
    const oneillEven: RingSpec = { ...smallRing, ends: 'caps', bands: 6 };
    const oneillOdd: RingSpec = { ...smallRing, ends: 'caps', bands: 3 };

    const sWasmA = createReefShoalsScratch();
    const sWasmB = createReefShoalsScratch();
    const sTsA = createReefShoalsScratch();
    const sTsB = createReefShoalsScratch();

    const cases: Array<[boolean, RingSpec, number, number]> = [
      [true, base, 1200, 0],
      [true, base, 1212.5, 14.25],
      [false, oneillEven, oneillEven.circumferenceM / 12, 0],
      [true, base, 1390, 185], // radial culling across boundaries
      [false, oneillOdd, oneillOdd.circumferenceM / 6, -24],
      [true, smallRing, smallRing.circumferenceM - 10, 0],
      [true, smallRing, 8, 5],
      [false, smallRing, smallRing.circumferenceM + 12, -8],
    ];

    for (const [useA, ring, camS, camU] of cases) {
      const sw = useA ? sWasmA : sWasmB;
      const st = useA ? sTsA : sTsB;
      const nw = packReefShoalsInto(ring, camS, camU, shallowLagoon, sw);
      const nt = packReefShoalsIntoTs(ring, camS, camU, shallowLagoon, st);
      expect(nw).toBe(nt);
      expect(sw.lastCacheHit).toBe(st.lastCacheHit);
      expect(sw.lastProbeCount).toBe(st.lastProbeCount);
      if (nw > 0) {
        assertUint32BitEqual(sw.instances, st.instances, nw * REEF_SHOALS_INSTANCE_FLOATS);
      }
    }
  });

  it('meets Rule-9 constant 10x warm-frame CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const scratch = createReefShoalsScratch();
    const coldCount = packReefShoalsInto(ring, 1200, 0, shallowLagoon, scratch);
    expect(coldCount).toBeGreaterThan(20);

    let step = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          packReefShoalsInto(ring, 1200 + (step++ & 15) * 0.5, 2.5, shallowLagoon, scratch);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 2 },
    );

    const perFrameMs = m.normalisedMs / 100;
    // Real warm-frame budget: < 0.05 ms/frame; 10x Rule-9 CI cap = 0.50 ms/frame.
    console.info(
      `[reef-shoals-wasm] warm pack per-frame normalised=${perFrameMs.toFixed(5)} ms (batch=${m.normalisedMs.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}, anchors=${scratch.anchorCount})`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
