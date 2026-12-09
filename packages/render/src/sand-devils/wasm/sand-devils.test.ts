// Contract, 0-ULP bit-exact parity, fallback, and Rule-9 budget tests for
// `sand-devils` WAT/WASM placement kernel (`packages/render/src/sand-devils/wasm/`, #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createSandDevilsScratch,
  packSandDevilsInto,
  packSandDevilsIntoTs,
  SAND_DEVILS_INSTANCE_FLOATS,
  type SandHeightSampler,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { SAND_DEVILS_KERNEL_WASM_B64, SAND_DEVILS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  getSandDevilsWasmBytes,
  isSandDevilsWasmSupported,
  resetSandDevilsWasmForTests,
  setSandDevilsWasmEnabledForTests,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'sand-devils-kernel.wasm');
const buildScriptPath = join(wasmDir, 'build.ts');

const dryBasinSampler: SandHeightSampler = (_ring, absS, u) =>
  95 + 35 * Math.sin(absS * 0.015) * Math.cos(u * 0.02);

function assertUint32BitEqual(
  actual: Float32Array,
  expected: Float32Array,
  floatCount: number,
): void {
  const aBits = new Uint32Array(actual.buffer, actual.byteOffset, floatCount);
  const eBits = new Uint32Array(expected.buffer, expected.byteOffset, floatCount);
  expect(aBits).toEqual(eBits);
}

describe('sand-devils WAT/WASM kernel (#736)', () => {
  afterEach(() => {
    setSandDevilsWasmEnabledForTests(true);
    resetSandDevilsWasmForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('compiles synchronously <= 4,096 B with zero imports, matches .wasm on disk, and decodes without atob', () => {
    const bytes = getSandDevilsWasmBytes();
    expect(bytes.byteLength).toBe(SAND_DEVILS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(
      expect.arrayContaining(['mem', 'packSandDevils']),
    );

    const onDisk = readFileSync(wasmPath);
    const decoded = Buffer.from(SAND_DEVILS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decoded, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);
    expect(isSandDevilsWasmSupported()).toBe(true);

    // Pure-JS B64_LUT works without global atob.
    resetSandDevilsWasmForTests();
    vi.stubGlobal('atob', undefined);
    expect(isSandDevilsWasmSupported()).toBe(true);
    expect(Buffer.compare(Buffer.from(getSandDevilsWasmBytes()), onDisk)).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WASM is disabled, undefined, CSP-blocked, or capacity > 256', () => {
    const ring = debugRing();
    const sRef = createSandDevilsScratch();
    const nRef = packSandDevilsIntoTs(ring, 2000, 0, dryBasinSampler, sRef);
    expect(nRef).toBeGreaterThan(15);

    // 1. Disabled via test toggle.
    setSandDevilsWasmEnabledForTests(false);
    expect(isSandDevilsWasmSupported()).toBe(false);
    const sDis = createSandDevilsScratch();
    const nDis = packSandDevilsInto(ring, 2000, 0, dryBasinSampler, sDis);
    expect(nDis).toBe(nRef);
    assertUint32BitEqual(sDis.instances, sRef.instances, nRef * SAND_DEVILS_INSTANCE_FLOATS);

    // 2. WebAssembly = undefined.
    setSandDevilsWasmEnabledForTests(true);
    resetSandDevilsWasmForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isSandDevilsWasmSupported()).toBe(false);
    const sUndef = createSandDevilsScratch();
    const nUndef = packSandDevilsInto(ring, 2000, 0, dryBasinSampler, sUndef);
    expect(nUndef).toBe(nRef);
    assertUint32BitEqual(sUndef.instances, sRef.instances, nRef * SAND_DEVILS_INSTANCE_FLOATS);

    // 3. Throwing WebAssembly.Module (workerd/CSP).
    resetSandDevilsWasmForTests();
    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    expect(isSandDevilsWasmSupported()).toBe(false);
    const sCsp = createSandDevilsScratch();
    const nCsp = packSandDevilsInto(ring, 2000, 0, dryBasinSampler, sCsp);
    expect(nCsp).toBe(nRef);
    assertUint32BitEqual(sCsp.instances, sRef.instances, nRef * SAND_DEVILS_INSTANCE_FLOATS);

    // 4. Capacity > 256 safely falls back to pure TS.
    vi.unstubAllGlobals();
    resetSandDevilsWasmForTests();
    const sLargeW = createSandDevilsScratch(300);
    const sLargeT = createSandDevilsScratch(300);
    const nLW = packSandDevilsInto(ring, 2000, 0, () => 75, sLargeW);
    const nLT = packSandDevilsIntoTs(ring, 2000, 0, () => 75, sLargeT);
    expect(nLW).toBe(nLT);
    assertUint32BitEqual(sLargeW.instances, sLargeT.instances, nLT * SAND_DEVILS_INSTANCE_FLOATS);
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

    const sWasmA = createSandDevilsScratch();
    const sWasmB = createSandDevilsScratch();
    const sTsA = createSandDevilsScratch();
    const sTsB = createSandDevilsScratch();

    const cases: Array<[boolean, RingSpec, number, number]> = [
      [true, base, 2000, 0],
      [true, base, 2045.5, 42.25],
      [false, oneillEven, oneillEven.circumferenceM / 12, 0],
      [true, base, 2900, 880], // radial culling across +-1080 m horizon
      [false, oneillOdd, oneillOdd.circumferenceM / 6, -30],
      [true, smallRing, smallRing.circumferenceM - 20, 0],
      [true, smallRing, 18, 12],
      [false, smallRing, smallRing.circumferenceM + 35, -18],
    ];

    for (const [useA, ring, camS, camU] of cases) {
      const sw = useA ? sWasmA : sWasmB;
      const st = useA ? sTsA : sTsB;
      const nw = packSandDevilsInto(ring, camS, camU, dryBasinSampler, sw);
      const nt = packSandDevilsIntoTs(ring, camS, camU, dryBasinSampler, st);
      expect(nw).toBe(nt);
      expect(sw.lastCacheHit).toBe(st.lastCacheHit);
      expect(sw.lastProbeCount).toBe(st.lastProbeCount);
      if (nw > 0) {
        assertUint32BitEqual(sw.instances, st.instances, nw * SAND_DEVILS_INSTANCE_FLOATS);
      }
    }
  });

  it('meets Rule-9 constant 10x warm-frame CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const scratch = createSandDevilsScratch();
    const coldCount = packSandDevilsInto(ring, 2000, 0, dryBasinSampler, scratch);
    expect(coldCount).toBeGreaterThan(15);

    let step = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          packSandDevilsInto(ring, 2000 + (step++ & 15) * 2, 8, dryBasinSampler, scratch);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 2 },
    );

    const perFrameMs = m.normalisedMs / 100;
    // Real warm-frame budget: < 0.05 ms/frame; 10x Rule-9 CI cap = 0.50 ms/frame.
    console.info(
      `[sand-devils-wasm] warm pack per-frame normalised=${perFrameMs.toFixed(5)} ms (batch=${m.normalisedMs.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}, anchors=${scratch.anchorCount})`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
