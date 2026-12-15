import { describe, expect, it } from 'vitest';
import { computeTptSvfCoeffs } from './dsp-shared.ts';
import {
  createFdnSimdInstance,
  FDN_F32_CEIL,
  FDN_F32_DAMP,
  FDN_F32_DRY_SCALE,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_KNEE,
  FDN_F32_METALLIC,
  FDN_F32_PEAK,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  fdnSimdLoader,
} from './fdn-simd/index.ts';
import {
  createModalSimdInstance,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_F32_NOISE_GAIN_L,
  MODAL_F32_NOISE_GAIN_R,
  MODAL_F32_POST_LP_ALPHA,
  MODAL_F32_SVF_A1,
  MODAL_F32_SVF_A2,
  MODAL_F32_SVF_A3,
  MODAL_F32_SVF_BP_W,
  MODAL_I32_LIM_MODE,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  MODAL_I32_SVF_ENABLE,
  modalSimdLoader,
} from './modal-simd/index.ts';
import {
  createNoiseSvfSimdInstance,
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
  NSVF_AUX_SWEEP,
  NSVF_AUX_TARGET,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
  noiseSvfSimdLoader,
} from './noise-svf-simd/index.ts';
import { decodeWasmBase64 } from './runtime.ts';

function maxAbsDiff(a: Float32Array, b: Float32Array, n: number): number {
  let worst = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('dsp-wasm shared v128 SIMD kernels', () => {
  it('decodes embedded WASM without atob/Buffer and compiles lazily under 4096 B with 0 imports', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    try {
      g.atob = undefined;
      g.Buffer = undefined;
      const bytes = decodeWasmBase64(Buffer ? '' : '');
      expect(bytes).toBeInstanceOf(Uint8Array);
      for (const loader of [modalSimdLoader, noiseSvfSimdLoader, fdnSimdLoader]) {
        expect(loader.byteLength).toBeLessThanOrEqual(4096);
        const raw = loader.getBytes();
        expect(raw.byteLength).toBe(loader.byteLength);
        const mod = loader.getModule();
        expect(mod).not.toBeNull();
        if (mod) {
          expect(WebAssembly.Module.imports(mod)).toEqual([]);
        }
      }
    } finally {
      g.atob = origAtob;
      g.Buffer = origBuffer;
    }
  });

  it('maintains <= 2e-5 float32 parity between modal-simd WASM and TS fallback across partials, overtones, chirps, shimmer, SVF, and tails', () => {
    const wasm = createModalSimdInstance(false);
    const ts = createModalSimdInstance(true);
    expect(wasm.usingWasm).toBe(true);
    expect(ts.usingWasm).toBe(false);

    const [a1, a2, a3] = computeTptSvfCoeffs(1200, 1.4, 48_000);
    for (const k of [wasm, ts]) {
      k.i32[MODAL_I32_QUAD_COUNT] = 2;
      k.i32[MODAL_I32_SVF_ENABLE] = 1;
      k.f32[MODAL_F32_NOISE_GAIN_L] = 0.08;
      k.f32[MODAL_F32_NOISE_GAIN_R] = 0.08;
      k.f32[MODAL_F32_SVF_BP_W] = 1;
      k.f32[MODAL_F32_SVF_A1] = a1;
      k.f32[MODAL_F32_SVF_A2] = a2;
      k.f32[MODAL_F32_SVF_A3] = a3;
      k.f32[MODAL_F32_KNEE] = 0.68;
      k.f32[MODAL_F32_CEIL] = 0.92;
      // Continuous choir pad + one-shot shimmered chime + swept chirp
      k.setSlot(0, {
        active: true,
        phaseIncTurns: 220 / 48_000,
        env: 0.25,
        targetAmp: 0.25,
        decayMul: 0.001,
        panL: 0.7,
        panR: 0.7,
        overtoneRatio: 2.0,
        overtoneAmp: 0.35,
      });
      k.setSlot(1, {
        active: true,
        delaySamples: 10,
        attackSamples: 24,
        phaseIncTurns: 880 / 48_000,
        sweepMul: 0.9999,
        env: 0.6,
        decayMul: 0.9985,
        targetAmp: -1,
        panL: 0.85,
        panR: 0.45,
        shimmerIncTurns: 5.5 / 48_000,
        shimmerDepth: 0.22,
      });
      k.setSlot(5, {
        active: true,
        phaseIncTurns: 520 / 48_000,
        env: 0.4,
        decayMul: 0.999,
        targetAmp: -1,
        panL: 0.4,
        panR: 0.8,
      });
    }

    for (const blockFrames of [128, 128, 131, 512]) {
      const wAct = wasm.renderBlock(blockFrames);
      const tAct = ts.renderBlock(blockFrames);
      expect(wAct).toBe(tAct);
      expect(maxAbsDiff(wasm.outL, ts.outL, blockFrames)).toBeLessThanOrEqual(2e-5);
      expect(maxAbsDiff(wasm.outR, ts.outR, blockFrames)).toBeLessThanOrEqual(2e-5);
    }

    // Verify mono fold
    wasm.i32[MODAL_I32_MONO] = 1;
    ts.i32[MODAL_I32_MONO] = 1;
    wasm.renderBlock(128);
    ts.renderBlock(128);
    expect(maxAbsDiff(wasm.outL, wasm.outR, 128)).toBe(0);
    expect(maxAbsDiff(wasm.outL, ts.outL, 128)).toBeLessThanOrEqual(2e-5);
  });

  it('maintains <= 2e-5 float32 parity between noise-svf-simd WASM and TS fallback across 4 bands, cascade SVF, LFO, and aux oscillators', () => {
    const wasm = createNoiseSvfSimdInstance(false, 0x2468_ace1);
    const ts = createNoiseSvfSimdInstance(true, 0x2468_ace1);

    for (const k of [wasm, ts]) {
      k.i32[NSVF_I32_CASCADE2] = 1;
      k.i32[NSVF_I32_AUX_QUADS] = 1;
      k.configureBand1(0, 48_000, {
        cutoffHz: 320,
        q: 1.2,
        lpW: 1,
        targetEnv: 0.4,
        alpha: 0.002,
        panL: 0.8,
        panR: 0.5,
        pinkMul: 0.85,
        pinkGain: 0.15,
        lfoHz: 0.18,
        lfoDepth: 0.25,
      });
      k.configureBand1(1, 48_000, {
        cutoffHz: 1800,
        q: 2.0,
        bpW: 1,
        targetEnv: 0.3,
        alpha: 0.002,
        panL: 0.5,
        panR: 0.8,
      });
      k.configureBand2(0, 48_000, {
        cutoffHz: 600,
        q: 0.9,
        lpW: 1,
        gain: 0.5,
        panL: 0.7,
        panR: 0.7,
      });
      k.i32[NSVF_AUX_ACTIVE] = -1;
      k.f32[NSVF_AUX_INC] = 440 / 48_000;
      k.f32[NSVF_AUX_SWEEP] = 1.0001;
      k.f32[NSVF_AUX_ENV] = 0.25;
      k.f32[NSVF_AUX_DECAY] = 0.999;
      k.f32[NSVF_AUX_TARGET] = -1;
      k.f32[NSVF_AUX_PANL] = 0.7;
      k.f32[NSVF_AUX_PANR] = 0.7;
    }

    for (const blockFrames of [128, 128, 130, 512]) {
      wasm.renderBlock(blockFrames);
      ts.renderBlock(blockFrames);
      expect(maxAbsDiff(wasm.outL, ts.outL, blockFrames)).toBeLessThanOrEqual(2e-5);
      expect(maxAbsDiff(wasm.outR, ts.outR, blockFrames)).toBeLessThanOrEqual(2e-5);
    }

    wasm.i32[NSVF_I32_MONO] = 1;
    ts.i32[NSVF_I32_MONO] = 1;
    wasm.renderBlock(128);
    ts.renderBlock(128);
    expect(maxAbsDiff(wasm.outL, wasm.outR, 128)).toBe(0);
    expect(maxAbsDiff(wasm.outL, ts.outL, 128)).toBeLessThanOrEqual(2e-5);
  });

  it('maintains <= 2e-5 float32 parity for modal-simd steady-state phasors (ovR=2, integer, non-integer wrap), fused post-LP, and tanh limiter', () => {
    const wasm = createModalSimdInstance(false);
    const ts = createModalSimdInstance(true);
    expect(wasm.usingWasm).toBe(true);

    for (const k of [wasm, ts]) {
      k.i32[MODAL_I32_QUAD_COUNT] = 3;
      k.f32[MODAL_F32_POST_LP_ALPHA] = 0.22;
      k.i32[MODAL_I32_LIM_MODE] = 1;
      k.f32[MODAL_F32_KNEE] = 0.65;
      k.f32[MODAL_F32_CEIL] = 0.9;
      k.f32[MODAL_F32_MASTER_ENV] = 2.4;
      k.f32[MODAL_F32_MASTER_TGT] = 2.4;
      k.f32[MODAL_F32_MASTER_ALPHA] = 1;

      // Quad 0: allOv2 steady-state continuous voices (music voice pattern)
      k.setSlot(0, {
        active: true,
        elapsedSamples: 4,
        attackSamples: 1,
        phaseIncTurns: 261.63 / 48_000,
        env: 0.65,
        targetAmp: 0.65,
        decayMul: 0.002,
        panL: 0.8,
        panR: 0.5,
        overtoneRatio: 2.0,
        overtoneAmp: 0.3,
      });
      k.setSlot(1, {
        active: true,
        elapsedSamples: 4,
        attackSamples: 1,
        phaseIncTurns: 392.0 / 48_000,
        env: 0.55,
        targetAmp: 0.55,
        decayMul: 0.002,
        panL: 0.45,
        panR: 0.85,
        overtoneRatio: 2.0,
        overtoneAmp: 0.25,
      });
      // Quad 1: integer non-2 overtone + shimmer steady-state one-shot retirement
      k.setSlot(4, {
        active: true,
        elapsedSamples: 8,
        attackSamples: 1,
        phaseIncTurns: 740 / 48_000,
        env: 0.5,
        decayMul: 0.992,
        targetAmp: -1,
        panL: 0.7,
        panR: 0.7,
        overtoneRatio: 3.0,
        overtoneAmp: 0.25,
        shimmerIncTurns: 6.2 / 48_000,
        shimmerDepth: 0.2,
      });
      // Quad 2: non-integer overtone ratios (1.5 & 2.756) across frequent ph4 wraps
      k.setSlot(8, {
        active: true,
        elapsedSamples: 8,
        attackSamples: 1,
        phaseIncTurns: 1850 / 48_000,
        env: 0.95,
        decayMul: 0.999,
        targetAmp: -1,
        panL: 0.9,
        panR: 0.3,
        overtoneRatio: 2.756,
        overtoneAmp: 0.35,
      });
      k.setSlot(9, {
        active: true,
        elapsedSamples: 8,
        attackSamples: 1,
        phaseIncTurns: 1320 / 48_000,
        env: 0.85,
        decayMul: 0.999,
        targetAmp: -1,
        panL: 0.3,
        panR: 0.9,
        overtoneRatio: 1.5,
        overtoneAmp: 0.4,
      });
    }

    for (const blockFrames of [128, 128, 131, 512, 1024]) {
      const wAct = wasm.renderBlock(blockFrames);
      const tAct = ts.renderBlock(blockFrames);
      expect(wAct).toBe(tAct);
      expect(maxAbsDiff(wasm.outL, ts.outL, blockFrames)).toBeLessThanOrEqual(2e-5);
      expect(maxAbsDiff(wasm.outR, ts.outR, blockFrames)).toBeLessThanOrEqual(2e-5);
    }

    // Overdrive tanh limiter past |x| > 9 saturation + mono fold + master ramp
    for (const k of [wasm, ts]) {
      k.f32[MODAL_F32_MASTER_ENV] = 8.0;
      k.f32[MODAL_F32_MASTER_TGT] = 12.0;
      k.f32[MODAL_F32_MASTER_ALPHA] = 0.05;
      k.i32[MODAL_I32_MONO] = 1;
    }
    wasm.renderBlock(128);
    ts.renderBlock(128);
    expect(maxAbsDiff(wasm.outL, wasm.outR, 128)).toBe(0);
    expect(maxAbsDiff(wasm.outL, ts.outL, 128)).toBeLessThanOrEqual(2e-5);
  });

  it('maintains <= 2e-5 float32 parity between fdn-simd WASM and TS fallback in reverb, tail, and dry+wet tail modes', () => {
    for (const mode of [0, 1, 2]) {
      const wasm = createFdnSimdInstance([547, 739, 983, 1307], false);
      const ts = createFdnSimdInstance([547, 739, 983, 1307], true);
      expect(wasm.usingWasm).toBe(true);
      expect(ts.usingWasm).toBe(false);

      for (const k of [wasm, ts]) {
        k.i32[FDN_I32_MODE] = mode;
        k.i32[FDN_I32_HAS_RIGHT] = 1;
        k.f32[FDN_F32_DAMP] = 0.35;
        k.f32[FDN_F32_METALLIC] = 0.6;
        k.f32[FDN_F32_WET_TGT] = 0.8;
        k.f32[FDN_F32_WET_ALPHA] = mode >= 1 ? 1.0 : 0.05;
        k.f32[FDN_F32_DRY_SCALE] = mode === 2 ? 0.85 : 0.35;
        k.f32[FDN_F32_KNEE] = 0.72;
        k.f32[FDN_F32_CEIL] = 0.94;
        for (let ch = 0; ch < 4; ch++) k.f32[FDN_F32_FB4 + ch] = 0.78 - ch * 0.02;
        k.f32[FDN_F32_IN_LW4 + 0] = 0.7;
        k.f32[FDN_F32_IN_LW4 + 1] = 0.15;
        k.f32[FDN_F32_IN_LW4 + 2] = 0.35;
        k.f32[FDN_F32_IN_LW4 + 3] = 0.15;
        k.f32[FDN_F32_IN_RW4 + 0] = 0.15;
        k.f32[FDN_F32_IN_RW4 + 1] = 0.7;
        k.f32[FDN_F32_IN_RW4 + 2] = 0.15;
        k.f32[FDN_F32_IN_RW4 + 3] = 0.35;
      }

      for (let b = 0; b < 12; b++) {
        for (const k of [wasm, ts]) {
          k.inL.fill(0, 0, 128);
          k.inR.fill(0, 0, 128);
          if (b === 0) {
            k.inL[0] = 0.9;
            k.inR[1] = -0.8;
          } else if (b === 4) {
            // Exercise high-amplitude Padé tanh doubling (|x| > 2.5) and saturation (|x| > 9)
            k.inL[0] = 6.0;
            k.inR[0] = -10.5;
          }
          k.i32[FDN_I32_MONO] = b >= 8 ? 1 : 0;
          k.processBlock(128);
        }
        expect(maxAbsDiff(wasm.outL, ts.outL, 128)).toBeLessThanOrEqual(2e-5);
        expect(maxAbsDiff(wasm.outR, ts.outR, 128)).toBeLessThanOrEqual(2e-5);
        expect(
          Math.abs((wasm.f32[FDN_F32_PEAK] ?? 0) - (ts.f32[FDN_F32_PEAK] ?? 0)),
        ).toBeLessThanOrEqual(2e-5);
        if (b >= 8) {
          expect(maxAbsDiff(wasm.outL, wasm.outR, 128)).toBe(0);
        }
      }
    }
  });
});
