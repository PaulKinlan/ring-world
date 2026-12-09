// Differential parity, static-memory/B64_LUT/fallback invariants, and Rule-9 measureBudget
// verification for packages/render/src/starwell-beams/wasm/beams-kernel.wat (Refs #736).
import { deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_STARWELL_BEAMS,
  packStarwellBeamsInto,
  packStarwellBeamsIntoTs,
  STARWELL_BEAMS_FLOATS_PER_ITEM,
  STARWELL_BEAMS_STORAGE_FLOATS,
  STARWELL_BEAMS_UNIFORM_FLOATS,
  type StarwellBeamRenderInput,
  starwellKindToId,
} from '../beams.ts';
import {
  deltaPosSWasm,
  getStarwellBeamsWasmBytes,
  getStarwellBeamsWasmModule,
  isStarwellBeamsWasmAvailable,
  packStarwellBeamsFlatWasm,
  resetStarwellBeamsWasmRuntimeForTest,
  STARWELL_BEAM_FLAT_STRIDE,
  seedStarwellBeamsWasmModule,
  setStarwellBeamsWasmForceFallbackForTest,
} from './runtime.ts';

function assertFloat32BitExact(a: Float32Array, b: Float32Array, label: string): void {
  expect(a.length, `${label}.length`).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    expect(Object.is(a[i], b[i]), `${label}[${i}]: got ${String(a[i])} vs ${String(b[i])}`).toBe(
      true,
    );
  }
}

function allPresetSpecs() {
  const specs: Array<{ name: string; circumferenceM: number; airDensity: number }> = [];
  for (const [name, overrides] of Object.entries(presets)) {
    const spec = ringSpecFromName(`starwell-${name}`, overrides).spec;
    specs.push({
      name: `ring:${name}`,
      circumferenceM: spec.circumferenceM,
      airDensity: spec.atmosphere.density,
    });
  }
  for (const [name, overrides] of Object.entries(cylinderPresets)) {
    const spec = ringSpecFromName(`starwell-cyl-${name}`, overrides).spec;
    specs.push({
      name: `cyl:${name}`,
      circumferenceM: spec.circumferenceM,
      airDensity: spec.atmosphere.density,
    });
  }
  return specs;
}

describe('render starwell-beams WAT/WASM kernel', () => {
  it('ships <= 4,096 B zero-import static-memory WASM with atob-free B64_LUT decode and WebAssembly === undefined TS fallback', () => {
    resetStarwellBeamsWasmRuntimeForTest();
    try {
      vi.stubGlobal('atob', undefined);
      const bytes = getStarwellBeamsWasmBytes();
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeLessThanOrEqual(4096);
      expect(WebAssembly.validate(bytes)).toBe(true);

      const mod = getStarwellBeamsWasmModule();
      expect(mod).toBeInstanceOf(WebAssembly.Module);
      if (mod) {
        expect(WebAssembly.Module.imports(mod)).toEqual([]);
        const inst = new WebAssembly.Instance(mod, {});
        const mem = inst.exports.mem as WebAssembly.Memory;
        expect(mem.buffer.byteLength).toBe(65_536);

        // Verify worker-transfer seeding path cleanly reuses the pre-compiled module.
        resetStarwellBeamsWasmRuntimeForTest();
        seedStarwellBeamsWasmModule(mod);
        expect(getStarwellBeamsWasmModule()).toBe(mod);
      }
      expect(isStarwellBeamsWasmAvailable()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }

    // Verify cold-boot pure-TS fallback when global WebAssembly is unavailable.
    resetStarwellBeamsWasmRuntimeForTest();
    try {
      vi.stubGlobal('WebAssembly', undefined);
      expect(getStarwellBeamsWasmModule()).toBeNull();
      expect(isStarwellBeamsWasmAvailable()).toBe(false);

      const beams: StarwellBeamRenderInput[] = [
        {
          pos: { ts0: 10, s: 12.5, u: -40, h: -60 },
          radiusM: 28,
          heightM: 760,
          intensity: 1.0,
          kind: 'skylight',
          phaseOffset: 0.25,
        },
        {
          pos: { ts0: 25, s: 44.25, u: 95, h: 120 },
          radiusM: 34,
          heightM: 920,
          intensity: 0.9,
          kind: 'uplink',
        },
      ];
      const uFallback = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
      const sFallback = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS);
      const uRef = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
      const sRef = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS);

      const cFallback = packStarwellBeamsInto(
        uFallback,
        sFallback,
        beams,
        { ts0: 0, s: 4.5, u: 12, h: 45 },
        12_582_912,
        17.5,
        false,
        [1, 0, 0],
        [0, 0, 1],
        0.9,
        1.0,
      );
      const cRef = packStarwellBeamsIntoTs(
        uRef,
        sRef,
        beams,
        { ts0: 0, s: 4.5, u: 12, h: 45 },
        12_582_912,
        17.5,
        false,
        [1, 0, 0],
        [0, 0, 1],
        0.9,
        1.0,
      );
      expect(cFallback).toBe(cRef);
      assertFloat32BitExact(uFallback, uRef, 'coldBoot.uniform');
      assertFloat32BitExact(sFallback, sRef, 'coldBoot.storage');
    } finally {
      vi.unstubAllGlobals();
      resetStarwellBeamsWasmRuntimeForTest();
    }
    expect(isStarwellBeamsWasmAvailable()).toBe(true);
  });

  it('matches @arcward/core deltaPosS bit-exactly across all ring/cylinder presets, seam wraps, -0, NaN, and Infinity', () => {
    const specs = allPresetSpecs();
    expect(specs.length).toBeGreaterThanOrEqual(6);

    for (const { name, circumferenceM } of specs) {
      const tiles = circumferenceM / TILE_BASE_M;
      const halfTiles = Math.floor(tiles / 2);
      const pairs: ReadonlyArray<[RingPos, RingPos]> = [
        [
          { ts0: 0, s: 0, u: 0, h: 0 },
          { ts0: 0, s: 0, u: 0, h: 0 },
        ],
        [
          { ts0: -0, s: -0, u: 0, h: 0 },
          { ts0: -0, s: -0, u: 0, h: 0 },
        ],
        // Seam wrap: near C - 1 tile vs just past 0.
        [
          { ts0: tiles - 1, s: 63.75, u: 0, h: 0 },
          { ts0: 0, s: 0.25, u: 0, h: 0 },
        ],
        [
          { ts0: 0, s: 0.25, u: 0, h: 0 },
          { ts0: tiles - 1, s: 63.75, u: 0, h: 0 },
        ],
        // Antipodal boundary (-C/2 wraps to +C/2).
        [
          { ts0: 0, s: 0, u: 0, h: 0 },
          { ts0: halfTiles, s: 0, u: 0, h: 0 },
        ],
        [
          { ts0: halfTiles, s: 0, u: 0, h: 0 },
          { ts0: 0, s: 0, u: 0, h: 0 },
        ],
        // Multi-revolution unnormalised ts0 & fractional s (including just-below multiples & subnormals).
        [
          { ts0: tiles * 3 + 17, s: 12.125, u: 0, h: 0 },
          { ts0: -tiles * 2 + 19, s: -3.5, u: 0, h: 0 },
        ],
        [
          { ts0: 0, s: 5e-324, u: 0, h: 0 },
          { ts0: tiles * 17, s: -1e-6, u: 0, h: 0 },
        ],
        [
          { ts0: -1e12, s: 0.125, u: 0, h: 0 },
          { ts0: 1e12 + 3, s: 63.875, u: 0, h: 0 },
        ],
        // Non-finite propagation.
        [
          { ts0: Number.NaN, s: 1, u: 0, h: 0 },
          { ts0: 1, s: 2, u: 0, h: 0 },
        ],
        [
          { ts0: 1, s: Number.POSITIVE_INFINITY, u: 0, h: 0 },
          { ts0: 2, s: 3, u: 0, h: 0 },
        ],
        [
          { ts0: 1, s: 2, u: 0, h: 0 },
          { ts0: Number.NEGATIVE_INFINITY, s: 3, u: 0, h: 0 },
        ],
      ];

      for (const [a, b] of pairs) {
        const expected = deltaPosS(a, b, circumferenceM);
        const actual = deltaPosSWasm(a.ts0, a.s, b.ts0, b.s, circumferenceM);
        expect(actual, `${name} deltaPosSWasm non-null`).not.toBeNull();
        expect(
          Object.is(actual, expected),
          `${name} deltaPosS(${a.ts0},${a.s} -> ${b.ts0},${b.s}): got ${String(actual)} vs ${String(expected)}`,
        ).toBe(true);
      }
    }
  });

  it('matches packStarwellBeamsIntoTs bit-exactly across ring/cylinder presets, edge guards, and >512 flat batches', () => {
    const specs = allPresetSpecs();

    // 1. All ring and cylinder presets with wrap seams, null holes, kind variants, and edge values.
    for (const { name, circumferenceM, airDensity } of specs) {
      const tiles = circumferenceM / TILE_BASE_M;
      const beams: StarwellBeamRenderInput[] = [
        {
          pos: { ts0: tiles - 1, s: 62.5, u: -120.5, h: -6000 },
          radiusM: 2, // clamps to 4
          heightM: 10, // clamps to 20
          intensity: 1.9, // clamps to 1.5
          kind: 'skylight',
          phaseOffset: -0,
        },
        null as unknown as StarwellBeamRenderInput, // null hole must advance index i for phase fallback!
        {
          pos: { ts0: 0, s: 1.5, u: Number.NaN, h: Number.POSITIVE_INFINITY },
          radiusM: Number.NaN, // fallback 18
          heightM: Number.NEGATIVE_INFINITY, // fallback 420
          intensity: Number.NaN, // fallback 0.8
          kind: 'biovent',
          // omitted phaseOffset -> uses original i = 2 -> 0.34
        },
        {
          pos: { ts0: 3, s: 10, u: 45, h: 200 },
          radiusM: 500, // clamps to 240
          heightM: 9000, // clamps to 4500
          intensity: 0.02, // <= 0.02 skipped!
          kind: 'uplink',
        },
        {
          pos: { ts0: Number.NaN, s: 1, u: 0, h: 0 }, // non-finite ds skipped!
          radiusM: 20,
          heightM: 300,
          intensity: 1.0,
          kind: 'skylight',
        },
        {
          pos: { ts0: 1, s: 5, u: -0, h: -0 },
          radiusM: 40,
          heightM: 800,
          intensity: 0.75,
          kind: '__proto__' as unknown as StarwellBeamRenderInput['kind'],
          phaseOffset: Number.NaN, // non-finite explicit phase -> 0 (NOT i * 0.17!)
        },
        {
          pos: { ts0: Math.floor(tiles / 2), s: 0, u: 33.25, h: 15000 },
          radiusM: 32,
          heightM: 1100,
          intensity: 1.1,
          kind: 'uplink',
          phaseOffset: undefined, // uses i = 6 -> 6 * 0.17 = 1.02 -> clamps to 1.0
        },
      ];

      const viewPos: RingPos = { ts0: 0, s: 0.5, u: -0, h: 50 };
      for (const reducedMotion of [false, true]) {
        const uWasm = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS).fill(999);
        const sWasm = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS).fill(-777);
        const uTs = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS).fill(999);
        const sTs = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS).fill(-777);

        const cWasm = packStarwellBeamsInto(
          uWasm,
          sWasm,
          beams,
          viewPos,
          circumferenceM,
          reducedMotion ? -0 : 42.75,
          reducedMotion,
          reducedMotion ? [-0, 3, 4] : [1e200, 0, 0], // tests norm + overflow fallback
          reducedMotion ? [1e-5, 0, 0] : [0, -0, 5], // tests tiny fallback + -0 normalization
          reducedMotion ? Number.NaN : 1.8,
          airDensity > 0.005 ? airDensity : 0.85,
        );
        const cTs = packStarwellBeamsIntoTs(
          uTs,
          sTs,
          beams,
          viewPos,
          circumferenceM,
          reducedMotion ? -0 : 42.75,
          reducedMotion,
          reducedMotion ? [-0, 3, 4] : [1e200, 0, 0],
          reducedMotion ? [1e-5, 0, 0] : [0, -0, 5],
          reducedMotion ? Number.NaN : 1.8,
          airDensity > 0.005 ? airDensity : 0.85,
        );

        expect(cWasm, `${name} rm=${String(reducedMotion)} count`).toBe(cTs);
        assertFloat32BitExact(uWasm, uTs, `${name} rm=${String(reducedMotion)} uniform`);
        assertFloat32BitExact(sWasm, sTs, `${name} rm=${String(reducedMotion)} storage`);
      }
    }

    // 2. Early-exit sentinel preservation (vacuum, bad circumference, empty, all-filtered, undersized buffers).
    const edgeConfigs: Array<{
      label: string;
      beams: readonly StarwellBeamRenderInput[];
      circM: number;
      air: number;
      uLen?: number;
      sLen?: number;
    }> = [
      { label: 'empty', beams: [], circM: 12_582_912, air: 1 },
      {
        label: 'non-array',
        beams: null as unknown as StarwellBeamRenderInput[],
        circM: 12_582_912,
        air: 1,
      },
      {
        label: 'vacuum-boundary',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 1,
            kind: 'skylight',
          },
        ],
        circM: 12_582_912,
        air: 0.005,
      },
      {
        label: 'air-NaN',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 1,
            kind: 'skylight',
          },
        ],
        circM: 12_582_912,
        air: Number.NaN,
      },
      {
        label: 'circ-zero',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 1,
            kind: 'skylight',
          },
        ],
        circM: 0,
        air: 1,
      },
      {
        label: 'circ-Inf',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 1,
            kind: 'skylight',
          },
        ],
        circM: Number.POSITIVE_INFINITY,
        air: 1,
      },
      {
        label: 'all-filtered',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 0.01,
            kind: 'skylight',
          },
        ],
        circM: 12_582_912,
        air: 1,
      },
      {
        label: 'undersized-u',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 1,
            kind: 'skylight',
          },
        ],
        circM: 12_582_912,
        air: 1,
        uLen: 4,
      },
      {
        label: 'undersized-s',
        beams: [
          {
            pos: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 20,
            heightM: 300,
            intensity: 1,
            kind: 'skylight',
          },
        ],
        circM: 12_582_912,
        air: 1,
        sLen: 32,
      },
    ];
    for (const cfg of edgeConfigs) {
      const uW = new Float32Array(cfg.uLen ?? STARWELL_BEAMS_UNIFORM_FLOATS).fill(123);
      const sW = new Float32Array(cfg.sLen ?? STARWELL_BEAMS_STORAGE_FLOATS).fill(456);
      const uT = new Float32Array(cfg.uLen ?? STARWELL_BEAMS_UNIFORM_FLOATS).fill(123);
      const sT = new Float32Array(cfg.sLen ?? STARWELL_BEAMS_STORAGE_FLOATS).fill(456);
      const cW = packStarwellBeamsInto(
        uW,
        sW,
        cfg.beams,
        { ts0: 0, s: 0, u: Number.NaN, h: 0 },
        cfg.circM,
        5,
        false,
        [1, 0, 0],
        [0, 0, 1],
        0.9,
        cfg.air,
      );
      const cT = packStarwellBeamsIntoTs(
        uT,
        sT,
        cfg.beams,
        { ts0: 0, s: 0, u: Number.NaN, h: 0 },
        cfg.circM,
        5,
        false,
        [1, 0, 0],
        [0, 0, 1],
        0.9,
        cfg.air,
      );
      expect(cW, `${cfg.label} count`).toBe(cT);
      assertFloat32BitExact(uW, uT, `${cfg.label} uniform`);
      assertFloat32BitExact(sW, sT, `${cfg.label} storage`);
    }

    // 3. Multi-chunk flat batch (> 512 static arena boundary -> 1,120 candidates across 3 chunks).
    const poolCount = 1120;
    const maxOut = 900;
    const circM = ringSpecFromName('starwell-flat', presets.great).spec.circumferenceM;
    const tiles = circM / TILE_BASE_M;
    const viewPos: RingPos = { ts0: tiles - 2, s: 48.25, u: -15.5, h: 100 };
    const flatIn = new Float64Array(poolCount * STARWELL_BEAM_FLAT_STRIDE);
    const expectedS = new Float32Array(maxOut * STARWELL_BEAMS_FLOATS_PER_ITEM).fill(-55);
    let expectedCount = 0;

    for (let i = 0; i < poolCount; i++) {
      const b = i * STARWELL_BEAM_FLAT_STRIDE;
      const validPos = i % 11 !== 0;
      const hasPhase = i % 3 === 0;
      const ts0 = (tiles - 5 + i * 7) % tiles;
      const s = (i * 1.37) % 64;
      const u = (i - 560) * 1.25;
      const h = (i % 100) * 12 - 300;
      const radiusM = 12 + (i % 40) * 3;
      const heightM = 200 + (i % 50) * 35;
      const intensity = i % 13 === 0 ? 0.01 : 0.35 + (i % 10) * 0.1;
      const kindId = i % 3;
      const phaseOffset = hasPhase ? ((i * 19) % 100) / 100 : 0;

      flatIn[b] = ts0;
      flatIn[b + 1] = s;
      flatIn[b + 2] = u;
      flatIn[b + 3] = h;
      flatIn[b + 4] = radiusM;
      flatIn[b + 5] = heightM;
      flatIn[b + 6] = intensity;
      flatIn[b + 7] = kindId;
      flatIn[b + 8] = phaseOffset;
      // Inject adversarial NaN / 1e308 flags on invalid slots to confirm zero traps.
      flatIn[b + 9] = !validPos ? (i === 0 ? Number.NaN : 1e308) : hasPhase ? 3 : 1;

      if (validPos && expectedCount < maxOut && intensity > 0.02) {
        const ds = deltaPosS(viewPos, { ts0, s, u, h }, circM);
        if (Number.isFinite(ds)) {
          const dst = expectedCount * STARWELL_BEAMS_FLOATS_PER_ITEM;
          expectedS[dst] = ds === 0 ? 0 : ds;
          expectedS[dst + 1] = u - viewPos.u === 0 ? 0 : u - viewPos.u;
          expectedS[dst + 2] = Math.min(Math.max(h, -5000), 12000);
          expectedS[dst + 3] = Math.min(Math.max(radiusM, 4), 240);
          expectedS[dst + 4] = Math.min(Math.max(heightM, 20), 4500);
          expectedS[dst + 5] = Math.min(Math.max(intensity, 0), 1.5);
          expectedS[dst + 6] = kindId;
          expectedS[dst + 7] = Math.min(Math.max(hasPhase ? phaseOffset : i * 0.17, 0), 1);
          expectedCount++;
        }
      }
    }

    const uFlat = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
    const sFlat = new Float32Array(maxOut * STARWELL_BEAMS_FLOATS_PER_ITEM).fill(-55);
    const cFlat = packStarwellBeamsFlatWasm(
      uFlat,
      sFlat,
      flatIn,
      poolCount,
      maxOut,
      viewPos,
      circM,
      19.5,
      false,
      [0.6, 0.8, 0],
      [0, 0, 1],
      1.1,
      0.95,
    );
    expect(cFlat).toBe(expectedCount);
    expect(cFlat).toBeGreaterThan(512);
    expect(uFlat[0]).toBe(expectedCount);
    assertFloat32BitExact(sFlat, expectedS, 'flatBatch1120.storage');

    // Guard undersized flatIn returns null cleanly.
    expect(
      packStarwellBeamsFlatWasm(
        uFlat,
        sFlat,
        flatIn.subarray(0, 5),
        1,
        1,
        viewPos,
        circM,
        19.5,
        false,
        [1, 0, 0],
        [0, 0, 1],
        1,
        1,
      ),
    ).toBeNull();
  });

  it('meets Rule-9 measureBudget caps and prints WASM vs Pure-TS timings for hot 12-beam & 512-beam flat packs', async () => {
    const circM = ringSpecFromName('starwell-bench', presets.great).spec.circumferenceM;
    const tiles = circM / TILE_BASE_M;
    const viewPos: RingPos = { ts0: tiles - 1, s: 55.25, u: 12.5, h: 45 };
    const kinds: readonly StarwellBeamRenderInput['kind'][] = ['skylight', 'biovent', 'uplink'];

    const beams12: StarwellBeamRenderInput[] = Array.from(
      { length: MAX_STARWELL_BEAMS },
      (_, i) => ({
        pos: { ts0: (tiles - 3 + i) % tiles, s: i * 4.5, u: (i - 6) * 28, h: -80 + i * 20 },
        radiusM: 22 + i * 3,
        heightM: 520 + i * 45,
        intensity: 0.75 + (i % 4) * 0.15,
        kind: kinds[i % 3] as StarwellBeamRenderInput['kind'],
        phaseOffset: i * 0.08,
      }),
    );

    const batchN = 512;
    const flat512 = new Float64Array(batchN * STARWELL_BEAM_FLAT_STRIDE);
    const beams512: StarwellBeamRenderInput[] = [];
    for (let i = 0; i < batchN; i++) {
      const ts0 = (tiles - 10 + i * 3) % tiles;
      const s = (i * 2.13) % 64;
      const u = (i - 256) * 4.5;
      const h = -50 + (i % 40) * 15;
      const radiusM = 18 + (i % 20) * 4;
      const heightM = 480 + (i % 30) * 30;
      const intensity = 0.8 + (i % 5) * 0.1;
      const kind = kinds[i % 3] as StarwellBeamRenderInput['kind'];
      const phaseOffset = (i % 20) * 0.05;
      beams512.push({ pos: { ts0, s, u, h }, radiusM, heightM, intensity, kind, phaseOffset });
      const b = i * STARWELL_BEAM_FLAT_STRIDE;
      flat512[b] = ts0;
      flat512[b + 1] = s;
      flat512[b + 2] = u;
      flat512[b + 3] = h;
      flat512[b + 4] = radiusM;
      flat512[b + 5] = heightM;
      flat512[b + 6] = intensity;
      flat512[b + 7] = starwellKindToId(kind);
      flat512[b + 8] = phaseOffset;
      flat512[b + 9] = 3;
    }

    const uOut = new Float32Array(STARWELL_BEAMS_UNIFORM_FLOATS);
    const sOut12 = new Float32Array(STARWELL_BEAMS_STORAGE_FLOATS);
    const sOut512 = new Float32Array(batchN * STARWELL_BEAMS_FLOATS_PER_ITEM);
    const camR: readonly [number, number, number] = [0.8, 0.6, 0];
    const camU: readonly [number, number, number] = [0, 0, 1];
    let sink = 0;

    // 1. Hot per-frame object packing (12 beams x 64 frames per measurement call).
    const FRAMES = 64;
    const beamSlices: StarwellBeamRenderInput[][] = [];
    for (let start = 0; start < batchN; start += MAX_STARWELL_BEAMS) {
      beamSlices.push(beams512.slice(start, start + MAX_STARWELL_BEAMS));
    }

    const mObjTs = await measureBudget(
      () => {
        for (let f = 0; f < FRAMES; f++) {
          sink += packStarwellBeamsIntoTs(
            uOut,
            sOut12,
            beams12,
            viewPos,
            circM,
            f * 0.016,
            false,
            camR,
            camU,
            0.9,
            1.0,
          );
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 10 },
    );

    try {
      setStarwellBeamsWasmForceFallbackForTest(false);
      const mObjWasm = await measureBudget(
        () => {
          for (let f = 0; f < FRAMES; f++) {
            sink += packStarwellBeamsInto(
              uOut,
              sOut12,
              beams12,
              viewPos,
              circM,
              f * 0.016,
              false,
              camR,
              camU,
              0.9,
              1.0,
            );
          }
        },
        { rounds: 6, warmups: 2, pauseMs: 10 },
      );

      // 2. Flat 512-beam batch packing vs pre-sliced TS pack loop (8 batches/call, zero test allocs).
      const BATCH_REPS = 8;
      const mFlatTs = await measureBudget(
        () => {
          for (let rep = 0; rep < BATCH_REPS; rep++) {
            for (let s = 0; s < beamSlices.length; s++) {
              sink += packStarwellBeamsIntoTs(
                uOut,
                sOut12,
                beamSlices[s] as StarwellBeamRenderInput[],
                viewPos,
                circM,
                rep * 0.016,
                false,
                camR,
                camU,
                0.9,
                1.0,
              );
            }
          }
        },
        { rounds: 6, warmups: 2, pauseMs: 10 },
      );

      const mFlatWasm = await measureBudget(
        () => {
          for (let rep = 0; rep < BATCH_REPS; rep++) {
            const n = packStarwellBeamsFlatWasm(
              uOut,
              sOut512,
              flat512,
              batchN,
              batchN,
              viewPos,
              circM,
              rep * 0.016,
              false,
              camR,
              camU,
              0.9,
              1.0,
            );
            if (n === null) {
              throw new Error('WASM packStarwellBeamsFlatWasm unexpectedly unavailable');
            }
            sink += n;
          }
        },
        { rounds: 6, warmups: 2, pauseMs: 10 },
      );

      console.info(
        `[starwell-wasm] pack12(x${FRAMES}): wasm=${mObjWasm.normalisedMs.toFixed(4)} ms vs ts=${mObjTs.normalisedMs.toFixed(4)} ms (${(mObjTs.normalisedMs / Math.max(mObjWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mObjWasm.runnerFactor.toFixed(2)})`,
      );
      console.info(
        `[starwell-wasm] flat512(x${BATCH_REPS}): wasm=${mFlatWasm.normalisedMs.toFixed(4)} ms vs ts=${mFlatTs.normalisedMs.toFixed(4)} ms (${(mFlatTs.normalisedMs / Math.max(mFlatWasm.normalisedMs, 1e-9)).toFixed(2)}x, factor=${mFlatWasm.runnerFactor.toFixed(2)})`,
      );

      expect(sink).toBeGreaterThan(0);
      // Real budget: <= 0.25 ms for 64 frames of 12-beam packing (CI 10x cap = 2.5 ms per AGENTS.md rule 9).
      expect(mObjWasm.normalisedMs).toBeLessThan(2.5);
      // Real budget: <= 0.30 ms for 8 x 512-beam flat batches (CI 10x cap = 3.0 ms per AGENTS.md rule 9).
      expect(mFlatWasm.normalisedMs).toBeLessThan(3.0);
    } finally {
      setStarwellBeamsWasmForceFallbackForTest(false);
    }
  });
});
