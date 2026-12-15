// Fixed-Width v128 SIMD WASM runtime for `SoundscapeVoice` (#6089).
import { createCachedWasmKernel, type WasmMemoryViews } from '../../dsp-wasm/runtime.ts';
import { clamp01, clampFinite, flushDenormal, safeSampleRate, TWO_PI } from '../dsp.ts';
import { SOUNDSCAPE_KERNEL_WASM_B64 } from './bytes.ts';

export const SOUNDSCAPE_WASM_MAX_FRAMES = 4096;

export const SS_FLAG_MONO = 1;
export const SS_FLAG_HAS_RIGHT = 2;
export const SS_FLAG_RIM = 4;
export const SS_FLAG_HISS = 8;
export const SS_FLAG_FOLIAGE = 16;
export const SS_FLAG_WF = 32;
export const SS_FLAG_CRAFT = 64;
export const SS_FLAG_CHORUS = 128;
export const SS_FLAG_DRIP = 256;
export const SS_FLAG_REVERB = 512;

// i32 offsets (bytes / 4)
export const SS_I32_FLAGS = 0;
export const SS_I32_ACTIVE_CHORUS = 1;
export const SS_I32_ACTIVE_DRIPS = 2;

// f32 offsets (bytes / 4)
export const SS_F32_LFO4 = 4; // 4..7: rimLobe, hissLfo, hissLfoB, wfChurn
export const SS_F32_FOL4 = 8; // 8..11: folLfoL, folLfoR, decorrAmt, dayAlpha
export const SS_F32_LP_L = 12;
export const SS_F32_LP_R = 13;
export const SS_F32_K = 14;
export const SS_F32_TWO_PI_OVER_SR = 15;
export const SS_F32_GAIN0 = 16; // rimGL, rimGR, hissG, folG
export const SS_F32_TGT0 = 20;
export const SS_F32_GAIN1 = 24; // wfGL, wfGR, craftG, dayG
export const SS_F32_TGT1 = 28;
export const SS_F32_GAIN2 = 32; // chG, dripT, rimTot, caveW
export const SS_F32_TGT2 = 36;
export const SS_F32_GAIN3 = 40; // wfTot, 0, 0, 0
export const SS_F32_TGT3 = 44;

// u32 RNG state offsets (bytes / 4)
const SS_U32_RNG = 48; // 48..59 (3 x 4)

// SVF Quad base f32 offset (256 bytes = 64 floats; stride 20 floats = 80 bytes)
const SS_SVF_BASE_F32 = 64;
const SS_SVF_STRIDE_F32 = 20;

// 4-slot Chorus pool offsets (640 bytes = 160 i32/f32)
export const SS_I32_CH_ACTIVE = 160;
export const SS_I32_CH_AGE = 164;
export const SS_I32_CH_ATK_LEN = 168;
export const SS_F32_CH_PHASE = 172;
export const SS_F32_CH_MOD_PHASE = 176;
export const SS_F32_CH_FREQ = 180;
export const SS_F32_CH_END = 184;
export const SS_F32_CH_MOD_RATIO = 188;
export const SS_F32_CH_ENV = 192;
export const SS_F32_CH_DECAY = 196;
export const SS_F32_CH_GAIN_L = 200;
export const SS_F32_CH_GAIN_R = 204;

// 4-slot Drip pool offsets (832 bytes = 208 i32/f32)
export const SS_I32_DR_ACTIVE = 208;
export const SS_F32_DR_PHASE = 212;
export const SS_F32_DR_FREQ = 216;
export const SS_F32_DR_END = 220;
export const SS_F32_DR_ENV = 224;
export const SS_F32_DR_DECAY = 228;
export const SS_F32_DR_GAIN_L = 232;
export const SS_F32_DR_GAIN_R = 236;

export interface SoundscapeSvfCache {
  rimFcA: number;
  rimFcB: number;
  hissHz: number;
  foliageHz: number;
  craftHz: number;
  dayCutoffHz: number;
  dayAlpha: number;
}

export interface SoundscapeWasmInstance {
  readonly views: WasmMemoryViews;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  readonly bufL: Float32Array;
  readonly bufR: Float32Array;
  readonly bufL128: Float32Array;
  readonly bufR128: Float32Array;
  readonly bufLChunks: readonly Float32Array[];
  readonly bufRChunks: readonly Float32Array[];
  readonly svfCache: SoundscapeSvfCache;
  readonly renderDryBlock: (frames: number, startFrame?: number) => void;
}

export const soundscapeKernelLoader = createCachedWasmKernel(SOUNDSCAPE_KERNEL_WASM_B64);

/** Instantiates an isolated `SoundscapeVoice` SIMD WASM instance, or `null` when unavailable. */
export function createSoundscapeVoiceWasm(
  seed: number,
  sampleRate: number,
): SoundscapeWasmInstance | null {
  const views = soundscapeKernelLoader.instantiate();
  if (!views) return null;
  const renderDryBlock = views.instance.exports.renderDryBlock;
  if (typeof renderDryBlock !== 'function') return null;

  const { buffer, i32, u32, f32 } = views;
  const s = seed >>> 0 || 1;
  // Seed the 10 continuous noise lanes matching SoundscapeVoice constructor XOR salts.
  const salts = [
    0x1b87_3593, 0x85eb_ca6b, 0x94d0_49bb, 0xbf58_476d, 0xc2b2_ae35, 0x27d4_eb2f, 0x4cf5_ad43,
    0x7f4a_7c15, 0x2545_f491, 0x6c8e_9cf5, 0x1357_9bdf, 0x2468_ace1,
  ];
  for (let i = 0; i < 12; i++) {
    u32[SS_U32_RNG + i] = (s ^ (salts[i] as number)) >>> 0 || 1;
  }

  f32[SS_F32_TWO_PI_OVER_SR] = (Math.PI * 2) / safeSampleRate(sampleRate);

  const bufL = new Float32Array(buffer, 4096, SOUNDSCAPE_WASM_MAX_FRAMES);
  const bufR = new Float32Array(buffer, 20480, SOUNDSCAPE_WASM_MAX_FRAMES);
  const bufLChunks = [
    bufL.subarray(0, 1024),
    bufL.subarray(1024, 2048),
    bufL.subarray(2048, 3072),
    bufL.subarray(3072, 4096),
  ];
  const bufRChunks = [
    bufR.subarray(0, 1024),
    bufR.subarray(1024, 2048),
    bufR.subarray(2048, 3072),
    bufR.subarray(3072, 4096),
  ];
  return {
    views,
    i32,
    u32,
    f32,
    bufL,
    bufR,
    bufL128: bufL.subarray(0, 128),
    bufR128: bufR.subarray(0, 128),
    bufLChunks,
    bufRChunks,
    svfCache: {
      rimFcA: Number.NaN,
      rimFcB: Number.NaN,
      hissHz: Number.NaN,
      foliageHz: Number.NaN,
      craftHz: Number.NaN,
      dayCutoffHz: Number.NaN,
      dayAlpha: 0,
    },
    renderDryBlock: renderDryBlock as (frames: number, startFrame?: number) => void,
  };
}

/** Updates one lane `(quad 0..3, lane 0..3)` of the SIMD TPT-SVF bank. */
export function setWasmSvfCoeff(
  f32: Float32Array,
  quad: number,
  lane: number,
  cutoffHz: number,
  q: number,
  sampleRate: number,
): void {
  const sr = safeSampleRate(sampleRate);
  const maxFc = sr * 0.45;
  const minFc = Math.min(20, maxFc);
  const fc = clampFinite(cutoffHz, minFc, maxFc, Math.min(1000, maxFc));
  const safeQ = clampFinite(q, 0.5, 40, Math.SQRT1_2);
  const g = Math.tan((Math.PI * fc) / sr);
  const a1 = 1 / (1 + g * (g + 1 / safeQ));
  const a2 = g * a1;
  const a3 = g * a2;
  const base = SS_SVF_BASE_F32 + quad * SS_SVF_STRIDE_F32 + lane;
  f32[base + 8] = a1;
  f32[base + 12] = a2;
  f32[base + 16] = a3;
}

/** Resets one lane `(quad 0..3, lane 0..3)` integrator state. */
export function resetWasmSvfState(f32: Float32Array, quad: number, lane: number): void {
  const base = SS_SVF_BASE_F32 + quad * SS_SVF_STRIDE_F32 + lane;
  f32[base] = 0;
  f32[base + 4] = 0;
}

/** Updates a stereo pair of SVF lanes only when `hz` changes; resets integrators on deactivation. */
export function syncWasmSvfStereo(
  f: Float32Array,
  active: boolean,
  wasActive: boolean,
  hz: number,
  cachedHz: number,
  quad: number,
  laneA: number,
  laneB: number,
  ratioB: number,
  q: number,
  sr: number,
): number {
  if (active) {
    if (hz !== cachedHz) {
      setWasmSvfCoeff(f, quad, laneA, hz, q, sr);
      setWasmSvfCoeff(f, quad, laneB, hz * ratioB, q, sr);
      return hz;
    }
    return cachedHz;
  }
  if (wasActive) {
    resetWasmSvfState(f, quad, laneA);
    resetWasmSvfState(f, quad, laneB);
  }
  return Number.NaN;
}

/** Syncs all soundscape SVF cutoffs & `dayAlpha`, skipping redundant `Math.tan`/`Math.exp` calls. */
export function syncSoundscapeWasmSvf(
  w: SoundscapeWasmInstance,
  sr: number,
  rimActive: boolean,
  rimWasActive: boolean,
  rimHz: number,
  rimLobe: number,
  hissActive: boolean,
  hissWasActive: boolean,
  hissHz: number,
  foliageActive: boolean,
  foliageWasActive: boolean,
  foliageHz: number,
  wfActive: boolean,
  wfWasActive: boolean,
  craftActive: boolean,
  craftWasActive: boolean,
  craftHz: number,
  dayCutoffHz: number,
): number {
  const f = w.f32;
  const c = w.svfCache;
  if (rimActive) {
    const fcA = Math.min(180, Math.max(55, rimHz));
    const fcB = Math.min(180, Math.max(60, fcA * 1.45 * (0.94 + 0.06 * rimLobe)));
    if (fcA !== c.rimFcA) {
      setWasmSvfCoeff(f, 0, 0, fcA, 2.2, sr);
      setWasmSvfCoeff(f, 0, 2, fcA * 1.25, 1.4, sr);
      c.rimFcA = fcA;
    }
    if (fcB !== c.rimFcB) {
      setWasmSvfCoeff(f, 0, 1, fcB, 1.8, sr);
      c.rimFcB = fcB;
    }
  } else if (rimWasActive) {
    resetWasmSvfState(f, 0, 0);
    resetWasmSvfState(f, 0, 1);
    resetWasmSvfState(f, 0, 2);
    c.rimFcA = Number.NaN;
    c.rimFcB = Number.NaN;
  }

  c.hissHz = syncWasmSvfStereo(
    f,
    hissActive,
    hissWasActive,
    hissHz,
    c.hissHz,
    1,
    0,
    1,
    1.07,
    2.8,
    sr,
  );
  c.foliageHz = syncWasmSvfStereo(
    f,
    foliageActive,
    foliageWasActive,
    foliageHz,
    c.foliageHz,
    1,
    2,
    3,
    1.08,
    1.6,
    sr,
  );
  if (!wfActive && wfWasActive) {
    resetWasmSvfState(f, 0, 3);
    resetWasmSvfState(f, 2, 0);
    resetWasmSvfState(f, 2, 1);
  }
  c.craftHz = syncWasmSvfStereo(
    f,
    craftActive,
    craftWasActive,
    craftHz,
    c.craftHz,
    2,
    2,
    3,
    1.06,
    1.9,
    sr,
  );
  if (!craftActive && craftWasActive) resetWasmSvfState(f, 3, 0);

  if (dayCutoffHz !== c.dayCutoffHz) {
    c.dayAlpha = clamp01(1 - Math.exp((-TWO_PI * dayCutoffHz) / sr));
    c.dayCutoffHz = dayCutoffHz;
  }
  return c.dayAlpha;
}

/** Packs per-block LFO, smooth-gain, and target vectors into WASM linear memory. */
export function writeSoundscapeBlockParams(
  f: Float32Array,
  rimLobe: number,
  hissLfo: number,
  hissLfoB: number,
  wfChurn: number,
  folLfoL: number,
  folLfoR: number,
  decorrAmt: number,
  dayAlpha: number,
  lpL: number,
  lpR: number,
  k: number,
  rimGL: number,
  rimGR: number,
  hissG: number,
  folG: number,
  tRimGL: number,
  tRimGR: number,
  tHissG: number,
  tFolG: number,
  wfGL: number,
  wfGR: number,
  craftG: number,
  dayG: number,
  tWfGL: number,
  tWfGR: number,
  tCraftG: number,
  tDayG: number,
  chG: number,
  dripT: number,
  rimTot: number,
  caveW: number,
  tChG: number,
  tDripT: number,
  tRimTot: number,
  tCaveW: number,
  wfTot: number,
  tWfTot: number,
): void {
  f[SS_F32_LFO4] = rimLobe;
  f[SS_F32_LFO4 + 1] = hissLfo;
  f[SS_F32_LFO4 + 2] = hissLfoB;
  f[SS_F32_LFO4 + 3] = wfChurn;
  f[SS_F32_FOL4] = folLfoL;
  f[SS_F32_FOL4 + 1] = folLfoR;
  f[SS_F32_FOL4 + 2] = decorrAmt;
  f[SS_F32_FOL4 + 3] = dayAlpha;
  f[SS_F32_LP_L] = lpL;
  f[SS_F32_LP_R] = lpR;
  f[SS_F32_K] = k;
  f[SS_F32_GAIN0] = rimGL;
  f[SS_F32_GAIN0 + 1] = rimGR;
  f[SS_F32_GAIN0 + 2] = hissG;
  f[SS_F32_GAIN0 + 3] = folG;
  f[SS_F32_TGT0] = tRimGL;
  f[SS_F32_TGT0 + 1] = tRimGR;
  f[SS_F32_TGT0 + 2] = tHissG;
  f[SS_F32_TGT0 + 3] = tFolG;
  f[SS_F32_GAIN1] = wfGL;
  f[SS_F32_GAIN1 + 1] = wfGR;
  f[SS_F32_GAIN1 + 2] = craftG;
  f[SS_F32_GAIN1 + 3] = dayG;
  f[SS_F32_TGT1] = tWfGL;
  f[SS_F32_TGT1 + 1] = tWfGR;
  f[SS_F32_TGT1 + 2] = tCraftG;
  f[SS_F32_TGT1 + 3] = tDayG;
  f[SS_F32_GAIN2] = chG;
  f[SS_F32_GAIN2 + 1] = dripT;
  f[SS_F32_GAIN2 + 2] = rimTot;
  f[SS_F32_GAIN2 + 3] = caveW;
  f[SS_F32_TGT2] = tChG;
  f[SS_F32_TGT2 + 1] = tDripT;
  f[SS_F32_TGT2 + 2] = tRimTot;
  f[SS_F32_TGT2 + 3] = tCaveW;
  f[SS_F32_GAIN3] = wfTot;
  f[SS_F32_TGT3] = tWfTot;
}

/** Bulk-copies a `[base .. base + chunk)` stereo/mono block into `w.bufL` / `w.bufR`. */
export function copyBlockToSoundscapeWasm(
  w: SoundscapeWasmInstance,
  left: Float32Array,
  right: Float32Array | null,
  base: number,
  chunk: number,
  is128: boolean,
  is4096: boolean,
): void {
  if (is128) {
    w.bufL128.set(left);
    if (right) w.bufR128.set(right);
  } else if (is4096) {
    w.bufL.set(left);
    if (right) w.bufR.set(right);
  } else {
    w.bufL.set(left.subarray(base, base + chunk));
    if (right) w.bufR.set(right.subarray(base, base + chunk));
  }
}

/** Bulk-copies `[0 .. chunk)` from `w.bufL` / `w.bufR` back to `left` / `right` at `base`. */
export function copyBlockFromSoundscapeWasm(
  w: SoundscapeWasmInstance,
  left: Float32Array,
  right: Float32Array | null,
  base: number,
  chunk: number,
  is128: boolean,
  is4096: boolean,
): void {
  if (is128) {
    left.set(w.bufL128);
    if (right) right.set(w.bufR128);
  } else if (is4096) {
    left.set(w.bufL);
    if (right) right.set(w.bufR);
  } else {
    left.set(w.bufL.subarray(0, chunk), base);
    if (right) right.set(w.bufR.subarray(0, chunk), base);
  }
}

/** Soft-limits dry WASM scratch channels directly into `left` / `right` when reverb wet is zero. */
export function applyDryLimiterOut(
  bufL: Float32Array,
  bufR: Float32Array,
  left: Float32Array,
  right: Float32Array | null,
  base: number,
  chunk: number,
  mono: boolean,
): void {
  if (mono) {
    for (let i = 0; i < chunk; i++) {
      const m = flushDenormal(
        Math.tanh(right ? 0.5 * ((bufL[i] ?? 0) + (bufR[i] ?? 0)) : (bufL[i] ?? 0)),
      );
      left[base + i] = m;
      if (right) right[base + i] = m;
    }
  } else {
    for (let i = 0; i < chunk; i++) {
      left[base + i] = flushDenormal(Math.tanh(bufL[i] ?? 0));
      if (right) right[base + i] = flushDenormal(Math.tanh(bufR[i] ?? 0));
    }
  }
}
