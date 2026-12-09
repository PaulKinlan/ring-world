import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARCH_SUNBEAMS_FLOATS_PER_SHAFT,
  ARCH_SUNBEAMS_STORAGE_FLOATS,
  ARCH_SUNBEAMS_UNIFORM_FLOATS,
  MAX_SUNBEAM_SHAFTS,
  packSunbeamShaftsInto,
  packSunbeamShaftsIntoTs,
  packSunbeamShaftsSoAInto,
  type SunbeamLightingInput,
  type SunbeamShaftRenderInput,
  sunbeamPaletteToId,
} from '../sunbeams.ts';
import { SUNBEAMS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64,
  getSunbeamsKernel,
  MAX_SUNBEAMS_CHUNK_SHAFTS,
  MAX_SYNC_SUNBEAMS_WASM_BYTES,
  resetSunbeamsWasmForTest,
  SUNBEAMS_SHAFT_IN_STRIDE,
  SUNBEAMS_WASM_MEMORY_PAGES,
  setSunbeamsWasmDisabledForTest,
} from './runtime.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function expectBitExactF32(
  actual: Float32Array,
  expected: Float32Array,
  len = actual.length,
): void {
  for (let i = 0; i < len; i++) {
    expect(Object.is(actual[i], expected[i])).toBe(true);
  }
}

function packShaftsToSoA(shafts: readonly SunbeamShaftRenderInput[]): Float64Array {
  const out = new Float64Array(shafts.length * SUNBEAMS_SHAFT_IN_STRIDE);
  for (let i = 0; i < shafts.length; i++) {
    const item = shafts[i];
    const off = i * SUNBEAMS_SHAFT_IN_STRIDE;
    if (!item?.pos) {
      out[off] = Number.NaN;
      continue;
    }
    out[off] = item.pos.ts0;
    out[off + 1] = item.pos.s;
    out[off + 2] = item.pos.u;
    out[off + 3] = item.pos.h;
    out[off + 4] = item.radiusM;
    out[off + 5] = item.lengthM;
    out[off + 6] = item.intensity;
    out[off + 7] = sunbeamPaletteToId(item.palette);
    if (item.phaseOffset === undefined || item.phaseOffset === null) {
      out[off + 8] = 0;
      out[off + 9] = i;
    } else {
      out[off + 8] = item.phaseOffset;
      out[off + 9] = -1;
    }
  }
  return out;
}

describe('arch-sunbeams WASM kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetSunbeamsWasmForTest();
  });

  it('binary matches disk, stays <= 4,096 B, has 0 imports and fixed 2-page static memory', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const diskBytes = new Uint8Array(readFileSync(join(dir, 'sunbeams-kernel.wasm')));
    const decoded = decodeBase64(SUNBEAMS_KERNEL_WASM_B64);

    expect(decoded.byteLength).toBe(diskBytes.byteLength);
    expect(Buffer.compare(decoded, diskBytes)).toBe(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(MAX_SYNC_SUNBEAMS_WASM_BYTES);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const kernel = getSunbeamsKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(decoded.byteLength);
    expect(kernel?.exports.mem.buffer.byteLength).toBe(SUNBEAMS_WASM_MEMORY_PAGES * 65536);
  });

  it('falls back transparently to pure TS when WebAssembly is undefined', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    resetSunbeamsWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(getSunbeamsKernel()).toBeNull();

    const shafts: SunbeamShaftRenderInput[] = [
      {
        pos: { ts0: 0, s: 25, u: 10, h: 5 },
        radiusM: 50,
        lengthM: 700,
        intensity: 0.9,
        palette: 'amber-gold',
      },
      {
        pos: { ts0: 1, s: 12, u: -40, h: 15 },
        radiusM: 80,
        lengthM: 1200,
        intensity: 0.65,
        palette: 'zenith-crisp',
        phaseOffset: 0.3,
      },
    ];
    const viewPos: RingPos = { ts0: 0, s: 0, u: 0, h: 20 };
    const lighting: SunbeamLightingInput = {
      skyLight: 0.7,
      sunVisible: true,
      sunDirLocal: [0.25, -0.1, 0.92],
      penumbraFactor: 0.8,
    };

    const uFallback = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sFallback = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
    const uRef = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sRef = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);

    const resFallback = packSunbeamShaftsInto(
      uFallback,
      sFallback,
      shafts,
      spec,
      viewPos,
      lighting,
      42,
      false,
    );
    const resRef = packSunbeamShaftsIntoTs(uRef, sRef, shafts, spec, viewPos, lighting, 42, false);
    expect(resFallback).toEqual(resRef);
    expectBitExactF32(uFallback, uRef);
    expectBitExactF32(sFallback, sRef, resRef.instances * ARCH_SUNBEAMS_FLOATS_PER_SHAFT);
  });

  it('matches packSunbeamShaftsIntoTs across all ring/cylinder presets, seam wraps, and edge guards', () => {
    expect(getSunbeamsKernel()).not.toBeNull();
    const rng = mulberry32(0x13572468);
    const allSpecs: RingSpec[] = [
      ...Object.values(presets).map((p) => ringSpecFromName('amber-hollow', p).spec),
      ...Object.values(cylinderPresets).map((p) => ringSpecFromName('amber-hollow', p).spec),
    ];

    const uWasm = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sWasm = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
    const uSoa = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sSoa = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
    const uTs = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sTs = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);

    for (const rawSpec of allSpecs) {
      const spec: RingSpec = {
        ...rawSpec,
        atmosphere: { ...rawSpec.atmosphere, density: Math.max(0.5, rawSpec.atmosphere.density) },
      };
      const tiles = Math.round(spec.circumferenceM / 64);
      const viewPos: RingPos = { ts0: tiles - 1, s: 48, u: -15, h: 35 };

      const shafts: SunbeamShaftRenderInput[] = [
        // Wraps across s = 0 seam from tiles-1 -> 0
        {
          pos: { ts0: 0, s: 12.5, u: -15, h: -0 },
          radiusM: 42,
          lengthM: 800,
          intensity: 0.9,
          palette: 'amber-gold',
        },
        // Skipped null/invalid entries preserving subsequent origIdx phaseOffset
        null as never,
        {
          pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
          radiusM: 40,
          lengthM: 400,
          intensity: 1,
          palette: 'amber-gold',
        },
        // Too dim -> culled
        {
          pos: { ts0: 0, s: 10, u: 0, h: 0 },
          radiusM: 40,
          lengthM: 400,
          intensity: 0.02,
          palette: 'zenith-crisp',
        },
        // Far away (> 8500 m) -> culled
        {
          pos: { ts0: 200, s: 0, u: 0, h: 0 },
          radiusM: 40,
          lengthM: 400,
          intensity: 1.0,
          palette: 'zenith-crisp',
        },
        // Edge-clamped radius/length/intensity/phaseOffset with -0 & NaN
        {
          pos: { ts0: tiles - 2, s: -0, u: -15, h: 200 },
          radiusM: Number.NaN,
          lengthM: Number.POSITIVE_INFINITY,
          intensity: 5,
          palette: 'zenith-crisp',
          phaseOffset: Number.NaN,
        },
        {
          pos: { ts0: tiles - 1, s: 60, u: 500, h: 120 },
          radiusM: 900,
          lengthM: -10,
          intensity: 0.5,
          palette: 'unknown' as never,
          phaseOffset: -0,
        },
      ];
      for (let k = 0; k < 20; k++) {
        shafts.push({
          pos: {
            ts0: tiles - 1 + Math.floor((rng() - 0.5) * 40),
            s: rng() * 64,
            u: (rng() - 0.5) * 2000,
            h: (rng() - 0.5) * 400,
          },
          radiusM: 10 + rng() * 200,
          lengthM: 100 + rng() * 2000,
          intensity: rng() * 1.5,
          palette: k % 2 === 0 ? 'amber-gold' : 'zenith-crisp',
          ...(k % 3 === 0 ? { phaseOffset: rng() } : {}),
        });
      }

      const lighting: SunbeamLightingInput = {
        skyLight: 0.65,
        sunVisible: true,
        sunDirLocal: [0.3, -0.15, 0.05], // sz < 0.12 -> clamped to 0.12
        penumbraFactor: 0.85,
      };
      const soa = packShaftsToSoA(shafts);

      uWasm.fill(-99);
      sWasm.fill(-99);
      uSoa.fill(-99);
      sSoa.fill(-99);
      uTs.fill(-99);
      sTs.fill(-99);

      const resWasm = packSunbeamShaftsInto(
        uWasm,
        sWasm,
        shafts,
        spec,
        viewPos,
        lighting,
        -0,
        false,
      );
      const resSoa = packSunbeamShaftsSoAInto(
        uSoa,
        sSoa,
        soa,
        shafts.length,
        spec,
        viewPos,
        lighting,
        -0,
        false,
      );
      const resTs = packSunbeamShaftsIntoTs(uTs, sTs, shafts, spec, viewPos, lighting, -0, false);

      expect(resWasm).toEqual(resTs);
      expect(resSoa).toEqual(resTs);
      expect(resWasm.instances).toBeGreaterThan(0);
      expectBitExactF32(uWasm, uTs);
      expectBitExactF32(uSoa, uTs);
      expectBitExactF32(sWasm, sTs, resTs.instances * ARCH_SUNBEAMS_FLOATS_PER_SHAFT);
      expectBitExactF32(sSoa, sTs, resTs.instances * ARCH_SUNBEAMS_FLOATS_PER_SHAFT);
    }

    // Extreme decoupled circM / (2 * radiusM) > 1e6 triggers exact TS fallback cleanly.
    const decoupledSpec: RingSpec = {
      ...(allSpecs[0] as RingSpec),
      circumferenceM: 1e12,
      radiusM: 2000,
      atmosphere: { ...(allSpecs[0] as RingSpec).atmosphere, density: 1.0 },
      star: {
        ...(allSpecs[0] as RingSpec).star,
        colorRGB: [Number.NaN, 0.05, 5.0] as [number, number, number],
      },
    };
    const decoupledShafts: SunbeamShaftRenderInput[] = [
      {
        pos: { ts0: 0, s: 100, u: 0, h: 10 },
        radiusM: 40,
        lengthM: 500,
        intensity: 0.8,
        palette: 'amber-gold',
      },
    ];
    const decoupledLighting: SunbeamLightingInput = {
      skyLight: 0.8,
      sunVisible: true,
      sunDirLocal: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      penumbraFactor: Number.NaN,
    };
    const rW = packSunbeamShaftsInto(
      uWasm,
      sWasm,
      decoupledShafts,
      decoupledSpec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      decoupledLighting,
      Number.NaN,
      true,
    );
    const rT = packSunbeamShaftsIntoTs(
      uTs,
      sTs,
      decoupledShafts,
      decoupledSpec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      decoupledLighting,
      Number.NaN,
      true,
    );
    expect(rW).toEqual(rT);
    expectBitExactF32(uWasm, uTs);
    expectBitExactF32(sWasm, sTs, rT.instances * ARCH_SUNBEAMS_FLOATS_PER_SHAFT);
  });

  it('streams multi-chunk candidate pools (> 1,024 shafts) identically to TS', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const total = MAX_SUNBEAMS_CHUNK_SHAFTS + 96;
    const shafts: SunbeamShaftRenderInput[] = [];
    for (let i = 0; i < total; i++) {
      const visibleTail = i >= total - MAX_SUNBEAM_SHAFTS;
      shafts.push({
        pos: {
          ts0: visibleTail ? 0 : 10_000 + i,
          s: visibleTail ? (i - (total - MAX_SUNBEAM_SHAFTS)) * 12 : 0,
          u: visibleTail ? 20 : 50_000,
          h: 10,
        },
        radiusM: 35,
        lengthM: 600,
        intensity: 0.9,
        palette: i % 2 === 0 ? 'amber-gold' : 'zenith-crisp',
      });
    }
    const soa = packShaftsToSoA(shafts);
    const viewPos: RingPos = { ts0: 0, s: 0, u: 0, h: 20 };
    const lighting: SunbeamLightingInput = {
      skyLight: 0.75,
      sunVisible: true,
      sunDirLocal: [0.2, 0.1, 0.95],
      penumbraFactor: 0.9,
    };

    const uWasm = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sWasm = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
    const uSoa = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sSoa = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);
    const uTs = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sTs = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);

    const rWasm = packSunbeamShaftsInto(uWasm, sWasm, shafts, spec, viewPos, lighting, 15, false);
    const rSoa = packSunbeamShaftsSoAInto(
      uSoa,
      sSoa,
      soa,
      total,
      spec,
      viewPos,
      lighting,
      15,
      false,
    );
    const rTs = packSunbeamShaftsIntoTs(uTs, sTs, shafts, spec, viewPos, lighting, 15, false);

    expect(rWasm).toEqual({ instances: MAX_SUNBEAM_SHAFTS, reason: 'ok' });
    expect(rSoa).toEqual(rTs);
    expectBitExactF32(uWasm, uTs);
    expectBitExactF32(uSoa, uTs);
    expectBitExactF32(sWasm, sTs);
    expectBitExactF32(sSoa, sTs);
  });

  it('meets @arcward/perfkit wall-clock budgets for object-array and SoA shaft packing', async () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const candidateCount = 512;
    const shafts: SunbeamShaftRenderInput[] = [];
    for (let i = 0; i < candidateCount; i++) {
      const near = i >= candidateCount - MAX_SUNBEAM_SHAFTS;
      shafts.push({
        pos: {
          ts0: near ? 0 : 1_000 + i,
          s: near ? (i - (candidateCount - MAX_SUNBEAM_SHAFTS)) * 20 : 0,
          u: near ? 15 : 20_000,
          h: 30,
        },
        radiusM: 45,
        lengthM: 800,
        intensity: 0.85,
        palette: i % 2 === 0 ? 'amber-gold' : 'zenith-crisp',
      });
    }
    const soa = packShaftsToSoA(shafts);
    const viewPos: RingPos = { ts0: 0, s: 0, u: 0, h: 40 };
    const lighting: SunbeamLightingInput = {
      skyLight: 0.7,
      sunVisible: true,
      sunDirLocal: [0.25, 0.05, 0.95],
      penumbraFactor: 0.85,
    };
    const uOut = new Float32Array(ARCH_SUNBEAMS_UNIFORM_FLOATS);
    const sOut = new Float32Array(ARCH_SUNBEAMS_STORAGE_FLOATS);

    // Real budget (40x 512-candidate packSunbeamShaftsInto): 3 ms
    setSunbeamsWasmDisabledForTest(false);
    const objWasm = await measureBudget(
      () => {
        for (let r = 0; r < 40; r++) {
          packSunbeamShaftsInto(uOut, sOut, shafts, spec, viewPos, lighting, 10 + r, false);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setSunbeamsWasmDisabledForTest(true);
    const objTs = await measureBudget(
      () => {
        for (let r = 0; r < 40; r++) {
          packSunbeamShaftsInto(uOut, sOut, shafts, spec, viewPos, lighting, 10 + r, false);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    // Real budget (40x 512-candidate flat SoA packSunbeamShaftsSoAInto): 3 ms
    setSunbeamsWasmDisabledForTest(false);
    const soaWasm = await measureBudget(
      () => {
        for (let r = 0; r < 40; r++) {
          packSunbeamShaftsSoAInto(
            uOut,
            sOut,
            soa,
            candidateCount,
            spec,
            viewPos,
            lighting,
            10 + r,
            false,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setSunbeamsWasmDisabledForTest(true);
    const soaTs = await measureBudget(
      () => {
        for (let r = 0; r < 40; r++) {
          packSunbeamShaftsSoAInto(
            uOut,
            sOut,
            soa,
            candidateCount,
            spec,
            viewPos,
            lighting,
            10 + r,
            false,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    setSunbeamsWasmDisabledForTest(false);

    const objSpeedup = objTs.normalisedMs / Math.max(objWasm.normalisedMs, 1e-6);
    const soaSpeedup = soaTs.normalisedMs / Math.max(soaWasm.normalisedMs, 1e-6);
    console.info(
      `arch-sunbeams WASM obj(40x512): ${objWasm.ms.toFixed(3)}ms (norm=${objWasm.normalisedMs.toFixed(3)}ms vs TS ${objTs.normalisedMs.toFixed(3)}ms, ${objSpeedup.toFixed(2)}x) | ` +
        `soa(40x512): ${soaWasm.ms.toFixed(3)}ms (norm=${soaWasm.normalisedMs.toFixed(3)}ms vs TS ${soaTs.normalisedMs.toFixed(3)}ms, ${soaSpeedup.toFixed(2)}x)`,
    );

    // AGENTS.md Rule 9: assert constant 10x upper bound against real 3 ms budgets (no relative ratio assertions).
    expect(objWasm.normalisedMs).toBeLessThan(3 * 10);
    expect(soaWasm.normalisedMs).toBeLessThan(3 * 10);
  });
});
