// Contract, 0-ULP bit-exact parity, fallback, and Rule-9 budget tests for
// `volcanic-embers` WAT/WASM placement kernel (`packages/render/src/volcanic-embers/wasm/`, #736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createVolcanicEmbersScratch,
  packVolcanicEmbersInto,
  packVolcanicEmbersIntoTs,
  VOLCANIC_EMBERS_INSTANCE_FLOATS,
  VOLCANIC_EMBERS_UNIFORM_FLOATS,
  type VolcanicEmbersHeightSampler,
  type VolcanicEmbersPackResult,
  type VolcanicEmbersViewInput,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { VOLCANIC_EMBERS_KERNEL_WASM_B64, VOLCANIC_EMBERS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  getVolcanicEmbersWasmBytes,
  isVolcanicEmbersWasmSupported,
  resetVolcanicEmbersWasmForTests,
  setVolcanicEmbersWasmEnabledForTests,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'volcanic-embers-kernel.wasm');
const buildScriptPath = join(wasmDir, 'build.ts');

const calderaSampler: VolcanicEmbersHeightSampler = (_ring, ts0, sOff, uM) => {
  const ws = ts0 * TILE_BASE_M + sOff;
  return 185 + 65 * Math.sin(ws * 0.045) * Math.cos(uM * 0.045);
};

function makeResult(): VolcanicEmbersPackResult {
  return {
    skip: true,
    reason: 'uninitialized',
    emberCount: 0,
    glowGain: 0,
    cacheHit: false,
    probes: 0,
  };
}

function makeView(overrides: Partial<VolcanicEmbersViewInput> = {}): VolcanicEmbersViewInput {
  return {
    ts0: 0,
    s: 1200,
    u: 0,
    h: 220,
    yaw: 0.3,
    pitch: 0.08,
    fovRad: (60 * Math.PI) / 180,
    ...overrides,
  };
}

function assertUint32BitEqual(
  actual: Float32Array,
  expected: Float32Array,
  floatCount: number,
): void {
  const aBits = new Uint32Array(actual.buffer, actual.byteOffset, floatCount);
  const eBits = new Uint32Array(expected.buffer, expected.byteOffset, floatCount);
  expect(aBits).toEqual(eBits);
}

describe('volcanic-embers WAT/WASM kernel (#736)', () => {
  afterEach(() => {
    setVolcanicEmbersWasmEnabledForTests(true);
    resetVolcanicEmbersWasmForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('compiles synchronously <= 4,096 B with zero imports, matches .wasm on disk, and decodes without atob', () => {
    const bytes = getVolcanicEmbersWasmBytes();
    expect(bytes.byteLength).toBe(VOLCANIC_EMBERS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(
      expect.arrayContaining(['mem', 'packEmbers']),
    );

    const onDisk = readFileSync(wasmPath);
    const decoded = Buffer.from(VOLCANIC_EMBERS_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(decoded, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);
    expect(isVolcanicEmbersWasmSupported()).toBe(true);

    // Pure-JS B64_LUT works without global atob.
    resetVolcanicEmbersWasmForTests();
    vi.stubGlobal('atob', undefined);
    expect(isVolcanicEmbersWasmSupported()).toBe(true);
    expect(Buffer.compare(Buffer.from(getVolcanicEmbersWasmBytes()), onDisk)).toBe(0);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [buildScriptPath, '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WASM is disabled, undefined, or CSP-blocked', () => {
    const calderaRing: RingSpec = { ...debugRing(), generator: 'volcanic-caldera-v1' };
    const view = makeView();
    const override = { sunDir: [0.99, 0, -0.15] as const, sunVisible: 0 };

    const scratchRef = createVolcanicEmbersScratch();
    const resRef = makeResult();
    packVolcanicEmbersIntoTs(
      scratchRef,
      calderaRing,
      view,
      12,
      false,
      calderaSampler,
      override,
      resRef,
    );

    // 1. Disabled via test toggle.
    setVolcanicEmbersWasmEnabledForTests(false);
    expect(isVolcanicEmbersWasmSupported()).toBe(false);
    const sDisabled = createVolcanicEmbersScratch();
    const rDisabled = makeResult();
    packVolcanicEmbersInto(
      sDisabled,
      calderaRing,
      view,
      12,
      false,
      calderaSampler,
      override,
      rDisabled,
    );
    expect(rDisabled).toEqual(resRef);
    assertUint32BitEqual(
      sDisabled.instances,
      scratchRef.instances,
      resRef.emberCount * VOLCANIC_EMBERS_INSTANCE_FLOATS,
    );

    // 2. WebAssembly = undefined.
    setVolcanicEmbersWasmEnabledForTests(true);
    resetVolcanicEmbersWasmForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isVolcanicEmbersWasmSupported()).toBe(false);
    const sUndef = createVolcanicEmbersScratch();
    const rUndef = makeResult();
    packVolcanicEmbersInto(sUndef, calderaRing, view, 12, false, calderaSampler, override, rUndef);
    expect(rUndef).toEqual(resRef);
    assertUint32BitEqual(
      sUndef.instances,
      scratchRef.instances,
      resRef.emberCount * VOLCANIC_EMBERS_INSTANCE_FLOATS,
    );

    // 3. Throwing WebAssembly.Module (workerd/CSP).
    resetVolcanicEmbersWasmForTests();
    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    expect(isVolcanicEmbersWasmSupported()).toBe(false);
    const sCsp = createVolcanicEmbersScratch();
    const rCsp = makeResult();
    packVolcanicEmbersInto(sCsp, calderaRing, view, 12, false, calderaSampler, override, rCsp);
    expect(rCsp).toEqual(resRef);
    assertUint32BitEqual(
      sCsp.instances,
      scratchRef.instances,
      resRef.emberCount * VOLCANIC_EMBERS_INSTANCE_FLOATS,
    );
  });

  it('maintains 0-ULP Uint32Array parity across caldera, seam wraps, unclosed rings, O’Neill Option B, and dual-scratch switching', () => {
    const base = debugRing();
    const calderaRing: RingSpec = { ...base, generator: 'volcanic-caldera-v1' };
    const seamSmallRing: RingSpec = {
      ...base,
      generator: 'volcanic-caldera-v1',
      circumferenceM: 20480,
      radiusM: 3260,
      widthM: 8000,
    };
    const oneillEven: RingSpec = { ...seamSmallRing, ends: 'caps', bands: 6 };
    const oneillOdd: RingSpec = { ...seamSmallRing, ends: 'caps', bands: 3 };
    const unclosedRing: RingSpec = { ...calderaRing, circumferenceM: 0 };

    const sWasmA = createVolcanicEmbersScratch();
    const sWasmB = createVolcanicEmbersScratch();
    const sTsA = createVolcanicEmbersScratch();
    const sTsB = createVolcanicEmbersScratch();
    const rW = makeResult();
    const rT = makeResult();
    const override = { sunDir: [0.99, 0, -0.12] as const, sunVisible: 0 };

    const cases: Array<[boolean, RingSpec, VolcanicEmbersViewInput, number, boolean]> = [
      // [useA, ring, view, timeS, reducedMotion]
      [true, calderaRing, makeView({ s: 1200, u: 0 }), 12.0, false],
      [true, calderaRing, makeView({ s: 1218, u: 12, yaw: 1.4 }), 14.5, false],
      [false, oneillEven, makeView({ s: oneillEven.circumferenceM / 12, u: 24 }), 22.0, false],
      [true, calderaRing, makeView({ s: 1225, u: -15, yaw: -0.9 }), 30.0, true],
      [false, oneillOdd, makeView({ s: oneillOdd.circumferenceM / 6, u: -40 }), 35.0, false],
      // Seam wrap near s = 0 and s = circ - 18 across 20,480 m circumference:
      [true, seamSmallRing, makeView({ ts0: 319, s: 46, u: 10 }), 40.0, false],
      [true, seamSmallRing, makeView({ ts0: 0, s: 18, u: 10 }), 42.0, false],
      [false, seamSmallRing, makeView({ ts0: 0, s: 20475, u: -8 }), 45.0, false],
      // Zero circumference edge case (non-wrapped deltaS):
      [true, unclosedRing, makeView({ ts0: 0, s: 1200, u: 0 }), 50.0, false],
      // Far offset pruning instances near +-448 m range boundary:
      [true, calderaRing, makeView({ ts0: 0, s: 1580, u: 350 }), 60.0, false],
    ];

    for (const [useA, ring, view, timeS, rm] of cases) {
      const sw = useA ? sWasmA : sWasmB;
      const st = useA ? sTsA : sTsB;
      packVolcanicEmbersInto(sw, ring, view, timeS, rm, calderaSampler, override, rW);
      packVolcanicEmbersIntoTs(st, ring, view, timeS, rm, calderaSampler, override, rT);

      expect(rW).toEqual(rT);
      assertUint32BitEqual(sw.uniforms, st.uniforms, VOLCANIC_EMBERS_UNIFORM_FLOATS);
      if (!rW.skip && rW.emberCount > 0) {
        assertUint32BitEqual(
          sw.instances,
          st.instances,
          rW.emberCount * VOLCANIC_EMBERS_INSTANCE_FLOATS,
        );
      }
    }
  });

  it('meets Rule-9 constant 10x warm-frame CPU budget via measureBudget', async () => {
    const calderaRing: RingSpec = { ...debugRing(), generator: 'volcanic-caldera-v1' };
    const scratch = createVolcanicEmbersScratch();
    const res = makeResult();
    const override = { sunDir: [0.99, 0, -0.15] as const, sunVisible: 0 };
    const view = makeView({ s: 1200, u: 0 });

    // Populate vent cache once, then sweep within the cached cell on warm frames.
    packVolcanicEmbersInto(scratch, calderaRing, view, 10, false, calderaSampler, override, res);
    expect(res.skip).toBe(false);
    expect(res.emberCount).toBeGreaterThan(140);

    let tick = 0;
    const warmView = makeView({ s: 1200, u: 0 });
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          warmView.s = 1200 + (tick++ & 15) * 0.25;
          packVolcanicEmbersInto(
            scratch,
            calderaRing,
            warmView,
            10 + tick * 0.016,
            false,
            calderaSampler,
            override,
            res,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 2 },
    );

    const perFrameMs = m.normalisedMs / 100;
    // Real warm-frame budget: < 0.08 ms/frame; 10x Rule-9 CI cap = 0.80 ms/frame.
    console.info(
      `[volcanic-embers-wasm] warm pack per-frame normalised=${perFrameMs.toFixed(5)} ms (batch=${m.normalisedMs.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}, embers=${res.emberCount})`,
    );
    expect(perFrameMs).toBeLessThan(0.8);
  });
});
