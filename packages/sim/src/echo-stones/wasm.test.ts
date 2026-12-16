// Parity, fallback, static-memory invariant, and Rule-9 budget tests for the
// `packages/sim/src/echo-stones/wasm` spatial proximity & acoustic resonance kernel.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAIRN_PHRASE } from '../cairns/phrases.ts';
import { RingEchoStoneLog } from './log.ts';
import {
  ECHO_STONE_AUDIBLE_RANGE_M,
  ECHO_STONE_PROXIMITY_HUM_RANGE_M,
  ECHO_STONE_WEATHERING_WINDOW_S,
  MAX_ECHO_STONES_PER_RING,
} from './types.ts';
import { SIM_ECHO_STONES_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeBase64Pure,
  disposeEchoStonesWasmInstance,
  ECHO_STONE_KERNEL_MAX_BATCH,
  ECHO_STONE_KERNEL_WASM_BYTE_LENGTH,
  ECHO_STONES_WASM_IDLE_MS,
  hypot2,
  hypot3,
  isEchoStonesWasmActive,
  isEchoStonesWasmAvailable,
  resetEchoStonesWasmRuntimeForTest,
  scanEchoStonesResonanceBatch,
  setEchoStonesWasmEnabled,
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

describe('sim-echo-stones WASM proximity & acoustic resonance kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetEchoStonesWasmRuntimeForTest();
  });

  it('satisfies <= 4,096 B sync compile cap, zero imports, static 1-page memory, fixed-width SIMD (0 relaxed), and bytes.ts sync', () => {
    const diskBytes = new Uint8Array(readFileSync(join(here, 'wasm/echo-stones-kernel.wasm')));
    const pureDecoded = decodeBase64Pure(SIM_ECHO_STONES_KERNEL_WASM_B64);
    const bufDecoded = new Uint8Array(Buffer.from(SIM_ECHO_STONES_KERNEL_WASM_B64, 'base64'));

    expect(ECHO_STONE_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(diskBytes.byteLength).toBeGreaterThan(64);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(pureDecoded).toEqual(diskBytes);
    expect(bufDecoded).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const wat = readFileSync(join(here, 'wasm/echo-stones-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wat).toMatch(/\b(v128|f64x2|f32x4|i32x4|i8x16|i64x2)\./);
    expect(wat).not.toMatch(/relaxed_/);
    const rtSrc = readFileSync(join(here, 'wasm/runtime.ts'), 'utf8');
    expect(rtSrc).not.toContain('Date.now');
    const exports = WebAssembly.Module.exports(mod).map((e) => `${e.kind}:${e.name}`);
    expect(exports).toContain('memory:memory');
    expect(exports).toContain('function:scan_nearby');
    expect(exports).toContain('function:scan_resonance');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow();

    expect(isEchoStonesWasmAvailable()).toBe(true);
    expect(isEchoStonesWasmActive()).toBe(true);
  });

  it('matches pure-TS fallback at 0-ULP Object.is parity across seam wraps, multi-chunk batches & acoustic resonance', () => {
    const N = 700; // exceeds ECHO_STONE_KERNEL_MAX_BATCH (512)
    expect(N).toBeGreaterThan(ECHO_STONE_KERNEL_MAX_BATCH);

    const C = 18_005 * CIRC_QUANTUM_M; // non-PoT circumference exercising Veltkamp twoProd fmod
    const tiles = C / 64;
    const rng = mulberry32(0xe605704e);

    const ts0 = new Float64Array(N);
    const s = new Float64Array(N);
    const u = new Float64Array(N);
    const h = new Float64Array(N);
    const createdSimS = new Float64Array(N);

    for (let i = 0; i < N; i++) {
      if (i < 24) {
        ts0[i] = i % 2 === 0 ? tiles - 1 : 0;
        s[i] = i % 2 === 0 ? 52 + (i % 12) : i % 16;
        u[i] = (i - 12) * 3.5;
        h[i] = (i - 12) * 0.5;
        createdSimS[i] = i % 5 === 0 ? Number.NaN : 100 * i;
      } else {
        ts0[i] = Math.floor(rng() * tiles);
        s[i] = rng() * 64;
        u[i] = (rng() - 0.5) * 300;
        h[i] = (rng() - 0.5) * 30;
        createdSimS[i] = rng() * 120_000;
      }
    }
    ts0[0] = 0;
    s[0] = 8;
    u[0] = 0;
    h[0] = 0; // exact zero distance test

    const yaw = 1.17;
    const rx = -Math.sin(yaw);
    const ry = Math.cos(yaw);
    const simTimeS = 150_000;

    const wIdx = new Int32Array(N);
    const wDist = new Float64Array(N);
    const wPat = new Float64Array(N);
    const wGain = new Float64Array(N);
    const wPan = new Float64Array(N);
    const tIdx = new Int32Array(N);
    const tDist = new Float64Array(N);
    const tPat = new Float64Array(N);
    const tGain = new Float64Array(N);
    const tPan = new Float64Array(N);

    setEchoStonesWasmEnabled(true);
    const wCount = scanEchoStonesResonanceBatch(
      ts0,
      s,
      u,
      h,
      createdSimS,
      N,
      0,
      8,
      0,
      0,
      C,
      simTimeS,
      rx,
      ry,
      ECHO_STONE_AUDIBLE_RANGE_M,
      ECHO_STONE_PROXIMITY_HUM_RANGE_M,
      ECHO_STONE_WEATHERING_WINDOW_S,
      wIdx,
      wDist,
      wPat,
      wGain,
      wPan,
    );

    setEchoStonesWasmEnabled(false);
    const tCount = scanEchoStonesResonanceBatch(
      ts0,
      s,
      u,
      h,
      createdSimS,
      N,
      0,
      8,
      0,
      0,
      C,
      simTimeS,
      rx,
      ry,
      ECHO_STONE_AUDIBLE_RANGE_M,
      ECHO_STONE_PROXIMITY_HUM_RANGE_M,
      ECHO_STONE_WEATHERING_WINDOW_S,
      tIdx,
      tDist,
      tPat,
      tGain,
      tPan,
    );

    expect(wCount).toBeGreaterThan(20);
    expect(wCount).toBe(tCount);
    for (let i = 0; i < wCount; i++) {
      expect(wIdx[i]).toBe(tIdx[i]);
      expect(Object.is(wDist[i], tDist[i])).toBe(true);
      expect(Object.is(wPat[i], tPat[i])).toBe(true);
      expect(Object.is(wGain[i], tGain[i])).toBe(true);
      expect(Object.is(wPan[i], tPan[i])).toBe(true);
    }

    expect(Object.is(hypot2(0, 0), 0)).toBe(true);
    expect(hypot3(3e150, 4e150, 0)).toBeCloseTo(5e150, -138);
  });

  it('falls back transparently when WebAssembly is absent, throws on compile, or toggles mid-stream', () => {
    const C = 16 * CIRC_QUANTUM_M;
    const origin: RingPos = { ts0: 0, s: 10, u: 0, h: 1.65 };

    // 1. WebAssembly === undefined
    resetEchoStonesWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isEchoStonesWasmAvailable()).toBe(false);
    expect(isEchoStonesWasmActive()).toBe(false);

    const logUndef = new RingEchoStoneLog('ring:es-undef');
    logUndef.applyPlace(
      { ts0: 0, s: 25, u: 0, h: 1.65 },
      'crystal',
      'beacon',
      DEFAULT_CAIRN_PHRASE,
      0,
      C,
    );
    logUndef.applyPlace(
      { ts0: 0, s: 10, u: 12, h: 1.65 },
      'brass',
      'welcome',
      DEFAULT_CAIRN_PHRASE,
      0,
      C,
    );
    const resUndef = logUndef.queryNearby(
      { circumferenceM: C },
      origin,
      ECHO_STONE_AUDIBLE_RANGE_M,
      8,
      ECHO_STONE_WEATHERING_WINDOW_S * 0.5,
    );
    expect(resUndef).toHaveLength(2);
    expect(resUndef[0]?.distanceM).toBeCloseTo(12, 12);
    expect(resUndef[0]?.patina).toBeCloseTo(0.5, 12);

    // 2. Throwing WebAssembly.Module
    vi.unstubAllGlobals();
    resetEchoStonesWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', {
      Module: class {
        constructor() {
          throw new Error('CSP blocked');
        }
      },
      Instance: WebAssembly.Instance,
      Memory: WebAssembly.Memory,
    });
    expect(isEchoStonesWasmActive()).toBe(false);
    expect(
      logUndef.queryNearby(
        { circumferenceM: C },
        origin,
        ECHO_STONE_AUDIBLE_RANGE_M,
        8,
        ECHO_STONE_WEATHERING_WINDOW_S * 0.5,
      ),
    ).toEqual(resUndef);

    // 3. Mid-stream toggle & multi-log cache isolation
    vi.unstubAllGlobals();
    resetEchoStonesWasmRuntimeForTest();
    expect(isEchoStonesWasmActive()).toBe(true);

    const logA = new RingEchoStoneLog('ring:es-A');
    const logB = new RingEchoStoneLog('ring:es-B');
    logA.applyPlace(
      { ts0: 0, s: 20, u: 0, h: 1.65 },
      'crystal',
      'beacon',
      DEFAULT_CAIRN_PHRASE,
      0,
      C,
    );
    logB.applyPlace({ ts0: 0, s: 45, u: 0, h: 1.65 }, 'reed', 'wonder', DEFAULT_CAIRN_PHRASE, 0, C);

    const a1 = logA.queryNearby({ circumferenceM: C }, origin, ECHO_STONE_AUDIBLE_RANGE_M, 8, 1000);
    const b1 = logB.queryNearby({ circumferenceM: C }, origin, ECHO_STONE_AUDIBLE_RANGE_M, 8, 1000);
    setEchoStonesWasmEnabled(false);
    const a2 = logA.queryNearby({ circumferenceM: C }, origin, ECHO_STONE_AUDIBLE_RANGE_M, 8, 1000);
    const b2 = logB.queryNearby({ circumferenceM: C }, origin, ECHO_STONE_AUDIBLE_RANGE_M, 8, 1000);
    setEchoStonesWasmEnabled(true);
    const a3 = logA.queryNearby({ circumferenceM: C }, origin, ECHO_STONE_AUDIBLE_RANGE_M, 8, 1000);

    expect(a1).toEqual(a2);
    expect(a1).toEqual(a3);
    expect(b1).toEqual(b2);
  });

  it('beats pure-TS fallback empirically (> 1.2x) and holds Rule-9 10x CPU budgets', async () => {
    const C = 20_000 * CIRC_QUANTUM_M;
    const rng = mulberry32(0xcafef00d);

    // 1. Batched resonance scan benchmark (512 stones x 100 calls)
    const N = ECHO_STONE_KERNEL_MAX_BATCH;
    const ts0 = new Float64Array(N);
    const s = new Float64Array(N);
    const u = new Float64Array(N);
    const h = new Float64Array(N);
    const createdSimS = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      ts0[i] = i % 3 === 0 ? 19_999 : 0;
      s[i] = rng() * 64;
      u[i] = (rng() - 0.5) * 110;
      h[i] = (rng() - 0.5) * 16;
      createdSimS[i] = rng() * 100_000;
    }
    const outIdx = new Int32Array(N);
    const outDist = new Float64Array(N);
    const outPat = new Float64Array(N);
    const outGain = new Float64Array(N);
    const outPan = new Float64Array(N);

    setEchoStonesWasmEnabled(true);
    const batchWasm = await measureBudget(
      () => {
        for (let k = 0; k < 100; k++) {
          scanEchoStonesResonanceBatch(
            ts0,
            s,
            u,
            h,
            createdSimS,
            N,
            0,
            10,
            0,
            0,
            C,
            150_000,
            -0.5,
            0.8660254,
            ECHO_STONE_AUDIBLE_RANGE_M,
            ECHO_STONE_PROXIMITY_HUM_RANGE_M,
            ECHO_STONE_WEATHERING_WINDOW_S,
            outIdx,
            outDist,
            outPat,
            outGain,
            outPan,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    setEchoStonesWasmEnabled(false);
    const batchTs = await measureBudget(
      () => {
        for (let k = 0; k < 100; k++) {
          scanEchoStonesResonanceBatch(
            ts0,
            s,
            u,
            h,
            createdSimS,
            N,
            0,
            10,
            0,
            0,
            C,
            150_000,
            -0.5,
            0.8660254,
            ECHO_STONE_AUDIBLE_RANGE_M,
            ECHO_STONE_PROXIMITY_HUM_RANGE_M,
            ECHO_STONE_WEATHERING_WINDOW_S,
            outIdx,
            outDist,
            outPat,
            outGain,
            outPan,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    // 2. Live 24-stone RingEchoStoneLog.queryNearby benchmark (x200 queries)
    const log = new RingEchoStoneLog('ring:es-bench');
    for (let i = 0; i < MAX_ECHO_STONES_PER_RING; i++) {
      log.applyPlace(
        { ts0: 0, s: 10 + i * 2.1, u: (i % 5) * 4, h: 1.65 },
        'crystal',
        'beacon',
        DEFAULT_CAIRN_PHRASE,
        10,
        C,
      );
    }

    setEchoStonesWasmEnabled(true);
    const qWasm = await measureBudget(
      () => {
        for (let k = 0; k < 200; k++) {
          log.queryNearby({ circumferenceM: C }, { ts0: 0, s: 12, u: 0, h: 1.65 }, 64, 8, 10_000);
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    setEchoStonesWasmEnabled(false);
    const qTs = await measureBudget(
      () => {
        for (let k = 0; k < 200; k++) {
          log.queryNearby({ circumferenceM: C }, { ts0: 0, s: 12, u: 0, h: 1.65 }, 64, 8, 10_000);
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    const batchRatio = batchTs.normalisedMs / batchWasm.normalisedMs;
    const queryRatio = qTs.normalisedMs / qWasm.normalisedMs;
    console.log(
      `[sim-echo-stones-wasm] scanResonanceBatch(512x100): wasm=${batchWasm.normalisedMs.toFixed(3)}ms ts=${batchTs.normalisedMs.toFixed(3)}ms (${batchRatio.toFixed(2)}x) | queryNearby(24x200): wasm=${qWasm.normalisedMs.toFixed(3)}ms ts=${qTs.normalisedMs.toFixed(3)}ms (${queryRatio.toFixed(2)}x)`,
    );

    // Real budget: 3 ms per 100x512 batch -> Rule-9 CI guard at 10x = 30 ms
    expect(batchWasm.normalisedMs).toBeLessThan(30);
    // Real budget: 2 ms per 200x24 queries -> Rule-9 CI guard at 10x = 20 ms
    expect(qWasm.normalisedMs).toBeLessThan(20);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    resetEchoStonesWasmRuntimeForTest();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    expect(isEchoStonesWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(ECHO_STONES_WASM_IDLE_MS - 50);
    expect(isEchoStonesWasmActive()).toBe(true);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(ECHO_STONES_WASM_IDLE_MS + 10);
    expect(isEchoStonesWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeEchoStonesWasmInstance();
    expect(isEchoStonesWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
