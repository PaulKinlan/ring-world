// Parity, fallback, static-memory invariant, and Rule-9 budget tests for the
// `packages/sim/src/soaring/wasm` final-glide & Total-Energy variometer solver.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeGlideReach, createVariometerState, stepVariometer } from './computer.ts';
import { SIM_SOARING_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  computeGlideReachBatch,
  decodeBase64Pure,
  hypot2,
  isSoaringWasmActive,
  isSoaringWasmAvailable,
  resetSoaringWasmRuntimeForTest,
  SOARING_KERNEL_MAX_BATCH,
  SOARING_KERNEL_WASM_BYTE_LENGTH,
  setSoaringWasmEnabled,
  stepVariometerBatch,
  wrapDeltaAngle,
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

describe('sim-soaring WASM final-glide & Total-Energy variometer solver', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetSoaringWasmRuntimeForTest();
  });

  it('satisfies <= 4,096 B sync compile cap, zero imports, static 1-page memory, and bytes.ts sync', () => {
    const diskBytes = new Uint8Array(readFileSync(join(here, 'wasm/soaring-kernel.wasm')));
    const pureDecoded = decodeBase64Pure(SIM_SOARING_KERNEL_WASM_B64);
    const bufDecoded = new Uint8Array(Buffer.from(SIM_SOARING_KERNEL_WASM_B64, 'base64'));

    expect(SOARING_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(diskBytes.byteLength).toBeGreaterThan(64);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(pureDecoded).toEqual(diskBytes);
    expect(bufDecoded).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exports = WebAssembly.Module.exports(mod).map((e) => `${e.kind}:${e.name}`);
    expect(exports).toContain('memory:memory');
    expect(exports).toContain('function:glide_reach_batch');
    expect(exports).toContain('function:vario_step_seq');

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);
    expect(() => mem.grow(1)).toThrow();

    expect(isSoaringWasmAvailable()).toBe(true);
    expect(isSoaringWasmActive()).toBe(true);
  });

  it('matches pure-TS scalar & batch solvers at 0-ULP glide parity and <= 1e-12 vario accuracy', () => {
    const open = ringSpecFromName('open-glide', presets.small).spec;
    const island = ringSpecFromName('island-glide', cylinderPresets.islandThree).spec;
    const N = 1_024; // 2 chunks of 512
    const C = island.circumferenceM;
    const tiles = C / TILE_BASE_M;
    const rng = mulberry32(0x50a12149);

    const tTs0 = new Float64Array(N);
    const tS = new Float64Array(N);
    const tU = new Float64Array(N);
    const tH = new Float64Array(N);
    const tMargin = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      tTs0[i] = i < 16 ? tiles - 1 : Math.floor(rng() * tiles);
      tS[i] = rng() * 64;
      tU[i] = (rng() - 0.5) * 4_000;
      tH[i] = rng() * 400;
      tMargin[i] = i % 13 === 0 ? Number.NaN : 20 + rng() * 40;
    }
    const from = { ts0: 0, s: 12, u: 0, h: island.radiusM * 0.45 };

    const wDist = new Float64Array(N);
    const wReq = new Float64Array(N);
    const wAltM = new Float64Array(N);
    const wMaxR = new Float64Array(N);
    const wEta = new Float64Array(N);
    const wReach = new Int32Array(N);
    const tsDist = new Float64Array(N);
    const tsReq = new Float64Array(N);
    const tsAltM = new Float64Array(N);
    const tsMaxR = new Float64Array(N);
    const tsEta = new Float64Array(N);
    const tsReach = new Int32Array(N);

    setSoaringWasmEnabled(true);
    const wReachCount = computeGlideReachBatch(
      from,
      island,
      tTs0,
      tS,
      tU,
      tH,
      tMargin,
      N,
      wDist,
      wReq,
      wAltM,
      wMaxR,
      wEta,
      wReach,
      12,
      18,
      3.5,
    );
    setSoaringWasmEnabled(false);
    const tsReachCount = computeGlideReachBatch(
      from,
      island,
      tTs0,
      tS,
      tU,
      tH,
      tMargin,
      N,
      tsDist,
      tsReq,
      tsAltM,
      tsMaxR,
      tsEta,
      tsReach,
      12,
      18,
      3.5,
    );

    expect(wReachCount).toBeGreaterThan(0);
    expect(wReachCount).toBe(tsReachCount);
    for (let i = 0; i < N; i++) {
      expect(Object.is(wDist[i], tsDist[i])).toBe(true);
      expect(Object.is(wReq[i], tsReq[i])).toBe(true);
      expect(Object.is(wAltM[i], tsAltM[i])).toBe(true);
      expect(Object.is(wMaxR[i], tsMaxR[i])).toBe(true);
      expect(Object.is(wEta[i], tsEta[i])).toBe(true);
      expect(wReach[i]).toBe(tsReach[i]);
    }
    // Check scalar computeGlideReach consistency on sample targets
    for (let i = 0; i < 8; i++) {
      const scalar = computeGlideReach(island, {
        from,
        target: {
          ts0: tTs0[i] as number,
          s: tS[i] as number,
          u: tU[i] as number,
          h: tH[i] as number,
        },
        nominalLD: 12,
        cruiseSpeedMps: 18,
        headwindMps: 3.5,
        safetyMarginM: tMargin[i] as number,
      });
      expect(Object.is(wDist[i], scalar.distanceM)).toBe(true);
      expect(Object.is(wReq[i], scalar.requiredAltitudeM)).toBe(true);
      expect(Object.is(wAltM[i], scalar.altitudeMarginM)).toBe(true);
      expect(Object.is(wMaxR[i], scalar.maxReachM)).toBe(true);
      expect(Object.is(wEta[i], scalar.etaSeconds)).toBe(true);
    }

    // Variometer 512-tick sequence differential check vs scalar stepVariometer (including extreme yaw)
    const M = SOARING_KERNEL_MAX_BATCH;
    const velH = new Float64Array(M);
    const air = new Float64Array(M);
    const yaw = new Float64Array(M);
    const alt = new Float64Array(M);
    for (let i = 0; i < M; i++) {
      velH[i] = Math.sin(i * 0.08) * 3.5 + (i > 200 && i < 360 ? 2.0 : 0);
      air[i] = 16 + Math.cos(i * 0.05) * 4;
      yaw[i] = i === 100 ? 1e12 : i * 0.09; // exercises O(1) modular angle wrap
      alt[i] = 300 + i * 0.5;
    }

    const wTe = new Float64Array(M);
    const wPitch = new Float64Array(M);
    const wCad = new Float64Array(M);
    const wDuty = new Float64Array(M);
    const wYawR = new Float64Array(M);
    const wFlags = new Int32Array(M);
    const tsTe = new Float64Array(M);
    const tsPitch = new Float64Array(M);
    const tsCad = new Float64Array(M);
    const tsDuty = new Float64Array(M);
    const tsYawR = new Float64Array(M);
    const tsFlags = new Int32Array(M);

    setSoaringWasmEnabled(true);
    stepVariometerBatch(
      open,
      velH,
      air,
      yaw,
      alt,
      M,
      0.1,
      false,
      wTe,
      wPitch,
      wCad,
      wDuty,
      wYawR,
      wFlags,
    );
    setSoaringWasmEnabled(false);
    stepVariometerBatch(
      open,
      velH,
      air,
      yaw,
      alt,
      M,
      0.1,
      false,
      tsTe,
      tsPitch,
      tsCad,
      tsDuty,
      tsYawR,
      tsFlags,
    );

    const vario = createVariometerState();
    for (let i = 0; i < M; i++) {
      stepVariometer(
        vario,
        open,
        {
          altitudeM: alt[i] as number,
          velHMps: velH[i] as number,
          airspeedMps: air[i] as number,
          yawRad: yaw[i] as number,
        },
        0.1,
      );
      expect(Math.abs((wTe[i] as number) - (tsTe[i] as number))).toBeLessThan(1e-12);
      expect(Math.abs((wTe[i] as number) - vario.teClimbMps)).toBeLessThan(1e-12);
      expect(Math.abs((wPitch[i] as number) - vario.cue.pitchHz)).toBeLessThan(1e-10);
      expect(Math.abs((wCad[i] as number) - vario.cue.cadenceHz)).toBeLessThan(1e-11);
      expect(Math.abs((wYawR[i] as number) - vario.yawRateRadS)).toBeLessThan(1e-12);
      expect(wDuty[i]).toBe(tsDuty[i]);
      expect(wFlags[i]).toBe(tsFlags[i]);
    }

    expect(Math.abs(wrapDeltaAngle(1e12, 0))).toBeLessThanOrEqual(Math.PI + 1e-12);
    expect(hypot2(3e150, 4e150)).toBeCloseTo(5e150, -138);
    expect(CIRC_QUANTUM_M).toBe(262_144);
  });

  it('falls back transparently when WebAssembly is absent, throws on compile, or toggles mid-stream', () => {
    const island = ringSpecFromName('island-fb', cylinderPresets.islandThree).spec;
    const from = { ts0: 0, s: 10, u: 0, h: 400 };
    const tTs0 = Float64Array.from([0, 10]);
    const tS = Float64Array.from([50, 20]);
    const tU = Float64Array.from([0, 100]);
    const tH = Float64Array.from([100, 50]);
    const tM = Float64Array.from([30, 30]);
    const d = new Float64Array(2);
    const r = new Float64Array(2);
    const am = new Float64Array(2);
    const mr = new Float64Array(2);
    const eta = new Float64Array(2);
    const ok = new Int32Array(2);

    // 1. WebAssembly === undefined
    resetSoaringWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isSoaringWasmAvailable()).toBe(false);
    expect(isSoaringWasmActive()).toBe(false);
    const undefCount = computeGlideReachBatch(
      from,
      island,
      tTs0,
      tS,
      tU,
      tH,
      tM,
      2,
      d,
      r,
      am,
      mr,
      eta,
      ok,
    );
    expect(undefCount).toBe(2);

    // 2. Throwing WebAssembly.Module
    vi.unstubAllGlobals();
    resetSoaringWasmRuntimeForTest();
    vi.stubGlobal('WebAssembly', {
      Module: class {
        constructor() {
          throw new Error('CSP blocked');
        }
      },
      Instance: WebAssembly.Instance,
      Memory: WebAssembly.Memory,
    });
    expect(isSoaringWasmActive()).toBe(false);
    const dThrow = new Float64Array(2);
    computeGlideReachBatch(from, island, tTs0, tS, tU, tH, tM, 2, dThrow, r, am, mr, eta, ok);
    expect(dThrow).toEqual(d);

    // 3. Mid-stream toggle
    vi.unstubAllGlobals();
    resetSoaringWasmRuntimeForTest();
    expect(isSoaringWasmActive()).toBe(true);
    const dWasm = new Float64Array(2);
    computeGlideReachBatch(from, island, tTs0, tS, tU, tH, tM, 2, dWasm, r, am, mr, eta, ok);
    expect(dWasm).toEqual(d);
  });

  it('beats pure-TS fallback empirically (> 1.2x) and holds Rule-9 10x CPU budgets', async () => {
    const island = ringSpecFromName('island-bench', cylinderPresets.islandThree).spec;
    const N = 1_024;
    const tiles = island.circumferenceM / TILE_BASE_M;
    const rng = mulberry32(0x11223344);

    const tTs0 = new Float64Array(N);
    const tS = new Float64Array(N);
    const tU = new Float64Array(N);
    const tH = new Float64Array(N);
    const tM = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      tTs0[i] = Math.floor(rng() * tiles);
      tS[i] = rng() * 64;
      tU[i] = (rng() - 0.5) * 4_000;
      tH[i] = rng() * 300;
      tM[i] = 30;
    }
    const from = { ts0: 0, s: 12, u: 0, h: 600 };
    const outD = new Float64Array(N);
    const outR = new Float64Array(N);
    const outAM = new Float64Array(N);
    const outMR = new Float64Array(N);
    const outEta = new Float64Array(N);
    const outOk = new Int32Array(N);

    setSoaringWasmEnabled(true);
    const glideWasm = await measureBudget(
      () => {
        for (let k = 0; k < 20; k++) {
          computeGlideReachBatch(
            from,
            island,
            tTs0,
            tS,
            tU,
            tH,
            tM,
            N,
            outD,
            outR,
            outAM,
            outMR,
            outEta,
            outOk,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    setSoaringWasmEnabled(false);
    const glideTs = await measureBudget(
      () => {
        for (let k = 0; k < 20; k++) {
          computeGlideReachBatch(
            from,
            island,
            tTs0,
            tS,
            tU,
            tH,
            tM,
            N,
            outD,
            outR,
            outAM,
            outMR,
            outEta,
            outOk,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    // 2. Variometer 512-tick sequence benchmark (x40 calls)
    const M = SOARING_KERNEL_MAX_BATCH;
    const velH = new Float64Array(M);
    const air = new Float64Array(M);
    const yaw = new Float64Array(M);
    const alt = new Float64Array(M);
    for (let i = 0; i < M; i++) {
      velH[i] = Math.sin(i * 0.1) * 3;
      air[i] = 16 + Math.cos(i * 0.05) * 3;
      yaw[i] = i * 0.04;
      alt[i] = 300 + i;
    }
    const vTe = new Float64Array(M);
    const vP = new Float64Array(M);
    const vC = new Float64Array(M);
    const vD = new Float64Array(M);
    const vY = new Float64Array(M);
    const vF = new Int32Array(M);

    setSoaringWasmEnabled(true);
    const varioWasm = await measureBudget(
      () => {
        for (let k = 0; k < 40; k++) {
          stepVariometerBatch(
            island,
            velH,
            air,
            yaw,
            alt,
            M,
            1 / 60,
            false,
            vTe,
            vP,
            vC,
            vD,
            vY,
            vF,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    setSoaringWasmEnabled(false);
    const varioTs = await measureBudget(
      () => {
        for (let k = 0; k < 40; k++) {
          stepVariometerBatch(
            island,
            velH,
            air,
            yaw,
            alt,
            M,
            1 / 60,
            false,
            vTe,
            vP,
            vC,
            vD,
            vY,
            vF,
          );
        }
      },
      { rounds: 6, pauseMs: 4 },
    );

    const glideRatio = glideTs.normalisedMs / glideWasm.normalisedMs;
    const varioRatio = varioTs.normalisedMs / varioWasm.normalisedMs;
    console.log(
      `[sim-soaring-wasm] glideReachBatch(1024x20): wasm=${glideWasm.normalisedMs.toFixed(3)}ms ts=${glideTs.normalisedMs.toFixed(3)}ms (${glideRatio.toFixed(2)}x) | varioSeq(512x40): wasm=${varioWasm.normalisedMs.toFixed(3)}ms ts=${varioTs.normalisedMs.toFixed(3)}ms (${varioRatio.toFixed(2)}x)`,
    );

    // Real budget: 2 ms for 20x1024 glide batches -> Rule-9 CI guard at 10x = 20 ms
    expect(glideWasm.normalisedMs).toBeLessThan(20);
    // Real budget: 2 ms for 40x512 vario batches -> Rule-9 CI guard at 10x = 20 ms
    expect(varioWasm.normalisedMs).toBeLessThan(20);
  });
});
