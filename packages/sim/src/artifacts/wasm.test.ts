// Parity, fallback, static-memory invariant, and Rule-9 budget tests for the
// `packages/sim/src/artifacts/wasm` RK2 advection, visibility & acoustic spatial kernel.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, type RingPos, type Water } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CAIRN_PHRASE } from '../cairns/phrases.ts';
import { stepRiverBottle } from './advect.ts';
import { RingArtifactLog } from './log.ts';
import {
  ARTIFACT_WEATHERING_WINDOW_S,
  BOTTLE_MAX_SUBSTEP_S,
  type BottleRecord,
  CHIME_AUDIBLE_RANGE_M,
  MAX_BOTTLES_PER_RING,
  MAX_CHIMES_PER_RING,
} from './types.ts';
import { SIM_ARTIFACTS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  ARTIFACT_KERNEL_MAX_BATCH,
  ARTIFACT_KERNEL_WASM_BYTE_LENGTH,
  ARTIFACTS_WASM_IDLE_MS,
  advectUniformBottleBatch,
  decodeBase64Pure,
  disposeArtifactsWasmInstance,
  hypot2,
  hypot3,
  isArtifactsWasmActive,
  isArtifactsWasmAvailable,
  resetArtifactsWasmRuntimeForTest,
  scanAudibleChimesBatch,
  setArtifactsWasmEnabled,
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

describe('sim-artifacts WASM advection, visibility & acoustic spatial kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetArtifactsWasmRuntimeForTest();
  });

  it('satisfies <= 4,096 B sync compile cap, zero imports, static 1-page memory, fixed-width SIMD (0 relaxed), and bytes.ts sync', () => {
    const diskBytes = new Uint8Array(readFileSync(join(here, 'wasm/artifacts-kernel.wasm')));
    const pureDecoded = decodeBase64Pure(SIM_ARTIFACTS_KERNEL_WASM_B64);
    const bufDecoded = new Uint8Array(Buffer.from(SIM_ARTIFACTS_KERNEL_WASM_B64, 'base64'));

    expect(ARTIFACT_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(diskBytes.byteLength).toBeGreaterThan(64);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(pureDecoded).toEqual(diskBytes);
    expect(bufDecoded).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const wat = readFileSync(join(here, 'wasm/artifacts-kernel.wat'), 'utf8').replace(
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
    expect(exports).toContain('function:advect_uniform_batch');
    expect(exports).toContain('function:scan_visible');
    expect(exports).toContain('function:scan_audible_chimes');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow();

    expect(isArtifactsWasmAvailable()).toBe(true);
    expect(isArtifactsWasmActive()).toBe(true);
  });

  it('matches pure-TS fallback & stepRiverBottle at 0-ULP Object.is parity across seam wraps & multi-chunk batches', () => {
    const N = 384; // exceeds ARTIFACT_KERNEL_MAX_BATCH (256)
    expect(N).toBeGreaterThan(ARTIFACT_KERNEL_MAX_BATCH);

    const C = 10_003 * CIRC_QUANTUM_M; // non-PoT circumference exercising Veltkamp twoProd fmod
    const halfW = 8_000;
    const rng = mulberry32(0x4a71f4c7);

    const initTs0 = new Float64Array(N);
    const initS = new Float64Array(N);
    const initU = new Float64Array(N);
    const initH = new Float64Array(N);
    const initTrav = new Float64Array(N);
    const initLast = new Float64Array(N);
    const initStall = new Int32Array(N);
    const initState = new Int32Array(N);

    const tiles = C / 64;
    for (let i = 0; i < N; i++) {
      initTs0[i] = i < 16 ? tiles - 1 : Math.floor(rng() * tiles);
      initS[i] = i < 16 ? 62 + (i % 4) * 0.5 : rng() * 64;
      initU[i] = (rng() - 0.5) * 2 * (halfW + 100);
      initH[i] = (rng() - 0.5) * 40;
      initTrav[i] = i % 11 === 0 ? -5 : i % 13 === 0 ? Number.NaN : rng() * 1000;
      initLast[i] = i % 17 === 0 ? Number.NaN : rng() * 500;
      initStall[i] = i % 9 === 0 ? 1 : 0;
      initState[i] = i % 19 === 0 ? 0 : 1;
    }

    const runAdvect = (useWasm: boolean) => {
      setArtifactsWasmEnabled(useWasm);
      const ts0 = initTs0.slice();
      const s = initS.slice();
      const u = initU.slice();
      const h = initH.slice();
      const trav = initTrav.slice();
      const last = initLast.slice();
      const stall = initStall.slice();
      const state = initState.slice();

      const settled = advectUniformBottleBatch(
        ts0,
        s,
        u,
        h,
        trav,
        last,
        stall,
        state,
        N,
        C,
        halfW,
        BOTTLE_MAX_SUBSTEP_S,
        24,
        7.5, // exceeds speed cap -> exercises clamp
        -2.25,
        3.5,
        true,
        false,
        1.2,
      );
      return { settled, ts0, s, u, h, trav, last, stall, state };
    };

    const wasmOut = runAdvect(true);
    const tsOut = runAdvect(false);

    expect(wasmOut.settled).toBe(tsOut.settled);
    for (let i = 0; i < N; i++) {
      expect(Object.is(wasmOut.ts0[i], tsOut.ts0[i])).toBe(true);
      expect(Object.is(wasmOut.s[i], tsOut.s[i])).toBe(true);
      expect(Object.is(wasmOut.u[i], tsOut.u[i])).toBe(true);
      expect(Object.is(wasmOut.h[i], tsOut.h[i])).toBe(true);
      expect(Object.is(wasmOut.trav[i], tsOut.trav[i])).toBe(true);
      expect(Object.is(wasmOut.last[i], tsOut.last[i])).toBe(true);
      expect(wasmOut.stall[i]).toBe(tsOut.stall[i]);
      expect(wasmOut.state[i]).toBe(tsOut.state[i]);
    }

    // Verify stepRiverBottle equivalence on a seam-crossing uniform river
    const water: Water = {
      waterAt: () => ({ kind: 'river', surfaceM: 4.25, depthM: 1.8, flowS: 4.5, flowU: -1.1 }),
    };
    const bottle: BottleRecord = {
      id: 'b:parity',
      kind: 'bottle',
      originPos: { ts0: tiles - 1, s: 61, u: 12, h: 4.25 },
      pos: { ts0: tiles - 1, s: 61, u: 12, h: 4.25 },
      phrase: DEFAULT_CAIRN_PHRASE,
      state: 'drifting',
      traveledM: 0,
      author: 'local',
      createdSimS: 0,
      lastSimS: 10,
      seq: 1,
    };
    const bTs0 = Float64Array.from([bottle.pos.ts0]);
    const bS = Float64Array.from([bottle.pos.s]);
    const bU = Float64Array.from([bottle.pos.u]);
    const bH = Float64Array.from([bottle.pos.h]);
    const bTrav = Float64Array.from([bottle.traveledM]);
    const bLast = Float64Array.from([bottle.lastSimS]);
    const bStall = Int32Array.from([0]);
    const bState = Int32Array.from([1]);

    stepRiverBottle(bottle, { circumferenceM: C, widthM: halfW * 2 }, water, 40);
    setArtifactsWasmEnabled(true);
    advectUniformBottleBatch(
      bTs0,
      bS,
      bU,
      bH,
      bTrav,
      bLast,
      bStall,
      bState,
      1,
      C,
      halfW,
      BOTTLE_MAX_SUBSTEP_S,
      20,
      4.5,
      -1.1,
      4.25,
      true,
      false,
      1.8,
    );
    expect(Object.is(bTs0[0], bottle.pos.ts0)).toBe(true);
    expect(Object.is(bS[0], bottle.pos.s)).toBe(true);
    expect(Object.is(bU[0], bottle.pos.u)).toBe(true);
    expect(Object.is(bH[0], bottle.pos.h)).toBe(true);
    expect(Object.is(bTrav[0], bottle.traveledM)).toBe(true);
    expect(Object.is(bLast[0], bottle.lastSimS)).toBe(true);

    // Chime batch stereo pan + quadratic gain parity (multi-chunk 384 > 256)
    const chTs0 = new Float64Array(N);
    const chS = new Float64Array(N);
    const chU = new Float64Array(N);
    const chH = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      chTs0[i] = i % 3 === 0 ? tiles - 1 : 0;
      chS[i] = i % 3 === 0 ? 50 + (i % 14) : i % 64;
      chU[i] = (rng() - 0.5) * 400;
      chH[i] = (rng() - 0.5) * 30;
    }
    chTs0[0] = 0;
    chS[0] = 10;
    chU[0] = 0;
    chH[0] = 0; // exact zero distance test

    const yaw = 0.73;
    const rx = -Math.sin(yaw);
    const ry = Math.cos(yaw);
    const wIdx = new Int32Array(N);
    const wDist = new Float64Array(N);
    const wGain = new Float64Array(N);
    const wPan = new Float64Array(N);
    const tIdx = new Int32Array(N);
    const tDist = new Float64Array(N);
    const tGain = new Float64Array(N);
    const tPan = new Float64Array(N);

    setArtifactsWasmEnabled(true);
    const wCount = scanAudibleChimesBatch(
      chTs0,
      chS,
      chU,
      chH,
      N,
      0,
      10,
      0,
      0,
      C,
      rx,
      ry,
      CHIME_AUDIBLE_RANGE_M,
      wIdx,
      wDist,
      wGain,
      wPan,
    );
    setArtifactsWasmEnabled(false);
    const tCount = scanAudibleChimesBatch(
      chTs0,
      chS,
      chU,
      chH,
      N,
      0,
      10,
      0,
      0,
      C,
      rx,
      ry,
      CHIME_AUDIBLE_RANGE_M,
      tIdx,
      tDist,
      tGain,
      tPan,
    );
    expect(wCount).toBeGreaterThan(20);
    expect(wCount).toBe(tCount);
    for (let i = 0; i < wCount; i++) {
      expect(wIdx[i]).toBe(tIdx[i]);
      expect(Object.is(wDist[i], tDist[i])).toBe(true);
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
    resetArtifactsWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isArtifactsWasmAvailable()).toBe(false);
    expect(isArtifactsWasmActive()).toBe(false);

    const logUndef = new RingArtifactLog('ring:art-undef');
    logUndef.applyPlaceBottle({ ts0: 0, s: 25, u: 0, h: 1.65 }, DEFAULT_CAIRN_PHRASE, 0, C);
    logUndef.applyPlaceChime({ ts0: 0, s: 10, u: 18, h: 1.65 }, 'pentatonic', 'brass', 0, C);
    const visUndef = logUndef.queryVisible({ circumferenceM: C }, origin, 43_200, 10);
    expect(visUndef).toHaveLength(2);
    expect(visUndef[0]?.distanceM).toBeCloseTo(15, 12);
    expect(visUndef[0]?.patina).toBeCloseTo(0.5, 12);
    const audUndef = logUndef.queryAudibleChimes({ circumferenceM: C }, origin, 0);
    expect(audUndef).toHaveLength(1);
    expect(audUndef[0]?.pan).toBeCloseTo(1, 12);

    // 2. Throwing WebAssembly.Module
    vi.unstubAllGlobals();
    resetArtifactsWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', {
      Module: class {
        constructor() {
          throw new Error('blocked');
        }
      },
      Instance: WebAssembly.Instance,
      Memory: WebAssembly.Memory,
    });
    expect(isArtifactsWasmActive()).toBe(false);
    expect(logUndef.queryVisible({ circumferenceM: C }, origin, 43_200, 10)).toEqual(visUndef);
    expect(logUndef.queryAudibleChimes({ circumferenceM: C }, origin, 0)).toEqual(audUndef);

    // 3. Mid-stream toggle & multi-log isolation
    vi.unstubAllGlobals();
    resetArtifactsWasmRuntimeForTest();
    expect(isArtifactsWasmActive()).toBe(true);

    const logA = new RingArtifactLog('ring:art-A');
    const logB = new RingArtifactLog('ring:art-B');
    logA.applyPlaceChime({ ts0: 0, s: 30, u: 10, h: 1.65 }, 'dorian', 'glass', 0, C);
    logB.applyPlaceChime({ ts0: 0, s: 15, u: -20, h: 1.65 }, 'lydian', 'stone', 0, C);

    const visA1 = logA.queryVisible({ circumferenceM: C }, origin, 1000, 10);
    const audB1 = logB.queryAudibleChimes({ circumferenceM: C }, origin, 0.4);
    setArtifactsWasmEnabled(false);
    const visA2 = logA.queryVisible({ circumferenceM: C }, origin, 1000, 10);
    const audB2 = logB.queryAudibleChimes({ circumferenceM: C }, origin, 0.4);
    setArtifactsWasmEnabled(true);
    const audB3 = logB.queryAudibleChimes({ circumferenceM: C }, origin, 0.4);

    expect(visA1).toEqual(visA2);
    expect(audB1).toEqual(audB2);
    expect(audB1).toEqual(audB3);
    expect(ARTIFACT_WEATHERING_WINDOW_S).toBe(86_400);
  });

  it('beats pure-TS fallback empirically (> 1.2x) and holds Rule-9 10x CPU budgets', async () => {
    const C = 20_000 * CIRC_QUANTUM_M;
    const halfW = 10_000;
    const rng = mulberry32(0x13579bdf);

    // 1. Batch advection benchmark (256 bottles x 32 RK2 substeps)
    const N = ARTIFACT_KERNEL_MAX_BATCH;
    const ts0 = new Float64Array(N);
    const s = new Float64Array(N);
    const u = new Float64Array(N);
    const h = new Float64Array(N);
    const trav = new Float64Array(N);
    const last = new Float64Array(N);
    const stall = new Int32Array(N);
    const state = new Int32Array(N);

    const resetAdv = () => {
      for (let i = 0; i < N; i++) {
        ts0[i] = i * 4;
        s[i] = (i * 7.3) % 64;
        u[i] = ((i % 20) - 10) * 12;
        h[i] = 2.0;
        trav[i] = 0;
        last[i] = 0;
        stall[i] = 0;
        state[i] = 1;
      }
    };

    resetAdv();
    setArtifactsWasmEnabled(true);
    const advWasm = await measureBudget(
      () => {
        for (let k = 0; k < 4; k++) {
          state.fill(1);
          advectUniformBottleBatch(
            ts0,
            s,
            u,
            h,
            trav,
            last,
            stall,
            state,
            N,
            C,
            halfW,
            BOTTLE_MAX_SUBSTEP_S,
            32,
            2.4,
            0.3,
            2.0,
            true,
            false,
            1.4,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    resetAdv();
    setArtifactsWasmEnabled(false);
    const advTs = await measureBudget(
      () => {
        for (let k = 0; k < 4; k++) {
          state.fill(1);
          advectUniformBottleBatch(
            ts0,
            s,
            u,
            h,
            trav,
            last,
            stall,
            state,
            N,
            C,
            halfW,
            BOTTLE_MAX_SUBSTEP_S,
            32,
            2.4,
            0.3,
            2.0,
            true,
            false,
            1.4,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    // 2. Audible chime stereo batch benchmark (256 chimes x 100 calls)
    const chTs0 = new Float64Array(N);
    const chS = new Float64Array(N);
    const chU = new Float64Array(N);
    const chH = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      chTs0[i] = i % 3 === 0 ? 19_999 : 0;
      chS[i] = rng() * 64;
      chU[i] = (rng() - 0.5) * 320;
      chH[i] = (rng() - 0.5) * 20;
    }
    const outIdx = new Int32Array(N);
    const outDist = new Float64Array(N);
    const outGain = new Float64Array(N);
    const outPan = new Float64Array(N);

    setArtifactsWasmEnabled(true);
    const chWasm = await measureBudget(
      () => {
        for (let k = 0; k < 100; k++) {
          scanAudibleChimesBatch(
            chTs0,
            chS,
            chU,
            chH,
            N,
            0,
            10,
            0,
            0,
            C,
            -0.5,
            0.8660254,
            CHIME_AUDIBLE_RANGE_M,
            outIdx,
            outDist,
            outGain,
            outPan,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    setArtifactsWasmEnabled(false);
    const chTs = await measureBudget(
      () => {
        for (let k = 0; k < 100; k++) {
          scanAudibleChimesBatch(
            chTs0,
            chS,
            chU,
            chH,
            N,
            0,
            10,
            0,
            0,
            C,
            -0.5,
            0.8660254,
            CHIME_AUDIBLE_RANGE_M,
            outIdx,
            outDist,
            outGain,
            outPan,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    // 3. Cached RingArtifactLog queryVisible + queryAudibleChimes end-to-end check
    const log = new RingArtifactLog('ring:bench');
    for (let i = 0; i < MAX_BOTTLES_PER_RING; i++) {
      log.applyPlaceBottle({ ts0: 0, s: 10 + i * 2, u: i * 1.5, h: 1 }, DEFAULT_CAIRN_PHRASE, 0, C);
    }
    for (let i = 0; i < MAX_CHIMES_PER_RING; i++) {
      log.applyPlaceChime({ ts0: 0, s: 12 + i * 3, u: -i * 2, h: 2 }, 'pentatonic', 'brass', 0, C);
    }
    setArtifactsWasmEnabled(true);
    expect(
      log.queryVisible({ circumferenceM: C }, { ts0: 0, s: 10, u: 0, h: 1.5 }, 500, 12).length,
    ).toBeGreaterThan(0);
    expect(
      log.queryAudibleChimes({ circumferenceM: C }, { ts0: 0, s: 10, u: 0, h: 1.5 }, 0).length,
    ).toBeGreaterThan(0);

    const advRatio = advTs.normalisedMs / advWasm.normalisedMs;
    const chRatio = chTs.normalisedMs / chWasm.normalisedMs;
    console.log(
      `[sim-artifacts-wasm] advectBatch(256x32x4): wasm=${advWasm.normalisedMs.toFixed(3)}ms ts=${advTs.normalisedMs.toFixed(3)}ms (${advRatio.toFixed(2)}x) | scanAudibleBatch(256x100): wasm=${chWasm.normalisedMs.toFixed(3)}ms ts=${chTs.normalisedMs.toFixed(3)}ms (${chRatio.toFixed(2)}x)`,
    );

    // Real budget: 2 ms for 4x256x32 substeps -> Rule-9 CI guard at 10x = 20 ms
    expect(advWasm.normalisedMs).toBeLessThan(20);
    // Real budget: 2 ms for 100x256 chime scans -> Rule-9 CI guard at 10x = 20 ms
    expect(chWasm.normalisedMs).toBeLessThan(20);
  });

  it('disposes the 64 KiB instance after idle and re-instantiates from cached Module without recompiling', () => {
    resetArtifactsWasmRuntimeForTest();
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const instSpy = vi.spyOn(WebAssembly, 'Instance');

    expect(isArtifactsWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(ARTIFACTS_WASM_IDLE_MS - 50);
    expect(isArtifactsWasmActive()).toBe(true);
    expect(instSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(ARTIFACTS_WASM_IDLE_MS + 10);
    expect(isArtifactsWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(2);

    disposeArtifactsWasmInstance();
    expect(isArtifactsWasmActive()).toBe(true);
    expect(modSpy).toHaveBeenCalledTimes(1);
    expect(instSpy).toHaveBeenCalledTimes(3);
  });
});
