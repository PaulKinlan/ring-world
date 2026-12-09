// Differential 0-ULP parity, pure-TS fallback, and Rule-9 measureBudget verification
// for `lenticular-caps-kernel.wasm` (#736, #2823).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type FrameContext, floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  createLenticularCapsScratch,
  LENTICULAR_CAPS_INSTANCE_FLOATS,
  LENTICULAR_CAPS_UNIFORM_FLOATS,
  type LenticularCapsDebugOverride,
  type LenticularCapsPackResult,
  type LenticularCapsScratch,
  type LenticularCapsSkipReason,
  type LenticularHeightSampler,
  packLenticularCapsInto,
  packLenticularCapsIntoTs,
} from '../placement.ts';
import { resolveWat2Wasm } from './build.ts';
import { LENTICULAR_CAPS_KERNEL_WASM_B64, LENTICULAR_CAPS_KERNEL_WASM_BYTES } from './bytes.ts';
import {
  decodeLenticularCapsWasmBase64,
  getLenticularCapsWasmBytes,
  getLenticularCapsWasmRuntime,
  resetLenticularCapsWasmCacheForTests,
  setForceLenticularCapsWasmFallback,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function makeView(overrides: Partial<FrameContext['view']> = {}): FrameContext['view'] {
  return {
    tick: 1,
    tickTimeMs: 16.6,
    timeS: 12.0,
    ts0: 0,
    s: 1200,
    u: 0,
    h: 550,
    prevTs0: 0,
    prevS: 1200,
    prevU: 0,
    prevH: 550,
    yaw: 0,
    pitch: 0.08,
    fovRad: (60 * Math.PI) / 180,
    lookConsumedX: 0,
    lookConsumedY: 0,
    mode: 1,
    ...overrides,
  };
}

function makeResult(): LenticularCapsPackResult {
  return {
    skip: true,
    reason: 'uninitialized' as LenticularCapsSkipReason,
    peakCount: 0,
    tierCount: 0,
    cacheHit: false,
    probes: 0,
  };
}

const alpinePeaksSampler: LenticularHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ls = floorMod(ws, 640) - 320;
  const lu = floorMod(uM + 320, 640) - 320;
  const r2 = ls * ls + lu * lu;
  return 60 + 540 * Math.exp(-r2 / (2 * 140 * 140));
};

function expectU32Parity(
  a: Float32Array,
  b: Float32Array,
  floatCount: number,
  label: string,
): void {
  const aBits = new Uint32Array(a.buffer, a.byteOffset, floatCount);
  const bBits = new Uint32Array(b.buffer, b.byteOffset, floatCount);
  for (let i = 0; i < floatCount; i++) {
    expect(aBits[i], `${label} float[${i}]`).toBe(bBits[i]);
  }
}

function expectCapsBitExact(
  wasmScratch: LenticularCapsScratch,
  tsScratch: LenticularCapsScratch,
  ring: Readonly<RingSpec> | null | undefined,
  view: FrameContext['view'],
  timeS: number,
  reducedMotion: boolean,
  sampler: LenticularHeightSampler | undefined,
  override: LenticularCapsDebugOverride | null,
  label: string,
): LenticularCapsPackResult {
  const wRes = packLenticularCapsInto(
    wasmScratch,
    ring,
    view,
    timeS,
    reducedMotion,
    sampler,
    override,
    makeResult(),
  );
  const tRes = packLenticularCapsIntoTs(
    tsScratch,
    ring,
    view,
    timeS,
    reducedMotion,
    sampler,
    override,
    makeResult(),
  );
  expect(wRes.skip, `${label} skip`).toBe(tRes.skip);
  expect(wRes.reason, `${label} reason`).toBe(tRes.reason);
  expect(wRes.peakCount, `${label} peakCount`).toBe(tRes.peakCount);
  expect(wRes.tierCount, `${label} tierCount`).toBe(tRes.tierCount);
  expect(wRes.cacheHit, `${label} cacheHit`).toBe(tRes.cacheHit);
  expect(wRes.probes, `${label} probes`).toBe(tRes.probes);
  if (!wRes.skip) {
    expectU32Parity(
      wasmScratch.instances,
      tsScratch.instances,
      wRes.tierCount * LENTICULAR_CAPS_INSTANCE_FLOATS,
      `${label} instances`,
    );
    expectU32Parity(
      wasmScratch.uniforms,
      tsScratch.uniforms,
      LENTICULAR_CAPS_UNIFORM_FLOATS,
      `${label} uniforms`,
    );
  }
  return wRes;
}

describe('lenticular-caps-kernel WAT/WASM module (#736, #2823)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setForceLenticularCapsWasmFallback(false);
    resetLenticularCapsWasmCacheForTests();
  });

  it('is <= 4,096 B, zero-import, static 1-page memory, atob-free decoded, and passes --check', () => {
    const bytes = getLenticularCapsWasmBytes();
    const diskBytes = readFileSync(join(wasmDir, 'lenticular-caps-kernel.wasm'));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBe(LENTICULAR_CAPS_KERNEL_WASM_BYTES);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(Buffer.compare(bytes, diskBytes)).toBe(0);
    expect(Buffer.compare(Buffer.from(LENTICULAR_CAPS_KERNEL_WASM_B64, 'base64'), diskBytes)).toBe(
      0,
    );

    vi.stubGlobal('atob', undefined);
    expect(
      Buffer.compare(decodeLenticularCapsWasmBase64(LENTICULAR_CAPS_KERNEL_WASM_B64), diskBytes),
    ).toBe(0);

    expect(WebAssembly.validate(bytes)).toBe(true);
    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('isWindowStrip');
    expect(exportNames).toContain('prepareCell');
    expect(exportNames).toContain('insertPeak');
    expect(exportNames).toContain('packTiers');

    const rt = getLenticularCapsWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65536);

    if (resolveWat2Wasm() !== null) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const ring = debugRing();
    const daySun = { sunDir: [0.4, 0.2, 0.88] as const, sunVisible: 1 };
    const wasmScratch = createLenticularCapsScratch();
    const wRes = packLenticularCapsInto(
      wasmScratch,
      ring,
      makeView(),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      makeResult(),
    );
    expect(wRes.skip).toBe(false);
    expect(wRes.tierCount).toBeGreaterThan(8);

    resetLenticularCapsWasmCacheForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getLenticularCapsWasmRuntime()).toBeNull();

    const fbScratch = createLenticularCapsScratch();
    const fbRes = packLenticularCapsInto(
      fbScratch,
      ring,
      makeView(),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      makeResult(),
    );
    expect(fbRes.tierCount).toBe(wRes.tierCount);
    expectU32Parity(
      fbScratch.instances,
      wasmScratch.instances,
      fbRes.tierCount * LENTICULAR_CAPS_INSTANCE_FLOATS,
      'no-wasm',
    );
  });

  it('matches pure-TS 0-ULP bit-for-bit across open rings, Great Ringworld seams, O’Neill bands, and multi-scratch', () => {
    const daySun = { sunDir: [0.4, 0.2, 0.88] as const, sunVisible: 1 };
    const wasmScratch = createLenticularCapsScratch();
    const tsScratch = createLenticularCapsScratch();
    const openRing = debugRing();

    for (const s of [
      0,
      -0,
      -200,
      openRing.circumferenceM - 200,
      openRing.circumferenceM + 80,
      1200,
    ]) {
      expectCapsBitExact(
        wasmScratch,
        tsScratch,
        openRing,
        makeView({ s }),
        12.0,
        false,
        alpinePeaksSampler,
        daySun,
        `open-s=${s}`,
      );
      expectCapsBitExact(
        wasmScratch,
        tsScratch,
        openRing,
        makeView({ s: s + 8 }),
        14.0,
        true,
        alpinePeaksSampler,
        null,
        `open-warm-rm-s=${s}`,
      );
    }

    const greatRing = ringSpecFromName('great-lenticular', presets.great).spec;
    for (const camS of [0, greatRing.circumferenceM - 300, -450]) {
      expectCapsBitExact(
        wasmScratch,
        tsScratch,
        greatRing,
        makeView({ s: camS }),
        18.0,
        false,
        alpinePeaksSampler,
        daySun,
        `great-${camS}`,
      );
      expectCapsBitExact(
        wasmScratch,
        tsScratch,
        greatRing,
        makeView({ s: camS + 12 }),
        18.5,
        false,
        alpinePeaksSampler,
        daySun,
        `great-warm-${camS}`,
      );
    }

    const cylBase: RingSpec = {
      ...openRing,
      ends: 'caps',
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    for (const bands of [0, 3, 4, 6]) {
      const cyl: RingSpec = { ...cylBase, bands };
      for (const s of [
        cyl.circumferenceM / 12,
        (3 * cyl.circumferenceM) / 12,
        cyl.circumferenceM - 20,
      ]) {
        expectCapsBitExact(
          wasmScratch,
          tsScratch,
          cyl,
          makeView({ s }),
          12.0,
          false,
          alpinePeaksSampler,
          daySun,
          `cyl-b${bands}-s${s.toFixed(1)}`,
        );
      }
    }

    // Multi-scratch alternating warm/cold sync + edge cases
    const altWasm = createLenticularCapsScratch();
    const altTs = createLenticularCapsScratch();
    expectCapsBitExact(
      altWasm,
      altTs,
      openRing,
      makeView({ s: 2560 }),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      'alt-cold',
    );
    expectCapsBitExact(
      wasmScratch,
      tsScratch,
      openRing,
      makeView({ s: 1200 }),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      'primary-cold',
    );
    expectCapsBitExact(
      altWasm,
      altTs,
      openRing,
      makeView({ s: 2575 }),
      13.0,
      false,
      alpinePeaksSampler,
      daySun,
      'alt-switch-warm',
    );

    expectCapsBitExact(
      wasmScratch,
      tsScratch,
      openRing,
      makeView({ s: Number.NaN, u: Number.NaN }),
      Number.NaN,
      false,
      () => Number.NaN,
      daySun,
      'nan-edge',
    );
    expectCapsBitExact(
      wasmScratch,
      tsScratch,
      { ...openRing, circumferenceM: 0 },
      makeView({ s: 100 }),
      10,
      false,
      alpinePeaksSampler,
      daySun,
      'zero-circ',
    );
  });

  it('meets Rule-9 10x CPU pack budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const daySun = { sunDir: [0.4, 0.2, 0.88] as const, sunVisible: 1 };
    const wWarmScratch = createLenticularCapsScratch();
    const tWarmScratch = createLenticularCapsScratch();
    const warmRes = makeResult();
    const warmView = makeView({ s: 1210 });

    packLenticularCapsInto(
      wWarmScratch,
      ring,
      makeView({ s: 1200 }),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      warmRes,
    );
    packLenticularCapsIntoTs(
      tWarmScratch,
      ring,
      makeView({ s: 1200 }),
      12.0,
      false,
      alpinePeaksSampler,
      daySun,
      warmRes,
    );

    const warmWasm = await measureBudget(
      () =>
        packLenticularCapsInto(
          wWarmScratch,
          ring,
          warmView,
          12.5,
          false,
          alpinePeaksSampler,
          daySun,
          warmRes,
        ),
      { rounds: 20, warmups: 5, pauseMs: 1 },
    );
    const warmTs = await measureBudget(
      () =>
        packLenticularCapsIntoTs(
          tWarmScratch,
          ring,
          warmView,
          12.5,
          false,
          alpinePeaksSampler,
          daySun,
          warmRes,
        ),
      { rounds: 20, warmups: 5, pauseMs: 1 },
    );

    const coldW = createLenticularCapsScratch();
    const coldT = createLenticularCapsScratch();
    let stepW = 0;
    const coldWasm = await measureBudget(
      () => {
        stepW += 1280;
        return packLenticularCapsInto(
          coldW,
          ring,
          makeView({ s: stepW }),
          12.5,
          false,
          alpinePeaksSampler,
          daySun,
          warmRes,
        );
      },
      { rounds: 8, warmups: 2 },
    );
    let stepT = 0;
    const coldTs = await measureBudget(
      () => {
        stepT += 1280;
        return packLenticularCapsIntoTs(
          coldT,
          ring,
          makeView({ s: stepT }),
          12.5,
          false,
          alpinePeaksSampler,
          daySun,
          warmRes,
        );
      },
      { rounds: 8, warmups: 2 },
    );

    console.log(
      `[lenticular-caps-wasm] warm: wasm=${warmWasm.ms.toFixed(4)} ms (norm=${warmWasm.normalisedMs.toFixed(4)} ms) vs ts=${warmTs.ms.toFixed(4)} ms; cold: wasm=${coldWasm.ms.toFixed(4)} ms (norm=${coldWasm.normalisedMs.toFixed(4)} ms) vs ts=${coldTs.ms.toFixed(4)} ms`,
    );

    // Real budgets: warm pack 0.25 ms -> Rule-9 10x cap 2.5 ms; cold rebuild 1.0 ms -> Rule-9 10x cap 10.0 ms.
    expect(warmWasm.normalisedMs).toBeLessThan(2.5);
    expect(coldWasm.normalisedMs).toBeLessThan(10.0);
  });
});
