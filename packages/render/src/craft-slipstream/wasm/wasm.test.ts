import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import { cylinderCamRelPos } from '../../wgsl/cylinder.ts';
import {
  CRAFT_SLIPSTREAM_STORAGE_FLOATS,
  CRAFT_SLIPSTREAM_UNIFORM_FLOATS,
  MAX_SLIPSTREAM_NODES,
  packCraftSlipstreamInto,
  SLIPSTREAM_ELEMENTS_PER_NODE,
  type SlipstreamCraftInput,
  type SlipstreamNodeRenderInput,
  slipstreamTierToId,
} from '../slipstream.ts';
import { CRAFT_SLIPSTREAM_KERNEL_WASM_B64 } from './bytes.ts';
import {
  CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64,
  cylinderCamRelDistWasm,
  decodeCraftSlipstreamWasmBase64,
  deltaPosSSlipstreamWasm,
  isCraftSlipstreamWasmActive,
  packCraftSlipstreamFlatWasm,
  resetCraftSlipstreamWasmForTest,
  setCraftSlipstreamWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmFilePath = join(wasmDir, 'slipstream-kernel.wasm');

function f32Bits(arr: Float32Array): Uint32Array {
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.length);
}

function makeRng(seedInit: number): () => number {
  let state = seedInit >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function packFlatFromNodes(nodes: readonly SlipstreamNodeRenderInput[]): {
  data: Float64Array;
  valid: Uint8Array;
} {
  const data = new Float64Array(nodes.length * CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64);
  const valid = new Uint8Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const base = i * CRAFT_SLIPSTREAM_WASM_NODE_STRIDE_F64;
    if (
      !n?.pos ||
      typeof n.pos.ts0 !== 'number' ||
      typeof n.pos.s !== 'number' ||
      typeof n.pos.u !== 'number' ||
      typeof n.pos.h !== 'number'
    ) {
      valid[i] = 0;
      continue;
    }
    valid[i] = 1;
    data[base] = n.pos.ts0;
    data[base + 1] = n.pos.s;
    data[base + 2] = n.pos.u;
    data[base + 3] = n.pos.h;
    data[base + 4] = typeof n.velS === 'number' ? n.velS : Number.NaN;
    data[base + 5] = typeof n.velU === 'number' ? n.velU : Number.NaN;
    data[base + 6] = typeof n.velH === 'number' ? n.velH : Number.NaN;
    data[base + 7] = typeof n.rollRad === 'number' ? n.rollRad : Number.NaN;
    data[base + 8] = typeof n.widthM === 'number' ? n.widthM : Number.NaN;
    data[base + 9] = typeof n.lengthM === 'number' ? n.lengthM : Number.NaN;
    data[base + 10] = typeof n.intensity === 'number' ? n.intensity : Number.NaN;
    data[base + 11] = typeof n.boostFactor === 'number' ? n.boostFactor : Number.NaN;
  }
  return { data, valid };
}

function compareWasmVsTs(
  nodes: readonly SlipstreamNodeRenderInput[],
  ring: Readonly<RingSpec>,
  viewPos: Readonly<RingPos>,
  craft: Readonly<SlipstreamCraftInput>,
  timeS: number,
  reducedMotion: boolean,
  sentinelFill = -913.5,
): void {
  const uWasm = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
  const sWasm = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
  const uTs = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
  const sTs = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
  uWasm.fill(sentinelFill);
  sWasm.fill(sentinelFill);
  uTs.fill(sentinelFill);
  sTs.fill(sentinelFill);

  setCraftSlipstreamWasmFallbackForTest(false);
  expect(isCraftSlipstreamWasmActive()).toBe(true);
  const rWasm = packCraftSlipstreamInto(
    uWasm,
    sWasm,
    nodes,
    ring,
    viewPos,
    craft,
    timeS,
    reducedMotion,
  );

  setCraftSlipstreamWasmFallbackForTest(true);
  const rTs = packCraftSlipstreamInto(uTs, sTs, nodes, ring, viewPos, craft, timeS, reducedMotion);
  setCraftSlipstreamWasmFallbackForTest(false);

  expect(rWasm).toEqual(rTs);
  expect(Array.from(f32Bits(uWasm))).toEqual(Array.from(f32Bits(uTs)));
  expect(Array.from(f32Bits(sWasm))).toEqual(Array.from(f32Bits(sTs)));

  // Also check flat typed-array batch entrypoint whenever top-level guards allow packing.
  if (rTs.reason === 'ok' || (rTs.reason === 'empty' && Array.isArray(nodes) && nodes.length > 0)) {
    const tierId = slipstreamTierToId(craft?.tier);
    const speedMps = Number.isFinite(craft?.speedMps)
      ? Math.min(Math.max(craft.speedMps, 0), 12000)
      : 0;
    const uFlat = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
    const sFlat = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
    uFlat.fill(sentinelFill);
    sFlat.fill(sentinelFill);
    const flat = packFlatFromNodes(nodes);
    const flatNodes = packCraftSlipstreamFlatWasm(
      uFlat,
      sFlat,
      flat.data,
      flat.valid,
      nodes.length,
      ring,
      ring.circumferenceM,
      ring.radiusM,
      viewPos,
      tierId,
      speedMps === 0 ? 0 : speedMps,
      Boolean(craft.boostActive),
      timeS,
      reducedMotion,
    );
    expect(flatNodes * SLIPSTREAM_ELEMENTS_PER_NODE).toBe(rTs.instances);
    expect(Array.from(f32Bits(uFlat))).toEqual(Array.from(f32Bits(uTs)));
    expect(Array.from(f32Bits(sFlat))).toEqual(Array.from(f32Bits(sTs)));
  }
}

describe('craft-slipstream WAT/WASM kernel', () => {
  afterEach(() => {
    setCraftSlipstreamWasmFallbackForTest(false);
    resetCraftSlipstreamWasmForTest();
  });

  it('meets <= 4,096 B budget, 0 imports, fixed 1-page static memory, and atob-free B64 parity', () => {
    const diskBytes = new Uint8Array(readFileSync(wasmFilePath));
    const decoded = decodeCraftSlipstreamWasmBase64(CRAFT_SLIPSTREAM_KERNEL_WASM_B64);
    expect(Buffer.compare(diskBytes, decoded)).toBe(0);
    expect(decoded.byteLength).toBeGreaterThan(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual([
      'cylinderCamRelDist',
      'deltaPosS',
      'mem',
      'packSlipstreamChunk',
      'packSlipstreamUniforms',
    ]);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);
    expect(isCraftSlipstreamWasmActive()).toBe(true);
  });

  it('falls back seamlessly to pure TS when WebAssembly is missing or throws', () => {
    const ring = debugRing();
    const viewPos: RingPos = { ts0: 0, s: 10, u: -40, h: 65 };
    const craft: SlipstreamCraftInput = { tier: 'ship', speedMps: 420, boostActive: true };
    const nodes: SlipstreamNodeRenderInput[] = [
      {
        pos: { ts0: 2, s: 15, u: 25, h: 80 },
        velS: 140,
        velU: -20,
        velH: 5,
        rollRad: 0.45,
        widthM: 8.5,
        lengthM: 90,
        intensity: 1.1,
        boostFactor: 0.9,
      },
    ];

    const uRef = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
    const sRef = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
    const rRef = packCraftSlipstreamInto(uRef, sRef, nodes, ring, viewPos, craft, 14.5, false);
    expect(rRef).toEqual({ instances: SLIPSTREAM_ELEMENTS_PER_NODE, reason: 'ok' });

    const origWasm = globalThis.WebAssembly;
    try {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetCraftSlipstreamWasmForTest();
      expect(isCraftSlipstreamWasmActive()).toBe(false);

      const uNoWasm = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
      const sNoWasm = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
      const rNoWasm = packCraftSlipstreamInto(
        uNoWasm,
        sNoWasm,
        nodes,
        ring,
        viewPos,
        craft,
        14.5,
        false,
      );
      expect(rNoWasm).toEqual(rRef);
      expect(Array.from(f32Bits(uNoWasm))).toEqual(Array.from(f32Bits(uRef)));
      expect(Array.from(f32Bits(sNoWasm))).toEqual(Array.from(f32Bits(sRef)));

      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('Wasm disallowed');
          },
        },
        configurable: true,
        writable: true,
      });
      resetCraftSlipstreamWasmForTest();
      expect(isCraftSlipstreamWasmActive()).toBe(false);

      const uThrow = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
      const sThrow = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
      const rThrow = packCraftSlipstreamInto(
        uThrow,
        sThrow,
        nodes,
        ring,
        viewPos,
        craft,
        14.5,
        false,
      );
      expect(rThrow).toEqual(rRef);
      expect(Array.from(f32Bits(uThrow))).toEqual(Array.from(f32Bits(uRef)));
      expect(Array.from(f32Bits(sThrow))).toEqual(Array.from(f32Bits(sRef)));
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetCraftSlipstreamWasmForTest();
    }
    expect(isCraftSlipstreamWasmActive()).toBe(true);
  });

  it('matches deltaPosS bit-for-bit and cylinderCamRelPos + hypot within <= 1e-12 across tight cylinders and great rings', () => {
    const circs = [262_144, debugRing().circumferenceM, 25_132_741.228718344, 942_477_796_076];
    for (const circM of circs) {
      const tiles = circM / TILE_BASE_M;
      const seamPairs: Array<[number, number, number, number]> = [
        [0, 0, 0, 0],
        [-0, -0, 0, 0],
        [0, 12, tiles - 1, 52],
        [tiles - 1, 52, 0, 12],
        [0, 0, tiles / 2, 0],
        [tiles / 2, 0, 0, 0],
        [100, 15, 100 + tiles * 9 + 4, 20],
        [100, 15, 100 - tiles * 13 - 2, 48],
        [0, 0, Number.NaN, 0],
        [0, Number.POSITIVE_INFINITY, 0, 0],
      ];
      for (const [aTs0, aS, bTs0, bS] of seamPairs) {
        const expected = deltaPosS(
          { ts0: aTs0, s: aS, u: 0, h: 0 },
          { ts0: bTs0, s: bS, u: 0, h: 0 },
          circM,
        );
        const actual = deltaPosSSlipstreamWasm(aTs0, aS, bTs0, bS, circM);
        expect(Object.is(actual, expected)).toBe(true);
      }
    }

    // Differential check on cylinderCamRelDist covering small theta (< 1e-2) AND large curvature (> 1e-2, up to > 1e6 rad)
    const distCases: Array<[number, number, number, number, number]> = [
      [0, 0, 50, 50, 1_000_000],
      [35, -12, 80, 55, 1_000_000], // |theta| < 1e-2 (exact polynomial branch)
      [-2_500, 1_200, 400, 60, 1_000_000], // |theta| < 1e-2
      [3_141.59, -500, 120, 40, 1_500], // |theta| > 2 rad (tight cylinder curvature!)
      [-6_000, 0, 200, 200, 2_000], // |theta| = 3 rad (near opposite wall!)
      [2_800, 900, 1_500, 80, 41_721], // O'Neill cylinder scale
      [4_400, 100, 300, 50, 1.5e11], // Great Ringworld scale
      [2e9, 0, 10, 10, 1_001], // Extreme |theta| > 1e6 (exercises fmod guard before trig)
      [Number.NaN, 0, 10, 10, 10_000],
      [0, Number.POSITIVE_INFINITY, 10, 10, 10_000],
    ];
    for (const [ds, du, h, camH, radiusM] of distCases) {
      const rel = cylinderCamRelPos(ds, du, h, camH, radiusM);
      const expected = Math.hypot(rel[0], rel[1], rel[2]);
      const actual = cylinderCamRelDistWasm(ds, du, h, camH, radiusM);
      expect(actual).not.toBeNull();
      if (Number.isNaN(expected)) {
        expect(Number.isNaN(actual)).toBe(true);
      } else if (!Number.isFinite(expected)) {
        expect(actual).toBe(expected);
      } else {
        const tol = Math.max(1e-11, Math.abs(expected) * 1e-12);
        expect(Math.abs((actual ?? 0) - expected)).toBeLessThanOrEqual(tol);
      }
    }
  });

  it('achieves exact bitwise Float32 parity across cylinder/ring presets, wrap seams, clamping, -0, NaN, and Infinity', () => {
    const presets: RingSpec[] = [
      { ...debugRing(16_384), circumferenceM: 16_384, radiusM: 16_384 / (2 * Math.PI) }, // Tight cylinder R ~ 2.6 km
      debugRing(262_144), // O'Neill cylinder scale
      debugRing(), // Orbital ring
      { ...debugRing(), circumferenceM: 942_477_796_076, radiusM: 1.5e11 }, // Great Ringworld
    ];

    for (const ring of presets) {
      const tiles = ring.circumferenceM / TILE_BASE_M;
      const viewPos: RingPos = { ts0: tiles - 1, s: 58, u: -0, h: -0 };

      const edgeNodes: SlipstreamNodeRenderInput[] = [
        // Rejected: intensity <= 0.02 (must NOT steal uniformOut[11] rollRad!)
        {
          pos: { ts0: 0, s: 10, u: 0, h: 40 },
          velS: 100,
          velU: 0,
          velH: 0,
          rollRad: 0.99,
          widthM: 5,
          lengthM: 40,
          intensity: 0.02,
          boostFactor: 1.2,
        },
        // Rejected: vLen <= 0.1
        {
          pos: { ts0: 0, s: 10, u: 0, h: 40 },
          velS: 0.05,
          velU: 0.05,
          velH: 0,
          rollRad: 0.88,
          widthM: 5,
          lengthM: 40,
          intensity: 1,
          boostFactor: 0,
        },
        // Rejected: dist > 4500 via |du| > 4500
        {
          pos: { ts0: 0, s: 10, u: 4501, h: 40 },
          velS: 100,
          velU: 0,
          velH: 0,
          rollRad: 0.77,
          widthM: 5,
          lengthM: 40,
          intensity: 1,
          boostFactor: 0,
        },
        // First accepted node: seam-wrapped across ts0 = tiles-1 -> 0, sets uniformOut[11] = clamp(NaN, -1.4, 1.4) = -1.4!
        {
          pos: { ts0: 1, s: 12.5, u: -0, h: -0 },
          velS: Number.NaN, // cleanFinite fallback -> 1
          velU: Number.POSITIVE_INFINITY, // cleanFinite fallback -> 0
          velH: -0, // cleanFinite -> +0
          rollRad: Number.NaN, // clamp fallback -> -1.4
          widthM: 0.1, // clamps to 0.5
          lengthM: 999, // clamps to 400
          intensity: 1.2,
          boostFactor: 0.25, // NOT > 0.25 -> boost multiplier 1
        },
        // Second accepted node: boostFactor > 0.25, negative zeros, extreme clamps
        {
          pos: { ts0: tiles - 2, s: 40, u: 320, h: 120 },
          velS: -80,
          velU: 45,
          velH: -15,
          rollRad: 9.5, // ignored for uniformOut[11] since count === 2
          widthM: 250, // clamps to 48
          lengthM: 1, // clamps to 4
          intensity: 4.0, // clamps to 1.5
          boostFactor: 3.0, // clamps to 1.5 -> * (1 + 1.5 * 0.4) = 2.4
        },
        // Third accepted node: huge finite velocity 1e308 (tests overflow-safe hypot3)
        {
          pos: { ts0: 0, s: 60, u: -150, h: 25 },
          velS: 1e308,
          velU: 1e308,
          velH: 0,
          rollRad: -0,
          widthM: Number.NaN, // clamp fallback -> 0.5
          lengthM: Number.NEGATIVE_INFINITY, // clamp fallback -> 4
          intensity: 0.5,
          boostFactor: Number.NaN, // clamp fallback -> 0
        },
        // Rejected: overflowing velocity hypot(1.5e308, 1.5e308, 0) = +Infinity
        {
          pos: { ts0: 0, s: 60, u: 0, h: 25 },
          velS: 1.5e308,
          velU: 1.5e308,
          velH: 0,
          rollRad: 0,
          widthM: 6,
          lengthM: 30,
          intensity: 0.9,
          boostFactor: 0.5,
        },
        // Rejected: NaN RingPos
        {
          pos: { ts0: 0, s: Number.NaN, u: 0, h: 25 },
          velS: 80,
          velU: 0,
          velH: 0,
          rollRad: 0,
          widthM: 6,
          lengthM: 30,
          intensity: 0.9,
          boostFactor: 0.5,
        },
      ];

      const crafts: SlipstreamCraftInput[] = [
        { tier: 'none', speedMps: 200, boostActive: true },
        { tier: 'suit', speedMps: 0.5, boostActive: false },
        { tier: 'flycycle', speedMps: 145, boostActive: false },
        { tier: 'ship', speedMps: 25_000, boostActive: true },
      ];
      for (const craft of crafts) {
        for (const timeS of [-0, 0, 27.5, Number.NaN, Number.POSITIVE_INFINITY]) {
          for (const reducedMotion of [false, true]) {
            compareWasmVsTs(edgeNodes, ring, viewPos, craft, timeS, reducedMotion);
          }
        }
      }
    }
  });

  it('handles vacuum/star-tint/sentinel/multi-chunk (> 512 nodes) edge cases and 200 randomized fuzz trials identically', () => {
    const ring = debugRing();
    const tiles = ring.circumferenceM / TILE_BASE_M;
    const viewPos: RingPos = { ts0: tiles - 2, s: 10, u: 0, h: 80 };
    const craft: SlipstreamCraftInput = { tier: 'ship', speedMps: 600, boostActive: true };

    // 1. Vacuum without boost -> skipped; vacuum with boost -> ok; corrupted star RGB -> fallback 1
    const simpleNode: SlipstreamNodeRenderInput[] = [
      {
        pos: { ts0: 0, s: 20, u: 50, h: 85 },
        velS: 120,
        velU: 5,
        velH: 0,
        rollRad: -0,
        widthM: 8,
        lengthM: 70,
        intensity: 0.9,
        boostFactor: 0.6,
      },
    ];
    const vacuumRing: RingSpec = {
      ...ring,
      atmosphere: { ...ring.atmosphere, density: 0 },
      star: { ...ring.star, colorRGB: [Number.NaN, 5.0, -2.0] },
    };
    compareWasmVsTs(
      simpleNode,
      vacuumRing,
      viewPos,
      { tier: 'ship', speedMps: 400, boostActive: false },
      5,
      false,
    );
    compareWasmVsTs(simpleNode, vacuumRing, viewPos, craft, 5, false);

    // 2. All nodes culled -> reason 'empty' and buffers untouched (sentinels preserved!)
    const allCulled: SlipstreamNodeRenderInput[] = [
      null as unknown as SlipstreamNodeRenderInput,
      { pos: null } as unknown as SlipstreamNodeRenderInput,
      {
        pos: { ts0: 500, s: 0, u: 0, h: 80 },
        velS: 100,
        velU: 0,
        velH: 0,
        rollRad: 0.5,
        widthM: 6,
        lengthM: 40,
        intensity: 1,
        boostFactor: 0,
      },
    ];
    compareWasmVsTs(allCulled, ring, viewPos, craft, 10, false, -555.75);

    // 3. Multi-chunk (> 512 nodes): 1,180 culled + 20 valid seam-wrapped nodes -> caps at 16 (48 instances)
    const manyNodes: SlipstreamNodeRenderInput[] = [];
    for (let i = 0; i < 1_180; i++) {
      manyNodes.push({
        pos: { ts0: 5_000 + i * 3, s: 0, u: i % 2 === 0 ? 9_000 : 0, h: 80 },
        velS: 100,
        velU: 0,
        velH: 0,
        rollRad: 0.3,
        widthM: 5,
        lengthM: 50,
        intensity: i % 4 === 0 ? 0.01 : 0.9,
        boostFactor: 0.5,
      });
    }
    for (let j = 0; j < 20; j++) {
      manyNodes.push({
        pos: { ts0: j % 3, s: 5 + j * 2, u: (j - 10) * 60, h: 70 + j * 8 },
        velS: 150 - j * 3,
        velU: (j - 10) * 4,
        velH: (j - 10) * 0.5,
        rollRad: (j - 10) * 0.08,
        widthM: 3 + j * 1.5,
        lengthM: 25 + j * 12,
        intensity: 0.3 + j * 0.05,
        boostFactor: j * 0.07,
      });
    }
    compareWasmVsTs(manyNodes, ring, viewPos, craft, 33.25, false);
    compareWasmVsTs(manyNodes, ring, viewPos, craft, 33.25, true);

    // 4. 200 deterministic randomized fuzz trials across cylinder & ring presets
    const rng = makeRng(0x511b_cafe);
    const presetList: RingSpec[] = [
      { ...debugRing(16_384), circumferenceM: 16_384, radiusM: 16_384 / (2 * Math.PI) },
      debugRing(262_144),
      debugRing(),
      { ...debugRing(), circumferenceM: 942_477_796_076, radiusM: 1.5e11 },
    ];
    const tiers: Array<SlipstreamCraftInput['tier']> = ['suit', 'flycycle', 'ship'];

    for (let trial = 0; trial < 200; trial++) {
      const r = presetList[trial % presetList.length] ?? debugRing();
      const tCount = r.circumferenceM / TILE_BASE_M;
      const vp: RingPos = {
        ts0: trial % 3 === 0 ? 0 : trial % 3 === 1 ? tCount - 1 : Math.floor(rng() * tCount),
        s: rng() * 64,
        u: (rng() - 0.5) * 2_000,
        h: 10 + rng() * 600,
      };
      const cr: SlipstreamCraftInput = {
        tier: tiers[trial % tiers.length] ?? 'ship',
        speedMps: 5 + rng() * 1_500,
        boostActive: (trial & 1) === 1,
      };
      const nCount = 1 + Math.floor(rng() * 44);
      const ns: SlipstreamNodeRenderInput[] = [];
      for (let i = 0; i < nCount; i++) {
        const nearTiles = Math.floor((rng() - 0.5) * 160);
        ns.push({
          pos: {
            ts0: rng() < 0.04 ? Number.NaN : (vp.ts0 + nearTiles + tCount * 2) % tCount,
            s: rng() * 64,
            u: vp.u + (rng() - 0.5) * 10_000,
            h: vp.h + (rng() - 0.5) * 1_500,
          },
          velS: rng() < 0.04 ? Number.NaN : (rng() - 0.5) * 400,
          velU: (rng() - 0.5) * 100,
          velH: (rng() - 0.5) * 40,
          rollRad: rng() < 0.05 ? Number.NaN : (rng() - 0.5) * 3.5,
          widthM: rng() * 60,
          lengthM: rng() * 500,
          intensity: rng() < 0.08 ? rng() * 0.03 : rng() * 2.0,
          boostFactor: rng() * 2.0,
        });
      }
      compareWasmVsTs(ns, r, vp, cr, rng() * 1_000, (trial & 2) !== 0);
    }
  });

  it('meets Rule-9 CPU packing budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing(262_144);
    const tiles = ring.circumferenceM / TILE_BASE_M;
    const viewPos: RingPos = { ts0: tiles - 2, s: 32, u: 0, h: 120 };
    const craft: SlipstreamCraftInput = { tier: 'ship', speedMps: 680, boostActive: true };

    // 512-node traffic stream: mostly distant/culled + 16 seam-wrapped near-camera nodes
    const rng = makeRng(0xbeef_1337);
    const stream512: SlipstreamNodeRenderInput[] = [];
    for (let i = 0; i < 512; i++) {
      const inRange = i >= 496;
      stream512.push({
        pos: {
          ts0: inRange ? i % 4 : (100 + i * 7) % tiles,
          s: rng() * 64,
          u: inRange ? (rng() - 0.5) * 1_200 : (rng() - 0.5) * 3_500,
          h: 80 + rng() * 400,
        },
        velS: 120 + rng() * 400,
        velU: (rng() - 0.5) * 60,
        velH: (rng() - 0.5) * 20,
        rollRad: (rng() - 0.5) * 1.2,
        widthM: 4 + rng() * 20,
        lengthM: 25 + rng() * 180,
        intensity: 0.4 + rng() * 1.0,
        boostFactor: rng() * 1.4,
      });
    }
    const flat512 = packFlatFromNodes(stream512);
    const uniforms = new Float32Array(CRAFT_SLIPSTREAM_UNIFORM_FLOATS);
    const storage = new Float32Array(CRAFT_SLIPSTREAM_STORAGE_FLOATS);
    const CALLS_PER_ROUND = 64;

    setCraftSlipstreamWasmFallbackForTest(false);
    expect(isCraftSlipstreamWasmActive()).toBe(true);
    const objWasm = await measureBudget(
      () => {
        for (let k = 0; k < CALLS_PER_ROUND; k++) {
          packCraftSlipstreamInto(
            uniforms,
            storage,
            stream512,
            ring,
            viewPos,
            craft,
            10 + k * 0.016,
            false,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    const flatWasm = await measureBudget(
      () => {
        for (let k = 0; k < CALLS_PER_ROUND; k++) {
          packCraftSlipstreamFlatWasm(
            uniforms,
            storage,
            flat512.data,
            flat512.valid,
            512,
            ring,
            ring.circumferenceM,
            ring.radiusM,
            viewPos,
            3,
            craft.speedMps,
            craft.boostActive,
            10 + k * 0.016,
            false,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    setCraftSlipstreamWasmFallbackForTest(true);
    const objTs = await measureBudget(
      () => {
        for (let k = 0; k < CALLS_PER_ROUND; k++) {
          packCraftSlipstreamInto(
            uniforms,
            storage,
            stream512,
            ring,
            viewPos,
            craft,
            10 + k * 0.016,
            false,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );
    setCraftSlipstreamWasmFallbackForTest(false);

    const objWasmUs = (objWasm.ms / CALLS_PER_ROUND) * 1000;
    const flatWasmUs = (flatWasm.ms / CALLS_PER_ROUND) * 1000;
    const objTsUs = (objTs.ms / CALLS_PER_ROUND) * 1000;

    console.info(
      `[craft-slipstream wasm bench] 64x512 nodes: objWasm=${objWasm.ms.toFixed(3)}ms (${objWasmUs.toFixed(2)}us/call, norm=${objWasm.normalisedMs.toFixed(3)}ms) | flatWasm=${flatWasm.ms.toFixed(3)}ms (${flatWasmUs.toFixed(2)}us/call, norm=${flatWasm.normalisedMs.toFixed(3)}ms) | objTs=${objTs.ms.toFixed(3)}ms (${objTsUs.toFixed(2)}us/call, norm=${objTs.normalisedMs.toFixed(3)}ms) | runnerFactor=${objWasm.runnerFactor.toFixed(2)}`,
    );

    // Real budgets: <= 3.0 ms for 64x512 object packing, <= 1.5 ms for 64x512 flat batch packing.
    // Rule-9 CI timing tests fail only at 10x real budget on normalisedMs (never ratio assertions).
    expect(objWasm.normalisedMs).toBeLessThan(30);
    expect(flatWasm.normalisedMs).toBeLessThan(15);
    expect(objTs.normalisedMs).toBeLessThan(80);
    expect(MAX_SLIPSTREAM_NODES).toBe(16);
  });
});
