import { readFileSync } from 'node:fs';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSeededThermalPool,
  generateSeededThermalPlumesInto,
  MAX_THERMAL_PLUMES,
  type MutableThermalPlumeSlot,
  type PackThermalPlumesOptions,
  packThermalPlumesInto,
  THERMAL_PLUMES_STORAGE_FLOATS,
  THERMAL_PLUMES_UNIFORM_FLOATS,
  type ThermalPlumeRenderInput,
} from '../plumes.ts';
import { PLUMES_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodePlumesWasmB64,
  getPlumesWasmRuntime,
  isPlumesWasmActive,
  setForcePlumesTsFallback,
} from './runtime.ts';

function clonePool(pool: readonly MutableThermalPlumeSlot[], count: number) {
  return pool.slice(0, count).map((s) => ({
    ts0: s.pos.ts0,
    s: s.pos.s,
    u: s.pos.u,
    h: s.pos.h,
    radiusM: s.radiusM,
    heightM: s.heightM,
    peakLiftMps: s.peakLiftMps,
    kind: s.kind,
    phaseOffset: s.phaseOffset,
  }));
}

function compareSeededParity(
  ring: Readonly<RingSpec> | null | undefined,
  viewPos: Readonly<RingPos> | null | undefined,
  capacity = 8,
): number {
  const wasmPool = createSeededThermalPool(capacity);
  const tsPool = createSeededThermalPool(capacity);

  setForcePlumesTsFallback(false);
  const wasmCount = generateSeededThermalPlumesInto(ring, viewPos, wasmPool);

  setForcePlumesTsFallback(true);
  const tsCount = generateSeededThermalPlumesInto(ring, viewPos, tsPool);
  setForcePlumesTsFallback(false);

  expect(wasmCount).toBe(tsCount);
  expect(clonePool(wasmPool, wasmCount)).toEqual(clonePool(tsPool, tsCount));
  for (let i = 0; i < wasmCount; i++) {
    const w = wasmPool[i];
    const t = tsPool[i];
    expect(w && t).toBeTruthy();
    if (!w || !t) continue;
    expect(Object.is(w.pos.s, t.pos.s)).toBe(true);
    expect(Object.is(w.pos.u, t.pos.u)).toBe(true);
    expect(Object.is(w.pos.h, t.pos.h)).toBe(true);
    expect(Object.is(w.radiusM, t.radiusM)).toBe(true);
    expect(Object.is(w.heightM, t.heightM)).toBe(true);
    expect(Object.is(w.peakLiftMps, t.peakLiftMps)).toBe(true);
    expect(Object.is(w.phaseOffset, t.phaseOffset)).toBe(true);
  }
  return wasmCount;
}

function comparePackParity(
  plumes: readonly ThermalPlumeRenderInput[],
  viewPos: Readonly<RingPos>,
  circumferenceM: number,
  airDensity: number,
  timeS: number,
  yaw: number,
  pitch: number,
  reducedMotion: boolean,
  opts?: PackThermalPlumesOptions,
): number {
  const sentinelU = 999.25;
  const sentinelS = -777.5;
  const uWasm = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS).fill(sentinelU);
  const sWasm = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS).fill(sentinelS);
  const uTs = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS).fill(sentinelU);
  const sTs = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS).fill(sentinelS);

  setForcePlumesTsFallback(false);
  const wasmInst = packThermalPlumesInto(
    uWasm,
    sWasm,
    plumes,
    viewPos,
    circumferenceM,
    airDensity,
    timeS,
    yaw,
    pitch,
    reducedMotion,
    opts,
  );

  setForcePlumesTsFallback(true);
  const tsInst = packThermalPlumesInto(
    uTs,
    sTs,
    plumes,
    viewPos,
    circumferenceM,
    airDensity,
    timeS,
    yaw,
    pitch,
    reducedMotion,
    opts,
  );
  setForcePlumesTsFallback(false);

  expect(wasmInst).toBe(tsInst);
  for (let i = 0; i < uWasm.length; i++) {
    const w = uWasm[i] ?? 0;
    const t = uTs[i] ?? 0;
    expect(Math.abs(w - t)).toBeLessThanOrEqual(1e-6);
    if (t === 0) expect(Object.is(w, t)).toBe(true);
  }
  for (let i = 0; i < sWasm.length; i++) {
    const w = sWasm[i] ?? 0;
    const t = sTs[i] ?? 0;
    expect(Math.abs(w - t)).toBeLessThanOrEqual(1e-6);
    if (t === 0) expect(Object.is(w, t)).toBe(true);
  }
  return wasmInst;
}

describe('thermal-plumes WASM kernel', () => {
  afterEach(() => {
    setForcePlumesTsFallback(false);
  });

  it('validates committed zero-import <= 4096 B binary & matches base64 without atob', () => {
    const wasmPath = new URL('./plumes-kernel.wasm', import.meta.url);
    const diskBytes = new Uint8Array(readFileSync(wasmPath));
    expect(diskBytes.byteLength).toBeGreaterThan(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const origAtob = globalThis.atob;
    try {
      (globalThis as unknown as { atob: unknown }).atob = undefined;
      const decoded = decodePlumesWasmB64(PLUMES_KERNEL_WASM_B64);
      expect(decoded).toEqual(diskBytes);
    } finally {
      (globalThis as unknown as { atob: unknown }).atob = origAtob;
    }

    const rt = getPlumesWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);
    expect(isPlumesWasmActive()).toBe(true);
  });

  it('automatically falls back to pure TS when WebAssembly is unavailable', async () => {
    const ring = ringSpecFromName('thermal-fallback', presets.small).spec;
    const viewPos: RingPos = { ts0: 4, s: 21.5, u: 310, h: 120 };

    const refPool = createSeededThermalPool();
    const refCount = generateSeededThermalPlumesInto(ring, viewPos, refPool);
    const refU = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const refS = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);
    const refInst = packThermalPlumesInto(
      refU,
      refS,
      refPool.slice(0, refCount),
      viewPos,
      ring.circumferenceM,
      ring.atmosphere.density,
      14.25,
      0.85,
      -0.22,
      false,
      { sunVisScale: 0.88, seededAmbient: true },
    );
    expect(refCount).toBeGreaterThan(0);
    expect(refInst).toBeGreaterThan(0);

    const origWasm = globalThis.WebAssembly;
    try {
      (globalThis as unknown as { WebAssembly: unknown }).WebAssembly = undefined;
      vi.resetModules();
      const rtMod = await import('./runtime.ts');
      const plumesMod = await import('../plumes.ts');
      expect(rtMod.isPlumesWasmActive()).toBe(false);

      const fbPool = plumesMod.createSeededThermalPool();
      const fbCount = plumesMod.generateSeededThermalPlumesInto(ring, viewPos, fbPool);
      expect(fbCount).toBe(refCount);
      expect(clonePool(fbPool, fbCount)).toEqual(clonePool(refPool, refCount));

      const fbU = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
      const fbS = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);
      const fbInst = plumesMod.packThermalPlumesInto(
        fbU,
        fbS,
        fbPool.slice(0, fbCount),
        viewPos,
        ring.circumferenceM,
        ring.atmosphere.density,
        14.25,
        0.85,
        -0.22,
        false,
        { sunVisScale: 0.88, seededAmbient: true },
      );
      expect(fbInst).toBe(refInst);
      for (let i = 0; i < refU.length; i++) {
        expect(Math.abs((fbU[i] ?? 0) - (refU[i] ?? 0))).toBeLessThanOrEqual(1e-6);
      }
      for (let i = 0; i < refS.length; i++) {
        expect(Math.abs((fbS[i] ?? 0) - (refS[i] ?? 0))).toBeLessThanOrEqual(1e-6);
      }
    } finally {
      (globalThis as unknown as { WebAssembly: unknown }).WebAssembly = origWasm;
      vi.resetModules();
    }
  });

  it('matches pure TS bit-for-bit for generateSeededThermalPlumesInto across presets, seams, caps, and edge inputs', () => {
    const small = ringSpecFromName('thermal-small', presets.small).spec;
    const great = ringSpecFromName('thermal-great', presets.great).spec;
    const island = ringSpecFromName('thermal-island', cylinderPresets.islandThree).spec;
    const banded = ringSpecFromName('thermal-banded', cylinderPresets.islandThreeBanded).spec;

    // Standard, wrap seam (s ≈ 0 and s ≈ C - 6), rim cascade, and O'Neill cylinder presets.
    expect(compareSeededParity(small, { ts0: 0, s: 10, u: 0, h: 100 })).toBeGreaterThan(0);
    expect(
      compareSeededParity(small, {
        ts0: Math.floor(small.circumferenceM / 64) - 1,
        s: 58,
        u: small.widthM * 0.42,
        h: 80,
      }),
    ).toBeGreaterThan(0);
    expect(
      compareSeededParity(great, { ts0: 1_234_567, s: 33.25, u: -420, h: 250 }),
    ).toBeGreaterThan(0);
    expect(compareSeededParity(island, { ts0: 12, s: 4, u: 0, h: 50 })).toBeGreaterThan(0);
    expect(compareSeededParity(banded, { ts0: 0, s: 2, u: 600, h: 50 })).toBeGreaterThan(0);

    // Small O'Neill cap height limits (radiusM = 150 -> cap 80 m; radiusM = 400 -> cap 140 m).
    const smallCap: RingSpec = { ...island, ends: 'caps', radiusM: 150 };
    const midCap: RingSpec = { ...island, ends: 'caps', radiusM: 400 };
    expect(compareSeededParity(smallCap, { ts0: 3, s: 12, u: 0, h: 20 })).toBeGreaterThan(0);
    expect(compareSeededParity(midCap, { ts0: 3, s: 12, u: 0, h: 20 })).toBeGreaterThan(0);

    // Large viewPos.u exercising trap-free ToInt32 (> 2^31) wrapping + smaller pool capacity.
    compareSeededParity({ ...small, widthM: Number.NaN }, { ts0: 10, s: 5, u: 1e12, h: 100 }, 3);

    // Degenerate / negative-zero / non-finite / vacuum / tiny circumference inputs.
    compareSeededParity(small, { ts0: -0, s: -0, u: -0, h: -0 });
    expect(compareSeededParity(small, { ts0: Number.NaN, s: 0, u: 0, h: 0 })).toBe(0);
    expect(
      compareSeededParity(
        { ...small, atmosphere: { ...small.atmosphere, density: 0.001 } },
        { ts0: 0, s: 0, u: 0, h: 0 },
      ),
    ).toBe(0);
    expect(
      compareSeededParity({ ...small, circumferenceM: 80 }, { ts0: 0, s: 0, u: 0, h: 0 }),
    ).toBe(0);
    compareSeededParity(
      { ...small, seed: undefined as unknown as bigint },
      { ts0: 2, s: 15, u: 0, h: 50 },
    );
  });

  it('matches pure TS for packThermalPlumesInto across seam wraps, kinds, invalid entries, reducedMotion, and trig fallback', () => {
    const small = ringSpecFromName('pack-small', presets.small).spec;
    const great = ringSpecFromName('pack-great', presets.great).spec;
    const C = small.circumferenceM;
    const viewNearSeam: RingPos = { ts0: 0, s: 8, u: -20, h: 90 };

    const mixedPlumes: ThermalPlumeRenderInput[] = [
      // Valid across seam (wrapped behind s=0)
      {
        pos: { ts0: Math.floor(C / 64) - 1, s: 44, u: 10, h: 50 },
        radiusM: 32,
        heightM: 280,
        peakLiftMps: 5.2,
        kind: 'spire',
      },
      // Invalid entry (non-finite pos) — must preserve original index for later phaseOffset!
      {
        pos: { ts0: Number.NaN, s: 10, u: 0, h: 0 },
        radiusM: 25,
        heightM: 200,
        peakLiftMps: 4,
        kind: 'waterfall',
      },
      // Weak lift skipped
      {
        pos: { ts0: 1, s: 20, u: 40, h: 10 },
        radiusM: 25,
        heightM: 200,
        peakLiftMps: 0.05,
        kind: 'cascade',
      },
      // Valid waterfall with implicit phaseOffset (uses i = 3!)
      {
        pos: { ts0: 2, s: 15, u: -20, h: 90 },
        radiusM: 2,
        heightM: 4000,
        peakLiftMps: 25,
        kind: 'waterfall',
      },
      // Valid cascade with -0 / NaN phaseOffset
      {
        pos: { ts0: 0, s: 8, u: -20, h: 90 },
        radiusM: Number.NaN,
        heightM: Number.POSITIVE_INFINITY,
        peakLiftMps: 3.1,
        kind: 'cascade',
        phaseOffset: Number.NaN,
      },
      // Valid terminator + unknown kind fallback
      {
        pos: { ts0: 5, s: 12.5, u: 250, h: -15 },
        radiusM: 45,
        heightM: 310,
        peakLiftMps: 6.4,
        kind: 'terminator',
        phaseOffset: -0,
      },
      {
        pos: { ts0: 3, s: 2, u: -180, h: 30 },
        radiusM: 24,
        heightM: 190,
        peakLiftMps: 2.2,
        kind: '__proto__' as unknown as ThermalPlumeRenderInput['kind'],
        phaseOffset: 0.77,
      },
      // Distance-culled (> farFade + 300)
      {
        pos: { ts0: 150, s: 0, u: 0, h: 0 },
        radiusM: 30,
        heightM: 250,
        peakLiftMps: 5,
        kind: 'spire',
      },
    ];

    expect(
      comparePackParity(mixedPlumes, viewNearSeam, C, 1.2, 42.5, 1.15, -0.35, false, {
        sunVisScale: 0.9,
        nearFadeStartM: 15,
        farFadeEndM: 4500,
        seededAmbient: true,
      }),
    ).toBeGreaterThan(0);

    // reducedMotion = true produces exact 0-byte identical buffers across different timeS values.
    const uRmA = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const sRmA = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);
    const uRmB = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const sRmB = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);
    const rmInstA = packThermalPlumesInto(
      uRmA,
      sRmA,
      mixedPlumes,
      viewNearSeam,
      C,
      1.2,
      1.25,
      0.7,
      0.1,
      true,
    );
    const rmInstB = packThermalPlumesInto(
      uRmB,
      sRmB,
      mixedPlumes,
      viewNearSeam,
      C,
      1.2,
      9876.5,
      0.7,
      0.1,
      true,
    );
    expect(rmInstA).toBe(rmInstB);
    expect(new Uint8Array(uRmA.buffer)).toEqual(new Uint8Array(uRmB.buffer));
    expect(new Uint8Array(sRmA.buffer)).toEqual(new Uint8Array(sRmB.buffer));
    comparePackParity(mixedPlumes, viewNearSeam, C, 1.2, 123.4, 0.7, 0.1, true);

    // Great-ring precision + extreme yaw/pitch fallback (>= 1e9) + non-finite yaw/pitch/timeS + -0.
    const greatView: RingPos = { ts0: 10_000_000, s: 14.5, u: 120, h: 80 };
    const greatPlumes: ThermalPlumeRenderInput[] = [
      {
        pos: { ts0: 10_000_006, s: 41.25, u: 260, h: 120 },
        radiusM: 34,
        heightM: 310,
        peakLiftMps: 4.8,
        kind: 'spire',
      },
    ];
    expect(
      comparePackParity(greatPlumes, greatView, great.circumferenceM, 1.0, 9.5, 1e12, -1e12, false),
    ).toBe(16);
    expect(
      comparePackParity(
        greatPlumes,
        greatView,
        great.circumferenceM,
        1.0,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        -0,
        false,
      ),
    ).toBe(16);

    // Vacuum, night, maxCount = 0, and maxCount = 2 checks (sentinel untouched when 0).
    expect(comparePackParity(mixedPlumes, viewNearSeam, C, 0.002, 10, 0, 0, false)).toBe(0);
    expect(
      comparePackParity(mixedPlumes, viewNearSeam, C, 1.0, 10, 0, 0, false, { sunVisScale: 0.1 }),
    ).toBe(0);
    expect(
      comparePackParity(mixedPlumes, viewNearSeam, C, 1.0, 10, 0, 0, false, { maxCount: 0 }),
    ).toBe(0);
    expect(
      comparePackParity(mixedPlumes, viewNearSeam, C, 1.0, 10, 0, 0, false, { maxCount: 4 }),
    ).toBeGreaterThan(0);

    // Full capacity (MAX_THERMAL_PLUMES = 12) check.
    const twelve: ThermalPlumeRenderInput[] = Array.from(
      { length: MAX_THERMAL_PLUMES + 3 },
      (_, i) => ({
        pos: { ts0: i, s: 10 + i, u: (i - 6) * 80, h: 40 },
        radiusM: 20 + i * 2,
        heightM: 180 + i * 10,
        peakLiftMps: 3 + i * 0.4,
        kind: (['spire', 'waterfall', 'cascade', 'terminator'] as const)[i % 4] ?? 'spire',
      }),
    );
    expect(comparePackParity(twelve, viewNearSeam, C, 1.1, 33.3, -2.1, 0.45, false)).toBe(
      MAX_THERMAL_PLUMES * 16,
    );
  });

  it('meets Rule-9 perfkit budgets for seeded generation and GPU packing', async () => {
    const ring = ringSpecFromName('thermal-bench', presets.small).spec;
    const pool = createSeededThermalPool();
    const viewPos: RingPos = { ts0: 12, s: 18.5, u: 210, h: 120 };
    const uOut = new Float32Array(THERMAL_PLUMES_UNIFORM_FLOATS);
    const sOut = new Float32Array(THERMAL_PLUMES_STORAGE_FLOATS);

    // Seed 8 active plumes for pack benchmark.
    const activeCount = generateSeededThermalPlumesInto(ring, viewPos, pool);
    const packInput = pool.slice(0, activeCount);
    expect(activeCount).toBeGreaterThan(0);

    const benchOpts = { rounds: 7, warmups: 3, pauseMs: 10 };

    setForcePlumesTsFallback(false);
    const genWasm = await measureBudget(() => {
      let sum = 0;
      for (let i = 0; i < 200; i++) {
        sum += generateSeededThermalPlumesInto(ring, viewPos, pool);
      }
      return sum;
    }, benchOpts);
    const packWasm = await measureBudget(() => {
      let sum = 0;
      for (let i = 0; i < 400; i++) {
        sum += packThermalPlumesInto(
          uOut,
          sOut,
          packInput,
          viewPos,
          ring.circumferenceM,
          ring.atmosphere.density,
          i * 0.016,
          0.4 + i * 0.001,
          -0.15,
          false,
          { sunVisScale: 0.92, seededAmbient: true },
        );
      }
      return sum;
    }, benchOpts);

    setForcePlumesTsFallback(true);
    const genTs = await measureBudget(() => {
      let sum = 0;
      for (let i = 0; i < 200; i++) {
        sum += generateSeededThermalPlumesInto(ring, viewPos, pool);
      }
      return sum;
    }, benchOpts);
    const packTs = await measureBudget(() => {
      let sum = 0;
      for (let i = 0; i < 400; i++) {
        sum += packThermalPlumesInto(
          uOut,
          sOut,
          packInput,
          viewPos,
          ring.circumferenceM,
          ring.atmosphere.density,
          i * 0.016,
          0.4 + i * 0.001,
          -0.15,
          false,
          { sunVisScale: 0.92, seededAmbient: true },
        );
      }
      return sum;
    }, benchOpts);
    setForcePlumesTsFallback(false);

    console.info(
      `[thermal-plumes wasm perf] seededGen(200x): wasm=${genWasm.ms.toFixed(4)}ms (norm=${genWasm.normalisedMs.toFixed(4)}ms) ts=${genTs.ms.toFixed(4)}ms (norm=${genTs.normalisedMs.toFixed(4)}ms) | pack(400x): wasm=${packWasm.ms.toFixed(4)}ms (norm=${packWasm.normalisedMs.toFixed(4)}ms) ts=${packTs.ms.toFixed(4)}ms (norm=${packTs.normalisedMs.toFixed(4)}ms) [factor=${genWasm.runnerFactor.toFixed(2)}]`,
    );

    // Rule-9: real budget is 0.5 ms per 200x seeded generation batch; CI asserts at 10x (5.0 ms).
    expect(genWasm.normalisedMs).toBeLessThan(5.0);
    // Rule-9: real budget is 0.5 ms per 400x GPU packing batch; CI asserts at 10x (5.0 ms).
    expect(packWasm.normalisedMs).toBeLessThan(5.0);
  });
});
