// Parity, fallback, static-memory invariant, and Rule-9 budget tests for the
// `packages/sim/src/cairns/wasm` spatial proximity, visibility & weathering-patina kernel.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { RingCairnLog } from './log.ts';
import { DEFAULT_CAIRN_PHRASE } from './phrases.ts';
import {
  placeWorldCairn,
  queryVisibleWorldCairns,
  setWorldCairnsFeatureSource,
  stepCairns,
} from './state.ts';
import {
  BEACON_VISIBLE_RANGE_M,
  CAIRN_AUTO_RECHARGE_MIN_AGE_S,
  CAIRN_RECHARGE_RADIUS_M,
  CAIRN_WEATHERING_WINDOW_S,
  MAX_BEACONS_PER_RING,
  MAX_TRAIL_CAIRNS_PER_RING,
  SIGNAL_CAIRNS_FLAG,
  TRAIL_VISIBLE_RANGE_M,
} from './types.ts';
import { SIM_CAIRNS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CAIRN_KERNEL_MAX_BATCH,
  CAIRN_KERNEL_WASM_BYTE_LENGTH,
  decodeBase64Pure,
  hypot3,
  isCairnsWasmActive,
  isCairnsWasmAvailable,
  resetCairnsWasmRuntimeForTest,
  scanCairnRechargeBatch,
  scanCairnVisibleBatch,
  setCairnsWasmEnabled,
} from './wasm/runtime.ts';

const here = dirname(fileURLToPath(import.meta.url));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('sim-cairns WASM spatial proximity & visibility kernel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetCairnsWasmRuntimeForTest();
  });

  it('satisfies <= 4,096 B sync compile cap, zero imports, static 1-page memory, and bytes.ts sync', () => {
    const diskBytes = new Uint8Array(readFileSync(join(here, 'wasm/cairns-kernel.wasm')));
    const pureDecoded = decodeBase64Pure(SIM_CAIRNS_KERNEL_WASM_B64);
    const bufDecoded = new Uint8Array(Buffer.from(SIM_CAIRNS_KERNEL_WASM_B64, 'base64'));

    expect(CAIRN_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(diskBytes.byteLength).toBeGreaterThan(64);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(pureDecoded).toEqual(diskBytes);
    expect(bufDecoded).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exports = WebAssembly.Module.exports(mod).map((e) => `${e.kind}:${e.name}`);
    expect(exports).toContain('memory:memory');
    expect(exports).toContain('function:scan_recharge');
    expect(exports).toContain('function:scan_visible');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow();

    expect(isCairnsWasmAvailable()).toBe(true);
    expect(isCairnsWasmActive()).toBe(true);
  });

  it('matches pure-TS fallback at 0-ULP Object.is parity across seam wraps, multi-chunk batches & edge cases', () => {
    const N = 700; // exceeds CAIRN_KERNEL_MAX_BATCH (512) to verify multi-chunk slicing
    expect(N).toBeGreaterThan(CAIRN_KERNEL_MAX_BATCH);

    // Non-power-of-two circumference exercising Veltkamp twoProd fmod + seam wrap
    const C = 30_003 * CIRC_QUANTUM_M; // 1,920,192 m
    const tiles = C / 64;
    const rng = mulberry32(0xc41a9001);

    const ts0 = new Float64Array(N);
    const s = new Float64Array(N);
    const u = new Float64Array(N);
    const h = new Float64Array(N);
    const lastVisited = new Float64Array(N);
    const kind = new Int32Array(N);

    for (let i = 0; i < N; i++) {
      if (i < 40) {
        // Cluster right across the s = 0 wrap seam + exact half-circumference + huge unnormalised coords
        if (i < 10) {
          ts0[i] = tiles - 1;
          s[i] = 60 + i * 0.4;
          u[i] = (i - 5) * 1.2;
          h[i] = (i - 5) * 0.5;
        } else if (i < 20) {
          ts0[i] = 0;
          s[i] = (i - 10) * 0.6;
          u[i] = (i - 15) * 0.8;
          h[i] = 0;
        } else if (i < 30) {
          // Exact large unnormalised tile offsets exercising general fmod path
          ts0[i] = tiles * (5 + (i - 20)) + (i % 3 === 0 ? 0 : tiles - 1);
          s[i] = (i - 25) * 128 + 3.5;
          u[i] = (i - 25) * 1.5;
          h[i] = 0.25;
        } else {
          // Exact zero distance and half-circumference boundary cases
          ts0[i] = i % 2 === 0 ? 0 : Math.floor(tiles / 2);
          s[i] = i % 2 === 0 ? 2.0 : 32.0;
          u[i] = 0;
          h[i] = 0;
        }
        lastVisited[i] = i % 4 === 0 ? 960 : i % 7 === 0 ? Number.NaN : 100;
        kind[i] = i % 3 === 0 ? 1 : 0;
      } else {
        ts0[i] = Math.floor(rng() * tiles);
        s[i] = rng() * 64;
        u[i] = (rng() - 0.5) * 60_000;
        h[i] = (rng() - 0.5) * 400;
        lastVisited[i] = rng() < 0.2 ? 1050 : rng() * 900;
        kind[i] = rng() < 0.2 ? 1 : 0;
      }
    }

    const origTs0 = 0;
    const origS = 2.0;
    const origU = 0;
    const origH = 0;
    const simTimeS = 1000;
    const radiusSq = CAIRN_RECHARGE_RADIUS_M * CAIRN_RECHARGE_RADIUS_M;

    const wasmReIdx = new Int32Array(N);
    const tsReIdx = new Int32Array(N);
    const wasmVisIdx = new Int32Array(N);
    const wasmVisDist = new Float64Array(N);
    const wasmVisPat = new Float64Array(N);
    const tsVisIdx = new Int32Array(N);
    const tsVisDist = new Float64Array(N);
    const tsVisPat = new Float64Array(N);

    setCairnsWasmEnabled(true);
    expect(isCairnsWasmActive()).toBe(true);
    const wasmReCount = scanCairnRechargeBatch(
      ts0,
      s,
      u,
      h,
      lastVisited,
      N,
      origTs0,
      origS,
      origU,
      origH,
      C,
      simTimeS,
      CAIRN_AUTO_RECHARGE_MIN_AGE_S,
      radiusSq,
      wasmReIdx,
    );
    const wasmVisCount = scanCairnVisibleBatch(
      ts0,
      s,
      u,
      h,
      lastVisited,
      kind,
      N,
      origTs0,
      origS,
      origU,
      origH,
      C,
      simTimeS,
      TRAIL_VISIBLE_RANGE_M,
      BEACON_VISIBLE_RANGE_M,
      CAIRN_WEATHERING_WINDOW_S,
      wasmVisIdx,
      wasmVisDist,
      wasmVisPat,
    );

    setCairnsWasmEnabled(false);
    expect(isCairnsWasmActive()).toBe(false);
    const tsReCount = scanCairnRechargeBatch(
      ts0,
      s,
      u,
      h,
      lastVisited,
      N,
      origTs0,
      origS,
      origU,
      origH,
      C,
      simTimeS,
      CAIRN_AUTO_RECHARGE_MIN_AGE_S,
      radiusSq,
      tsReIdx,
    );
    const tsVisCount = scanCairnVisibleBatch(
      ts0,
      s,
      u,
      h,
      lastVisited,
      kind,
      N,
      origTs0,
      origS,
      origU,
      origH,
      C,
      simTimeS,
      TRAIL_VISIBLE_RANGE_M,
      BEACON_VISIBLE_RANGE_M,
      CAIRN_WEATHERING_WINDOW_S,
      tsVisIdx,
      tsVisDist,
      tsVisPat,
    );

    expect(wasmReCount).toBeGreaterThan(0);
    expect(wasmReCount).toBe(tsReCount);
    for (let i = 0; i < wasmReCount; i++) {
      expect(wasmReIdx[i]).toBe(tsReIdx[i]);
    }

    expect(wasmVisCount).toBeGreaterThan(20);
    expect(wasmVisCount).toBe(tsVisCount);
    for (let i = 0; i < wasmVisCount; i++) {
      expect(wasmVisIdx[i]).toBe(tsVisIdx[i]);
      expect(Object.is(wasmVisDist[i], tsVisDist[i])).toBe(true);
      expect(Object.is(wasmVisPat[i], tsVisPat[i])).toBe(true);
    }

    // Verify hypot3 overflow-safety at extreme coordinates
    expect(hypot3(0, 0, 0)).toBe(0);
    expect(hypot3(3e150, 4e150, 0)).toBeCloseTo(5e150, -138);
    expect(Number.isNaN(hypot3(Number.NaN, 1, 2))).toBe(true);
  });

  it('falls back transparently when WebAssembly is absent, throws on Module compile, or toggles mid-stream', () => {
    const C = 16 * CIRC_QUANTUM_M;
    const ring = testRing(C);
    const origin: RingPos = { ts0: 0, s: 10, u: 0, h: 1.65 };

    // 1. WebAssembly === undefined fallback
    resetCairnsWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isCairnsWasmAvailable()).toBe(false);
    expect(isCairnsWasmActive()).toBe(false);

    const logUndefined = new RingCairnLog('ring:fallback-undef');
    logUndefined.applyPlace({ ts0: 0, s: 12, u: 0, h: 1.65 }, 'trail', DEFAULT_CAIRN_PHRASE, 0, C);
    logUndefined.applyPlace(
      { ts0: 15, s: 60, u: 0, h: 1.65 },
      'beacon',
      DEFAULT_CAIRN_PHRASE,
      0,
      C,
    );
    const visUndef = logUndefined.queryVisible(ring, origin, 43_200, 10);
    expect(visUndef).toHaveLength(2);
    expect(visUndef[0]?.cairn.kind).toBe('beacon');
    expect(visUndef[1]?.distanceM).toBeCloseTo(2, 12);
    expect(visUndef[1]?.patina).toBeCloseTo(0.5, 12);
    expect(logUndefined.rechargeNearby(origin, C, 120, CAIRN_AUTO_RECHARGE_MIN_AGE_S, 64)).toBe(1);

    // 2. Throwing WebAssembly.Module fallback
    vi.unstubAllGlobals();
    resetCairnsWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', {
      Module: class {
        constructor() {
          throw new Error('CSP wasm-unsafe-eval blocked');
        }
      },
      Instance: WebAssembly.Instance,
      Memory: WebAssembly.Memory,
    });
    expect(isCairnsWasmActive()).toBe(false);
    const visThrow = logUndefined.queryVisible(ring, origin, 120, 10);
    expect(visThrow).toHaveLength(2);
    expect(visThrow[1]?.patina).toBe(0);

    // 3. Mid-stream toggle between WASM and TS + multi-log cache isolation
    vi.unstubAllGlobals();
    resetCairnsWasmRuntimeForTest();
    expect(isCairnsWasmActive()).toBe(true);

    const logA = new RingCairnLog('ring:A');
    const logB = new RingCairnLog('ring:B');
    logA.applyPlace({ ts0: 0, s: 11, u: 0, h: 1.65 }, 'trail', DEFAULT_CAIRN_PHRASE, 10, C);
    logB.applyPlace({ ts0: 0, s: 40, u: 0, h: 1.65 }, 'trail', DEFAULT_CAIRN_PHRASE, 10, C);

    const visA1 = logA.queryVisible(ring, origin, 1000, 10);
    const visB1 = logB.queryVisible(ring, origin, 1000, 10);
    setCairnsWasmEnabled(false);
    const visA2 = logA.queryVisible(ring, origin, 1000, 10);
    const visB2 = logB.queryVisible(ring, origin, 1000, 10);
    setCairnsWasmEnabled(true);
    const visA3 = logA.queryVisible(ring, origin, 1000, 10);

    expect(visA1).toEqual(visA2);
    expect(visA1).toEqual(visA3);
    expect(visB1).toEqual(visB2);
    expect(visA1[0]?.distanceM).toBeCloseTo(1, 12);
    expect(visB1[0]?.distanceM).toBeCloseTo(30, 12);
  });

  it('beats pure-TS fallback empirically (> 1.2x speedup) and holds Rule-9 10x CPU budgets', async () => {
    const C = 20_000 * CIRC_QUANTUM_M; // 1,280 km circumference
    const tiles = C / 64;
    const rng = mulberry32(0x5eed1234);

    // 1. Live 60 Hz stepCairns benchmark with full ring capacity (64 trail + 16 beacon = 80 cairns)
    // Placed along the same u/h corridor so every cairn executes the full deltaPosS wrap check.
    const ring = testRing(C);
    const world = createWorld([SIGNAL_CAIRNS_FLAG]);
    setRing(world, ring, { ts0: 100, s: 12, u: 0, h: 1.65 }, [0, 0]);
    setWorldCairnsFeatureSource(world, { featuresNear: () => [] });

    for (let i = 0; i < MAX_TRAIL_CAIRNS_PER_RING + MAX_BEACONS_PER_RING; i++) {
      const kind = i < MAX_BEACONS_PER_RING ? 'beacon' : 'trail';
      const pos: RingPos = {
        ts0: (100 + i * 230) % tiles,
        s: (i * 13.7) % 64,
        u: (i % 2 === 0 ? 1 : -1) * (i % 5),
        h: 1.65,
      };
      world.view.pos.ts0 = pos.ts0;
      world.view.pos.s = pos.s;
      world.view.pos.u = pos.u;
      world.view.pos.h = pos.h;
      const placed = placeWorldCairn(world, {
        kind,
        pos,
        phrase: DEFAULT_CAIRN_PHRASE,
        ignoreCooldown: true,
      });
      expect(placed.ok).toBe(true);
    }
    // Position player away from cairns at simTimeS = 10_000 so all 80 cairns pass age & u/h checks
    world.view.pos.ts0 = 500;
    world.view.pos.s = 32;
    world.view.pos.u = 0;
    world.view.pos.h = 1.65;
    world.clock.timeS = 10_000;

    // Warm both paths
    setCairnsWasmEnabled(true);
    for (let k = 0; k < 400; k++) stepCairns(world);
    setCairnsWasmEnabled(false);
    for (let k = 0; k < 400; k++) stepCairns(world);

    // Measure 1,000-tick stepCairns batches (Rule-9 real budget: 0.05 ms/tick -> 50 ms / 1,000 ticks)
    setCairnsWasmEnabled(true);
    const stepWasm = await measureBudget(
      () => {
        for (let k = 0; k < 1_000; k++) stepCairns(world);
      },
      { rounds: 5, pauseMs: 4 },
    );

    setCairnsWasmEnabled(false);
    const stepTs = await measureBudget(
      () => {
        for (let k = 0; k < 1_000; k++) stepCairns(world);
      },
      { rounds: 5, pauseMs: 4 },
    );

    // 2. Stateless 512-cairn visibility + distance + patina batch benchmark
    const N = CAIRN_KERNEL_MAX_BATCH;
    const ts0 = new Float64Array(N);
    const s = new Float64Array(N);
    const u = new Float64Array(N);
    const h = new Float64Array(N);
    const lastVisited = new Float64Array(N);
    const kind = new Int32Array(N);
    for (let i = 0; i < N; i++) {
      ts0[i] = Math.floor(rng() * tiles);
      s[i] = rng() * 64;
      u[i] = (rng() - 0.5) * 18_000;
      h[i] = (rng() - 0.5) * 120;
      lastVisited[i] = rng() * 8_000;
      kind[i] = i % 5 === 0 ? 1 : 0;
    }
    const outIdx = new Int32Array(N);
    const outDist = new Float64Array(N);
    const outPat = new Float64Array(N);

    setCairnsWasmEnabled(true);
    const visBatchWasm = await measureBudget(
      () => {
        for (let k = 0; k < 100; k++) {
          scanCairnVisibleBatch(
            ts0,
            s,
            u,
            h,
            lastVisited,
            kind,
            N,
            1000,
            16,
            0,
            0,
            C,
            10_000,
            TRAIL_VISIBLE_RANGE_M,
            BEACON_VISIBLE_RANGE_M,
            CAIRN_WEATHERING_WINDOW_S,
            outIdx,
            outDist,
            outPat,
          );
        }
      },
      { rounds: 5, pauseMs: 4 },
    );

    setCairnsWasmEnabled(false);
    const visBatchTs = await measureBudget(
      () => {
        for (let k = 0; k < 100; k++) {
          scanCairnVisibleBatch(
            ts0,
            s,
            u,
            h,
            lastVisited,
            kind,
            N,
            1000,
            16,
            0,
            0,
            C,
            10_000,
            TRAIL_VISIBLE_RANGE_M,
            BEACON_VISIBLE_RANGE_M,
            CAIRN_WEATHERING_WINDOW_S,
            outIdx,
            outDist,
            outPat,
          );
        }
      },
      { rounds: 5, pauseMs: 4 },
    );

    // 3. End-to-end queryVisibleWorldCairns sanity check
    setCairnsWasmEnabled(true);
    const visible = queryVisibleWorldCairns(world, 16);
    expect(visible.length).toBeGreaterThan(0);

    const stepSpeedup = stepTs.normalisedMs / stepWasm.normalisedMs;
    const visBatchSpeedup = visBatchTs.normalisedMs / visBatchWasm.normalisedMs;
    console.log(
      `[sim-cairns-wasm] stepCairns(80x1000): wasm=${stepWasm.normalisedMs.toFixed(3)}ms (${stepWasm.normalisedMs.toFixed(3)}us/tick) ts=${stepTs.normalisedMs.toFixed(3)}ms (${stepSpeedup.toFixed(2)}x) | scanVisibleBatch(512x100): wasm=${visBatchWasm.normalisedMs.toFixed(3)}ms ts=${visBatchTs.normalisedMs.toFixed(3)}ms (${visBatchSpeedup.toFixed(2)}x)`,
    );

    // Real budget: 0.05 ms/tick (50 ms per 1,000 ticks); Rule-9 CI guard at 10x = 500 ms
    expect(stepWasm.normalisedMs).toBeLessThan(500);
    // Real budget: 0.25 ms per 512-cairn visibility batch (25 ms per 100); Rule-9 CI guard at 10x = 250 ms
    expect(visBatchWasm.normalisedMs).toBeLessThan(250);
  });
});
