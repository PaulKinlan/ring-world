// Differential parity, zero-import budget checks, O(1) angle-wrap safety, and @arcward/perfkit
// timing verification for `soaring-kernel.wasm` (Refs #736).
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeGlideReach,
  createCrossCountryState,
  createVariometerState,
  stepCrossCountrySession,
  stepVariometer,
} from '../computer.ts';
import { SOARING_KERNEL_WASM_B64 } from './bytes.ts';
import {
  computeGlideReachBatchWasm,
  decodeBase64NoAtob,
  getSoaringKernelWasmBytes,
  getSoaringKernelWasmModule,
  isSoaringWasmAvailable,
  seedSoaringKernelWasmModule,
  setForceSoaringTsFallback,
  stepVariometerBatchWasm,
} from './runtime.ts';

describe('soaring-kernel.wasm (variometer, final-glide, cross-country)', () => {
  afterEach(() => {
    setForceSoaringTsFallback(false);
  });

  it('ships <= 4,096 B, zero WASM imports, and decodes identically without atob', () => {
    const bytes = getSoaringKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getSoaringKernelWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      seedSoaringKernelWasmModule(mod);
    }
    expect(isSoaringWasmAvailable()).toBe(true);

    const expected = new Uint8Array(Buffer.from(SOARING_KERNEL_WASM_B64, 'base64'));
    const origAtob = Object.getOwnPropertyDescriptor(globalThis, 'atob');
    try {
      Object.defineProperty(globalThis, 'atob', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      const decoded = decodeBase64NoAtob(SOARING_KERNEL_WASM_B64);
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(expected))).toBe(0);
    } finally {
      if (origAtob) Object.defineProperty(globalThis, 'atob', origAtob);
    }
  });

  it('matches pure-TS stepVariometer across lift/sink/centering, extreme O(1) angles, -0, and NaN/Infinity', () => {
    const island = ringSpecFromName('soar-vario', cylinderPresets.islandThree).spec;
    const varioW = createVariometerState();
    const varioT = createVariometerState();

    const samples = [
      { altitudeM: 200, velHMps: 0, airspeedMps: 18, yawRad: 0, dt: 0.1, rm: false },
      { altitudeM: 205, velHMps: 1.8, airspeedMps: 16.5, yawRad: 0.2, dt: 0.1, rm: false },
      { altitudeM: 215, velHMps: 3.4, airspeedMps: 16.2, yawRad: 3 * Math.PI, dt: 0.1, rm: false },
      { altitudeM: 230, velHMps: 2.9, airspeedMps: 16.0, yawRad: 1e12, dt: 0.1, rm: false },
      { altitudeM: 245, velHMps: 2.5, airspeedMps: 16.0, yawRad: -1e12, dt: 0.1, rm: true },
      { altitudeM: 250, velHMps: -2.6, airspeedMps: 17.5, yawRad: -0, dt: 0.25, rm: false },
      {
        altitudeM: Number.NaN,
        velHMps: Number.NaN,
        airspeedMps: Number.POSITIVE_INFINITY,
        yawRad: Number.NaN,
        dt: 0.1,
        rm: false,
      },
      { altitudeM: 3200, velHMps: 1.2, airspeedMps: 15.0, yawRad: 1.5, dt: 500.1, rm: false },
      { altitudeM: 3200, velHMps: 0.0, airspeedMps: 15.0, yawRad: 1.5, dt: 0, rm: false },
    ];

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (!s) continue;
      setForceSoaringTsFallback(false);
      stepVariometer(
        varioW,
        island,
        {
          altitudeM: s.altitudeM,
          velHMps: s.velHMps,
          airspeedMps: s.airspeedMps,
          yawRad: s.yawRad,
          reducedMotion: s.rm,
        },
        s.dt,
      );
      setForceSoaringTsFallback(true);
      stepVariometer(
        varioT,
        island,
        {
          altitudeM: s.altitudeM,
          velHMps: s.velHMps,
          airspeedMps: s.airspeedMps,
          yawRad: s.yawRad,
          reducedMotion: s.rm,
        },
        s.dt,
      );

      expect(varioW.initialized, `step ${i} init`).toBe(varioT.initialized);
      expect(varioW.centeringHint, `step ${i} hint`).toBe(varioT.centeringHint);
      expect(varioW.lastGoodTurnDir, `step ${i} dir`).toBe(varioT.lastGoodTurnDir);
      expect(varioW.cue.mode, `step ${i} mode`).toBe(varioT.cue.mode);
      expect(varioW.cue.beepOn, `step ${i} beepOn`).toBe(varioT.cue.beepOn);
      expect(varioW.teClimbMps, `step ${i} teClimb`).toBeCloseTo(varioT.teClimbMps, 12);
      expect(varioW.yawRateRadS, `step ${i} yawRate`).toBeCloseTo(varioT.yawRateRadS, 12);
      expect(varioW.cue.pitchHz, `step ${i} pitchHz`).toBeCloseTo(varioT.cue.pitchHz, 12);
      expect(varioW.cue.cadenceHz, `step ${i} cadenceHz`).toBeCloseTo(varioT.cue.cadenceHz, 12);
    }
  });

  it('matches pure-TS computeGlideReach & stepCrossCountrySession across s=0 wrap seams, O’Neill gravity, and batches', () => {
    const specs = [
      ringSpecFromName('soar-small', presets.small).spec,
      ringSpecFromName('soar-great', presets.great).spec,
      ringSpecFromName('soar-o1', cylinderPresets.islandThree).spec,
      ringSpecFromName('soar-o1b', cylinderPresets.islandThreeBanded).spec,
      ringSpecFromName('soar-rama', cylinderPresets.rama).spec,
    ];

    for (const spec of specs) {
      const lastTs0 = Math.floor(spec.circumferenceM / TILE_BASE_M) - 4;
      const queries = [
        {
          from: { ts0: lastTs0, s: 40, u: -120, h: spec.radiusM * 0.45 },
          target: { ts0: 3, s: 12, u: 350, h: 10 },
          nominalLD: 12,
          cruiseSpeedMps: 18,
          headwindMps: 4,
          safetyMarginM: 35,
        },
        {
          from: { ts0: 0, s: -0, u: 0, h: spec.radiusM * 0.98 },
          target: { ts0: 10, s: 0, u: 0, h: 0 },
          headwindMps: -6,
        },
        {
          from: { ts0: 0, s: 0, u: Number.NaN, h: Number.NaN },
          target: { ts0: 2, s: 10, u: Number.POSITIVE_INFINITY, h: -10 },
        },
        {
          // Extreme ts0 exercises clean TS fallback (> 1e14 guard).
          from: { ts0: 1e16, s: 0, u: 0, h: 500 },
          target: { ts0: 0, s: 0, u: 0, h: 0 },
        },
      ];

      for (const q of queries) {
        setForceSoaringTsFallback(false);
        const rW = computeGlideReach(spec, q);
        setForceSoaringTsFallback(true);
        const rT = computeGlideReach(spec, q);
        expect(rW.reachable).toBe(rT.reachable);
        expect(rW.distanceM).toBeCloseTo(rT.distanceM, 10);
        expect(rW.gravityRatio).toBeCloseTo(rT.gravityRatio, 12);
        expect(rW.effectiveLD).toBeCloseTo(rT.effectiveLD, 12);
        expect(rW.trackLD).toBeCloseTo(rT.trackLD, 12);
        expect(rW.requiredAltitudeM).toBeCloseTo(rT.requiredAltitudeM, 10);
        expect(rW.altitudeMarginM).toBeCloseTo(rT.altitudeMarginM, 10);
        expect(rW.maxReachM).toBeCloseTo(rT.maxReachM, 10);
        expect(rW.etaSeconds).toBeCloseTo(rT.etaSeconds, 10);
      }

      // Cross-country session across s = 0 seam + teleport rejection + landing + NaN fallback.
      const xcW = createCrossCountryState();
      const xcT = createCrossCountryState();
      const xcSteps = [
        {
          pos: { ts0: lastTs0 + 3, s: 58, u: 0, h: 120 },
          active: true,
          agl: 100,
          te: 1.5,
          dt: 0.5,
        },
        { pos: { ts0: 0, s: 12, u: 24, h: 150 }, active: true, agl: 130, te: 2.2, dt: 0.5 },
        { pos: { ts0: 100, s: 0, u: 0, h: 150 }, active: true, agl: 130, te: 0.5, dt: 0.5 }, // > 2km jump skipped
        { pos: { ts0: Number.NaN, s: 5, u: 0, h: 140 }, active: true, agl: 120, te: -0.3, dt: 0.5 },
        { pos: { ts0: 1, s: 10, u: 0, h: 10 }, active: false, agl: 0, te: 0, dt: 0.2 },
        { pos: { ts0: 1, s: 10, u: 0, h: 80 }, active: true, agl: 60, te: 0.9, dt: 0.5 },
        { pos: { ts0: 1, s: 40, u: 40, h: 75 }, active: true, agl: 55, te: 0.4, dt: 0.5 },
      ];
      for (const st of xcSteps) {
        setForceSoaringTsFallback(false);
        stepCrossCountrySession(xcW, st.pos, spec.circumferenceM, st.active, st.agl, st.te, st.dt);
        setForceSoaringTsFallback(true);
        stepCrossCountrySession(xcT, st.pos, spec.circumferenceM, st.active, st.agl, st.te, st.dt);
        expect(xcW).toEqual(xcT);
      }
    }

    // Verify batch variometer (> 512 ticks) matches scalar TS stepVariometer.
    const island = specs[2];
    if (!island) throw new Error('missing island preset');
    const N = 640;
    const velH = new Float64Array(N);
    const air = new Float64Array(N);
    const yaw = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      velH[i] = Math.sin(i * 0.05) * 3.2;
      air[i] = 16 + Math.cos(i * 0.03) * 2.5;
      yaw[i] = i * 0.04;
    }
    const outTe = new Float64Array(N);
    const outPitch = new Float64Array(N);
    const outCad = new Float64Array(N);
    setForceSoaringTsFallback(false);
    const g0 = island.gravityG * 9.80665;
    expect(
      stepVariometerBatchWasm(
        createVariometerState(),
        velH,
        air,
        yaw,
        false,
        1 / 60,
        g0,
        outTe,
        outPitch,
        outCad,
      ),
    ).toBe(true);

    setForceSoaringTsFallback(true);
    const refV = createVariometerState();
    for (let i = 0; i < N; i++) {
      stepVariometer(
        refV,
        island,
        {
          altitudeM: 0,
          velHMps: velH[i] as number,
          airspeedMps: air[i] as number,
          yawRad: yaw[i] as number,
        },
        1 / 60,
      );
      expect(outTe[i]).toBeCloseTo(refV.teClimbMps, 11);
      expect(outPitch[i]).toBeCloseTo(refV.cue.pitchHz, 11);
      expect(outCad[i]).toBeCloseTo(refV.cue.cadenceHz, 11);
    }
  });

  it('meets Rule-9 10x CI budget for 1,024-target final-glide reach batch', async () => {
    const island = ringSpecFromName('soar-bench', cylinderPresets.islandThree).spec;
    const N = 1024;
    const tTs0 = new Float64Array(N);
    const tS = new Float64Array(N);
    const tU = new Float64Array(N);
    const tH = new Float64Array(N);
    const tiles = Math.floor(island.circumferenceM / TILE_BASE_M);
    for (let i = 0; i < N; i++) {
      tTs0[i] = (i * 7) % tiles;
      tS[i] = (i * 13) % 64;
      tU[i] = ((i % 200) - 100) * 12;
      tH[i] = (i % 50) * 4;
    }
    const dW = new Float64Array(N);
    const mW = new Float64Array(N);
    const rW = new Float64Array(N);
    const eW = new Float64Array(N);
    const dT = new Float64Array(N);

    // Real budget for 1,024-target final-glide reach batch: <= 1.0 ms (Rule-9 10x CI cap = 10.0 ms).
    setForceSoaringTsFallback(false);
    const wasmM = await measureBudget(
      () => {
        computeGlideReachBatchWasm(
          2,
          10,
          0,
          island.radiusM * 0.5,
          tTs0,
          tS,
          tU,
          tH,
          island.circumferenceM,
          0.5,
          10,
          16,
          2,
          30,
          dW,
          mW,
          rW,
          eW,
        );
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setForceSoaringTsFallback(true);
    const from = { ts0: 2, s: 10, u: 0, h: island.radiusM * 0.5 };
    const tsM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          const res = computeGlideReach(island, {
            from,
            target: {
              ts0: tTs0[i] as number,
              s: tS[i] as number,
              u: tU[i] as number,
              h: tH[i] as number,
            },
            nominalLD: 10,
            cruiseSpeedMps: 16,
            headwindMps: 2,
            safetyMarginM: 30,
          });
          dT[i] = res.distanceM;
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    for (let i = 0; i < N; i++) {
      expect(dW[i]).toBeCloseTo(dT[i] as number, 10);
    }

    const speedup = tsM.normalisedMs / Math.max(0.0001, wasmM.normalisedMs);
    console.info(
      `[sim/soaring-kernel] glideReachBatch(1024): WASM=${wasmM.normalisedMs.toFixed(4)}ms vs TS=${tsM.normalisedMs.toFixed(4)}ms (${speedup.toFixed(2)}x, factor=${wasmM.runnerFactor.toFixed(2)}) [budget <= 1.0 ms, 10x CI cap = 10.0 ms]`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(10.0);
  });
});
