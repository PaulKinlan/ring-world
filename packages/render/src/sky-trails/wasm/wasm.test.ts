import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS, emptyViewState, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../../debug/ring.ts';
import {
  packSkyTrailsInto,
  SKY_TRAIL_MAX_NODES,
  SKY_TRAIL_MAX_RANGE_M,
  SKY_TRAIL_NODE_FLOATS,
  SKY_TRAIL_STORAGE_FLOATS,
  SKY_TRAIL_UNIFORM_FLOATS,
  type SkyTrailNodeInput,
} from '../trails.ts';
import { SKY_TRAILS_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeSkyTrailsWasmBase64,
  deltaPosSWasm,
  isSkyTrailsWasmActive,
  packSkyTrailsFlatWasm,
  resetSkyTrailsWasmForTest,
  SKY_TRAIL_WASM_NODE_STRIDE_F64,
  setSkyTrailsWasmFallbackForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmFilePath = join(wasmDir, 'trails-kernel.wasm');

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

function packFlatFromNodes(nodes: readonly SkyTrailNodeInput[]): {
  data: Float64Array;
  kinds: Uint8Array;
} {
  const data = new Float64Array(nodes.length * SKY_TRAIL_WASM_NODE_STRIDE_F64);
  const kinds = new Uint8Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const base = i * SKY_TRAIL_WASM_NODE_STRIDE_F64;
    if (
      !n?.pos ||
      typeof n.pos.ts0 !== 'number' ||
      typeof n.pos.s !== 'number' ||
      typeof n.pos.u !== 'number' ||
      typeof n.pos.h !== 'number'
    ) {
      kinds[i] = 255;
      continue;
    }
    kinds[i] = n.kind === 'glider' ? 1 : 0;
    data[base] = n.pos.ts0;
    data[base + 1] = n.pos.s;
    data[base + 2] = n.pos.u;
    data[base + 3] = n.pos.h;
    data[base + 4] = typeof n.tanS === 'number' ? n.tanS : Number.NaN;
    data[base + 5] = typeof n.tanU === 'number' ? n.tanU : Number.NaN;
    data[base + 6] = typeof n.tanH === 'number' ? n.tanH : Number.NaN;
    data[base + 7] = typeof n.lengthM === 'number' ? n.lengthM : Number.NaN;
    data[base + 8] = typeof n.widthM === 'number' ? n.widthM : Number.NaN;
    data[base + 9] = typeof n.curveU === 'number' ? n.curveU : Number.NaN;
    data[base + 10] = typeof n.intensity === 'number' ? n.intensity : Number.NaN;
    data[base + 11] = typeof n.phaseSeed === 'number' ? n.phaseSeed : 0;
  }
  return { data, kinds };
}

function compareWasmVsTs(
  nodes: readonly SkyTrailNodeInput[],
  ring: RingSpec,
  view: ReturnType<typeof emptyViewState>,
  timeS: number,
  reducedMotion: boolean,
  sentinelFill = -777.25,
): void {
  const uWasm = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
  const sWasm = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
  const uTs = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
  const sTs = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
  uWasm.fill(sentinelFill);
  sWasm.fill(sentinelFill);
  uTs.fill(sentinelFill);
  sTs.fill(sentinelFill);

  setSkyTrailsWasmFallbackForTest(false);
  expect(isSkyTrailsWasmActive()).toBe(true);
  const rWasm = packSkyTrailsInto(uWasm, sWasm, nodes, ring, view, timeS, reducedMotion);

  setSkyTrailsWasmFallbackForTest(true);
  const rTs = packSkyTrailsInto(uTs, sTs, nodes, ring, view, timeS, reducedMotion);
  setSkyTrailsWasmFallbackForTest(false);

  expect(rWasm).toEqual(rTs);
  expect(Array.from(f32Bits(uWasm))).toEqual(Array.from(f32Bits(uTs)));
  expect(Array.from(f32Bits(sWasm))).toEqual(Array.from(f32Bits(sTs)));

  // Also verify flat typed-array batch entrypoint produces identical bits when circM > 0 & nodes non-empty.
  if (
    ring &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0 &&
    Array.isArray(nodes) &&
    nodes.length > 0
  ) {
    const uFlat = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
    const sFlat = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
    uFlat.fill(sentinelFill);
    sFlat.fill(sentinelFill);
    const flat = packFlatFromNodes(nodes);
    const flatCount = packSkyTrailsFlatWasm(
      uFlat,
      sFlat,
      flat.data,
      flat.kinds,
      nodes.length,
      ring.circumferenceM,
      view.ts0,
      view.s,
      view.u,
      timeS,
      reducedMotion,
    );
    expect(flatCount).toBe(rTs.instances);
    expect(Array.from(f32Bits(uFlat))).toEqual(Array.from(f32Bits(uTs)));
    expect(Array.from(f32Bits(sFlat))).toEqual(Array.from(f32Bits(sTs)));
  }
}

describe('sky-trails WAT/WASM kernel', () => {
  afterEach(() => {
    setSkyTrailsWasmFallbackForTest(false);
    resetSkyTrailsWasmForTest();
  });

  it('meets <= 4,096 B budget, 0 imports, fixed 1-page static memory, and atob-free B64 parity', () => {
    const diskBytes = new Uint8Array(readFileSync(wasmFilePath));
    const decoded = decodeSkyTrailsWasmBase64(SKY_TRAILS_KERNEL_WASM_B64);
    expect(Buffer.compare(diskBytes, decoded)).toBe(0);
    expect(decoded.byteLength).toBeGreaterThan(0);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['deltaPosS', 'mem', 'packTrailChunk', 'packTrailUniforms']);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    // Static maximum of 1 page guarantees zero memory.grow at runtime.
    expect(() => mem.grow(1)).toThrow(RangeError);
    expect(isSkyTrailsWasmActive()).toBe(true);
  });

  it('falls back seamlessly to pure TS when WebAssembly is missing or throws', () => {
    const ring = debugRing();
    const view = emptyViewState();
    view.ts0 = 10;
    view.s = 25;
    view.u = -100;
    view.h = 40;

    const nodes: SkyTrailNodeInput[] = [
      {
        pos: { ts0: 120, s: 12.5, u: 450, h: 3200 },
        tanS: 0.8,
        tanU: -0.6,
        tanH: 0.05,
        lengthM: 14_000,
        widthM: 52,
        curveU: -850,
        intensity: 1.15,
        kind: 'glider',
        phaseSeed: 3.5,
      },
    ];

    const uRef = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
    const sRef = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
    const rRef = packSkyTrailsInto(uRef, sRef, nodes, ring, view, 18.25, false);
    expect(rRef.instances).toBe(1);

    const origWasm = globalThis.WebAssembly;
    try {
      // Case 1: WebAssembly === undefined
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetSkyTrailsWasmForTest();
      expect(isSkyTrailsWasmActive()).toBe(false);

      const uNoWasm = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
      const sNoWasm = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
      const rNoWasm = packSkyTrailsInto(uNoWasm, sNoWasm, nodes, ring, view, 18.25, false);
      expect(rNoWasm).toEqual(rRef);
      expect(Array.from(f32Bits(uNoWasm))).toEqual(Array.from(f32Bits(uRef)));
      expect(Array.from(f32Bits(sNoWasm))).toEqual(Array.from(f32Bits(sRef)));

      // Case 2: WebAssembly.Module throws (restricted CSP / workerd)
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          Module: () => {
            throw new Error('Wasm codegen disallowed');
          },
        },
        configurable: true,
        writable: true,
      });
      resetSkyTrailsWasmForTest();
      expect(isSkyTrailsWasmActive()).toBe(false);

      const uThrow = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
      const sThrow = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
      const rThrow = packSkyTrailsInto(uThrow, sThrow, nodes, ring, view, 18.25, false);
      expect(rThrow).toEqual(rRef);
      expect(Array.from(f32Bits(uThrow))).toEqual(Array.from(f32Bits(uRef)));
      expect(Array.from(f32Bits(sThrow))).toEqual(Array.from(f32Bits(sRef)));
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: origWasm,
        configurable: true,
        writable: true,
      });
      resetSkyTrailsWasmForTest();
    }
    expect(isSkyTrailsWasmActive()).toBe(true);
  });

  it('matches @arcward/core deltaPosS bit-for-bit across ring/cylinder presets, seams, multi-wraps, and non-finites', () => {
    const circumferences = [
      262_144, // O'Neill minimum quantum cylinder
      debugRing().circumferenceM, // Orbital ring (~6.29e6 m)
      25_132_741.228718344, // Non-power-of-2 cylinder
      942_477_796_076, // Great Ringworld (~1 AU radius)
      1_000_000, // Non-quantum round metric ring
      640, // Tiny 10-tile ring for dense seam hits
    ];

    for (const circM of circumferences) {
      const tiles = circM / TILE_BASE_M;
      const cases: Array<[number, number, number, number]> = [
        [0, 0, 0, 0],
        [-0, -0, 0, 0],
        [0, 0, -0, -0],
        [0, 10, tiles - 1, 54], // Wrap backward across ts0=0 seam
        [tiles - 1, 54, 0, 10], // Wrap forward across ts0=0 seam
        [0, 0, tiles / 2, 0], // Exact +C/2 boundary
        [tiles / 2, 0, 0, 0], // Exact -C/2 boundary -> +C/2
        [0, 0, -tiles / 2, 0], // Negative exact half-tile
        [0, 32, tiles / 2, 31.999999], // Just short of +C/2
        [0, 32, tiles / 2, 32.000001], // Just past +C/2 -> wraps negative
        [100, 17.25, 100 + tiles * 7 + 3, 17.25], // Multi-revolution positive wrap
        [100, 17.25, 100 - tiles * 19 - 5, 63.75], // Multi-revolution negative wrap
        [1e9, 0.125, 1e9 + tiles * 12345 + 2, 63.875], // Large base tile index
        [0, 0, Number.NaN, 0],
        [Number.NaN, 0, 0, 0],
        [0, Number.POSITIVE_INFINITY, 0, 0],
        [0, 0, Number.NEGATIVE_INFINITY, 0],
        [1e308, 0, -1e308, 0], // Subtraction overflow -> Inf % tiles = NaN
      ];

      for (const [aTs0, aS, bTs0, bS] of cases) {
        const expected = deltaPosS(
          { ts0: aTs0, s: aS, u: 0, h: 0 },
          { ts0: bTs0, s: bS, u: 0, h: 0 },
          circM,
        );
        const actual = deltaPosSWasm(aTs0, aS, bTs0, bS, circM);
        expect(actual).not.toBeNull();
        expect(Object.is(actual, expected)).toBe(true);
      }
    }

    // Invalid circumferences return NaN from raw kernel export
    expect(Number.isNaN(deltaPosSWasm(0, 0, 1, 0, 0))).toBe(true);
    expect(Number.isNaN(deltaPosSWasm(0, 0, 1, 0, -1000))).toBe(true);
    expect(Number.isNaN(deltaPosSWasm(0, 0, 1, 0, Number.NaN))).toBe(true);
    expect(Number.isNaN(deltaPosSWasm(0, 0, 1, 0, Number.POSITIVE_INFINITY))).toBe(true);
  });

  it('achieves exact bitwise Float32 parity across wrap seams, ribbon geometry/fade clamping, -0, NaN, and Infinity', () => {
    const presets: RingSpec[] = [
      debugRing(262_144), // Cylinder scale
      debugRing(), // Orbital ring
      { ...debugRing(), circumferenceM: 942_477_796_076 }, // Great Ringworld
      { ...debugRing(), circumferenceM: 1_000_000 }, // Non-quantum ring
    ];

    for (const ring of presets) {
      const tiles = ring.circumferenceM / TILE_BASE_M;
      const view = emptyViewState();
      view.ts0 = 0;
      view.s = 12;
      view.u = 0;
      view.h = 40;

      const edgeNodes: SkyTrailNodeInput[] = [
        // Backward wrap across ts0=0 seam (within 220 km)
        {
          pos: { ts0: tiles - 50, s: 44, u: -1500, h: 4200 },
          tanS: 0.96,
          tanU: 0.28,
          tanH: -0.04,
          lengthM: 28_000,
          widthM: 140,
          curveU: 1_850,
          intensity: 1.4,
          kind: 'cargo',
          phaseSeed: -42.5,
        },
        // Forward wrap with extreme clamps + undefined phaseSeed + negative zero fields
        {
          pos: { ts0: 25, s: 12, u: -0, h: -0 },
          tanS: -0,
          tanU: 3,
          tanH: 4,
          lengthM: 999_999, // clamps to 60_000
          widthM: 0.1, // clamps to 1.5
          curveU: -0, // normalizes to +0
          intensity: 9.5, // clamps to 2.0
          kind: 'glider',
          phaseSeed: undefined,
        },
        // NaN/Inf on widthM, curveU, phaseSeed, and one tangent axis (survives via fallback!)
        {
          pos: { ts0: 80, s: 5, u: 9_000, h: 1_200 },
          tanS: Number.NaN,
          tanU: Number.POSITIVE_INFINITY,
          tanH: -2.5,
          lengthM: 12_000,
          widthM: Number.NaN, // fallback 24
          curveU: Number.NEGATIVE_INFINITY, // fallback 0
          intensity: 0.85,
          kind: 'cargo',
          phaseSeed: Number.NaN, // fallback 0
        },
        // Exact boundary clamps: widthM > 180, curveU > 4000, phaseSeed < -100
        {
          pos: { ts0: tiles - 1, s: 63.5, u: 250, h: 6_500 },
          tanS: -1,
          tanU: -0.25,
          tanH: 0.125,
          lengthM: 1.0001, // barely > 1
          widthM: 500, // clamps to 180
          curveU: 99_999, // clamps to 4000
          intensity: 0.0201, // barely > 0.02
          kind: 'glider',
          phaseSeed: -999, // clamps to -100
        },
        // Rejected: intensity <= 0.02
        {
          pos: { ts0: 10, s: 0, u: 0, h: 3000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 10_000,
          widthM: 30,
          curveU: 0,
          intensity: 0.02,
          kind: 'cargo',
        },
        // Rejected: lengthM <= 1
        {
          pos: { ts0: 10, s: 0, u: 0, h: 3000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 1,
          widthM: 30,
          curveU: 0,
          intensity: 1,
          kind: 'cargo',
        },
        // Rejected: degenerate len2 <= 1e-8
        {
          pos: { ts0: 10, s: 0, u: 0, h: 3000 },
          tanS: 1e-4,
          tanU: 0,
          tanH: 0,
          lengthM: 10_000,
          widthM: 30,
          curveU: 0,
          intensity: 1,
          kind: 'glider',
        },
        // Rejected: overflowing tangent len2 = +Infinity
        {
          pos: { ts0: 10, s: 0, u: 0, h: 3000 },
          tanS: 1e200,
          tanU: 0,
          tanH: 0,
          lengthM: 10_000,
          widthM: 30,
          curveU: 0,
          intensity: 1,
          kind: 'glider',
        },
        // Rejected: out of 220 km range along u
        {
          pos: { ts0: 0, s: 12, u: SKY_TRAIL_MAX_RANGE_M + 1, h: 3000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 10_000,
          widthM: 30,
          curveU: 0,
          intensity: 1,
          kind: 'cargo',
        },
        // Accepted: right at exact 220 km range boundary along u
        {
          pos: { ts0: 0, s: 12, u: SKY_TRAIL_MAX_RANGE_M, h: 3000 },
          tanS: 0,
          tanU: 1,
          tanH: 0,
          lengthM: 8_000,
          widthM: 40,
          curveU: -4000,
          intensity: 0.75,
          kind: 'cargo',
          phaseSeed: -0,
        },
        // Rejected: NaN / Infinity RingPos fields
        {
          pos: { ts0: Number.NaN, s: 0, u: 0, h: 1000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 5000,
          widthM: 24,
          curveU: 0,
          intensity: 1,
          kind: 'cargo',
        },
        {
          pos: { ts0: 0, s: 0, u: 0, h: Number.POSITIVE_INFINITY },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 5000,
          widthM: 24,
          curveU: 0,
          intensity: 1,
          kind: 'glider',
        },
      ];

      for (const timeS of [-0, 0, 12.75, Number.NaN, Number.POSITIVE_INFINITY]) {
        for (const reducedMotion of [false, true]) {
          compareWasmVsTs(edgeNodes, ring, view, timeS, reducedMotion);
        }
      }
    }
  });

  it('handles adversarial view/ring/node/buffer edge cases and multi-chunk (> 512 nodes) saturation identically', () => {
    const ring = debugRing();
    const tiles = ring.circumferenceM / TILE_BASE_M;

    // 1. Non-finite view fields -> all nodes culled -> reason 'out-of-range' + uniforms zeroed
    const badView = emptyViewState();
    badView.ts0 = Number.NaN;
    badView.s = 0;
    badView.u = 0;
    compareWasmVsTs(
      [
        {
          pos: { ts0: 0, s: 10, u: 0, h: 2000 },
          tanS: 1,
          tanU: 0,
          tanH: 0,
          lengthM: 5000,
          widthM: 24,
          curveU: 0,
          intensity: 1,
          kind: 'cargo',
        },
      ],
      ring,
      badView,
      5,
      false,
    );

    // 2. Null/corrupted node entries & invalid circumference -> exact parity
    const validView = emptyViewState();
    validView.ts0 = tiles - 3;
    validView.s = 32;
    validView.u = -500;
    const corruptedNodes: SkyTrailNodeInput[] = [
      null as unknown as SkyTrailNodeInput,
      undefined as unknown as SkyTrailNodeInput,
      { pos: null } as unknown as SkyTrailNodeInput,
      {
        pos: { ts0: 2, s: 10, u: 100, h: 2500 },
        tanS: 1,
        tanU: 0.2,
        tanH: 0,
        lengthM: 12_000,
        widthM: null as unknown as number,
        curveU: 300,
        intensity: 1,
        kind: 'glider',
        phaseSeed: null as unknown as number,
      },
    ];
    compareWasmVsTs(corruptedNodes, ring, validView, 9.5, false);
    compareWasmVsTs(corruptedNodes, { ...ring, circumferenceM: Number.NaN }, validView, 9.5, false);

    // 3. Multi-chunk (> 512 nodes): 1,180 culled + 20 valid seam-wrapped trails -> caps cleanly at 16
    const manyNodes: SkyTrailNodeInput[] = [];
    for (let i = 0; i < 1_180; i++) {
      manyNodes.push({
        pos: { ts0: 10_000 + i * 5, s: 0, u: i % 3 === 0 ? 500_000 : 0, h: 4000 },
        tanS: 1,
        tanU: 0,
        tanH: 0,
        lengthM: i % 7 === 0 ? 0.5 : 10_000,
        widthM: 30,
        curveU: 100,
        intensity: i % 5 === 0 ? 0.01 : 0.9,
        kind: i % 2 === 0 ? 'cargo' : 'glider',
      });
    }
    for (let j = 0; j < 20; j++) {
      manyNodes.push({
        pos: { ts0: (j + 1) % tiles, s: (j * 3.25) % 64, u: -1000 + j * 120, h: 2000 + j * 150 },
        tanS: 0.9 - j * 0.02,
        tanU: -0.4 + j * 0.04,
        tanH: 0.03 * (j - 10),
        lengthM: 5_000 + j * 1_500,
        widthM: 18 + j * 4,
        curveU: (j - 10) * 210,
        intensity: 0.4 + j * 0.06,
        kind: j % 2 === 0 ? 'cargo' : 'glider',
        phaseSeed: j * 2.5 - 15,
      });
    }
    compareWasmVsTs(manyNodes, ring, validView, 42.125, false);
    compareWasmVsTs(manyNodes, ring, validView, 42.125, true);

    // 4. Undersized output buffers do not throw and match TS exactly
    const tinyU = new Float32Array(4);
    const tinyS = new Float32Array(7);
    const tinyUTs = new Float32Array(4);
    const tinySTs = new Float32Array(7);
    setSkyTrailsWasmFallbackForTest(false);
    const rTinyWasm = packSkyTrailsInto(tinyU, tinyS, manyNodes, ring, validView, 4.0, false);
    setSkyTrailsWasmFallbackForTest(true);
    const rTinyTs = packSkyTrailsInto(tinyUTs, tinySTs, manyNodes, ring, validView, 4.0, false);
    setSkyTrailsWasmFallbackForTest(false);
    expect(rTinyWasm).toEqual(rTinyTs);
    expect(rTinyWasm.instances).toBe(SKY_TRAIL_MAX_NODES);
    expect(Array.from(f32Bits(tinyU))).toEqual(Array.from(f32Bits(tinyUTs)));
    expect(Array.from(f32Bits(tinyS))).toEqual(Array.from(f32Bits(tinySTs)));
  });

  it('matches pure TS bit-for-bit across 200 deterministic randomized multi-preset fuzz scenarios', () => {
    const rng = makeRng(0x5a73_7a11);
    const circs = [262_144, debugRing().circumferenceM, 25_132_741.228718344, 942_477_796_076];

    for (let trial = 0; trial < 200; trial++) {
      const circM = circs[trial % circs.length] ?? 262_144;
      const ring: RingSpec = { ...debugRing(), circumferenceM: circM };
      const tiles = circM / TILE_BASE_M;

      const view = emptyViewState();
      view.ts0 = trial % 3 === 0 ? 0 : trial % 3 === 1 ? tiles - 1 : Math.floor(rng() * tiles);
      view.s = rng() * 64;
      view.u = (rng() - 0.5) * 40_000;
      view.h = 50 + rng() * 5_000;

      const nodeCount = 1 + Math.floor(rng() * 48);
      const nodes: SkyTrailNodeInput[] = [];
      for (let i = 0; i < nodeCount; i++) {
        const mode = rng();
        const nearOffsetTiles = Math.floor((rng() - 0.5) * 7_500);
        const ts0 =
          mode < 0.05
            ? Number.NaN
            : mode < 0.45
              ? (view.ts0 + nearOffsetTiles + tiles * 2) % tiles
              : Math.floor(rng() * tiles);
        nodes.push({
          pos: {
            ts0,
            s: rng() * 64,
            u: view.u + (rng() - 0.5) * 480_000,
            h: rng() * 12_000,
          },
          tanS: rng() < 0.05 ? Number.NaN : (rng() - 0.5) * 4,
          tanU: rng() < 0.05 ? Number.POSITIVE_INFINITY : (rng() - 0.5) * 4,
          tanH: (rng() - 0.5) * 0.6,
          lengthM: rng() < 0.1 ? rng() * 1.5 : rng() * 75_000,
          widthM: rng() < 0.05 ? Number.NaN : rng() * 240,
          curveU: (rng() - 0.5) * 10_000,
          intensity: rng() < 0.1 ? rng() * 0.04 : rng() * 2.5,
          kind: rng() < 0.5 ? 'cargo' : 'glider',
          phaseSeed: rng() < 0.15 ? undefined : (rng() - 0.5) * 260,
        });
      }

      const timeS = rng() < 0.08 ? Number.NaN : rng() * 3600;
      const reducedMotion = (trial & 1) === 1;
      compareWasmVsTs(nodes, ring, view, timeS, reducedMotion);
    }
  });

  it('meets Rule-9 CPU packing budgets via @arcward/perfkit measureBudget', async () => {
    const ring = debugRing();
    const tiles = ring.circumferenceM / TILE_BASE_M;
    const view = emptyViewState();
    view.ts0 = tiles - 5;
    view.s = 32;
    view.u = 0;
    view.h = 120;

    // 512-node Arch sky-traffic stream (mostly distant/out-of-range + seam-wrapped visible trails)
    const rng = makeRng(0xc0ffee42);
    const stream512: SkyTrailNodeInput[] = [];
    for (let i = 0; i < 512; i++) {
      const inRange = i >= 496;
      stream512.push({
        pos: {
          ts0: inRange ? (i % 8) + 1 : 20_000 + i * 25,
          s: rng() * 64,
          u: inRange ? (rng() - 0.5) * 80_000 : (rng() - 0.5) * 600_000,
          h: 1_500 + rng() * 8_000,
        },
        tanS: 0.7 + rng() * 0.3,
        tanU: (rng() - 0.5) * 0.6,
        tanH: (rng() - 0.5) * 0.08,
        lengthM: 8_000 + rng() * 25_000,
        widthM: 24 + rng() * 120,
        curveU: (rng() - 0.5) * 2_400,
        intensity: 0.5 + rng() * 1.2,
        kind: i % 2 === 0 ? 'cargo' : 'glider',
        phaseSeed: (rng() - 0.5) * 20,
      });
    }
    const flat512 = packFlatFromNodes(stream512);
    const uniforms = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
    const storage = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);

    const CALLS_PER_ROUND = 64;

    setSkyTrailsWasmFallbackForTest(false);
    expect(isSkyTrailsWasmActive()).toBe(true);
    const objWasm = await measureBudget(
      () => {
        for (let k = 0; k < CALLS_PER_ROUND; k++) {
          packSkyTrailsInto(uniforms, storage, stream512, ring, view, 12.5 + k * 0.016, false);
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    const flatWasm = await measureBudget(
      () => {
        for (let k = 0; k < CALLS_PER_ROUND; k++) {
          packSkyTrailsFlatWasm(
            uniforms,
            storage,
            flat512.data,
            flat512.kinds,
            512,
            ring.circumferenceM,
            view.ts0,
            view.s,
            view.u,
            12.5 + k * 0.016,
            false,
          );
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );

    setSkyTrailsWasmFallbackForTest(true);
    const objTs = await measureBudget(
      () => {
        for (let k = 0; k < CALLS_PER_ROUND; k++) {
          packSkyTrailsInto(uniforms, storage, stream512, ring, view, 12.5 + k * 0.016, false);
        }
      },
      { rounds: 9, warmups: 3, pauseMs: 0 },
    );
    setSkyTrailsWasmFallbackForTest(false);

    const objWasmPerCallUs = (objWasm.ms / CALLS_PER_ROUND) * 1000;
    const flatWasmPerCallUs = (flatWasm.ms / CALLS_PER_ROUND) * 1000;
    const objTsPerCallUs = (objTs.ms / CALLS_PER_ROUND) * 1000;

    console.info(
      `[sky-trails wasm bench] 64x512 nodes: objWasm=${objWasm.ms.toFixed(3)}ms (${objWasmPerCallUs.toFixed(2)}us/call, norm=${objWasm.normalisedMs.toFixed(3)}ms) | flatWasm=${flatWasm.ms.toFixed(3)}ms (${flatWasmPerCallUs.toFixed(2)}us/call, norm=${flatWasm.normalisedMs.toFixed(3)}ms) | objTs=${objTs.ms.toFixed(3)}ms (${objTsPerCallUs.toFixed(2)}us/call, norm=${objTs.normalisedMs.toFixed(3)}ms) | runnerFactor=${objWasm.runnerFactor.toFixed(2)}`,
    );

    // Real budgets: <= 3.0 ms for 64x512 object packing, <= 1.5 ms for 64x512 flat batch packing.
    // Rule-9 CI timing tests fail only at 10x real budget on normalisedMs (never ratio assertions).
    expect(objWasm.normalisedMs).toBeLessThan(30);
    expect(flatWasm.normalisedMs).toBeLessThan(15);
    expect(objTs.normalisedMs).toBeLessThan(50);
    expect(storage.length).toBe(SKY_TRAIL_MAX_NODES * SKY_TRAIL_NODE_FLOATS);
  });
});
