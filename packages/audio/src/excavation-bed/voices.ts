// Fixed-pool voice synthesis helpers for `ExcavationBedEngine` (organic damped earth thud +
// band-limited granular soil/gravel/rock scrape + settling grit tail, plus Option B glass ping).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import {
  type ExcavationBedTargets,
  type ExcavationStratum,
  isExcavationStratum,
  STRATUM_ACOUSTIC_PROFILES,
} from './types.ts';

export const EXCAVATION_TWO_PI = Math.PI * 2;
export const EXCAVATION_SILENT_EPS = 1e-5;
export const VOICE_GRIT_ALPHA = 0.008;
export const THUD_PITCH_DECAY = 0.99925;
export const VOICE_MIN_DAMPING_K = 1.25;

export interface BurstVoice {
  active: boolean;
  isGlassPing: boolean;
  env: number;
  decayPerSample: number;
  attackEnv: number;
  attackAlpha: number;
  bodyEnv: number;
  bodyDecay: number;
  minInc: number;
  gritEnv: number;
  phase1: number;
  phase2: number;
  inc1: number;
  inc2: number;
  toneMix: number;
  panL: number;
  panR: number;
  ic1: number;
  ic2: number;
  g: number;
  k: number;
}

export function makeBurstVoice(): BurstVoice {
  return {
    active: false,
    isGlassPing: false,
    env: 0,
    decayPerSample: 0.999,
    attackEnv: 0,
    attackAlpha: 0.01,
    bodyEnv: 0,
    bodyDecay: 0.999,
    minInc: 0,
    gritEnv: 0,
    phase1: 0,
    phase2: 0,
    inc1: 0,
    inc2: 0,
    toneMix: 0,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    ic1: 0,
    ic2: 0,
    g: 0.1,
    k: VOICE_MIN_DAMPING_K,
  };
}

export function configureFractureBurstVoice(
  slot: BurstVoice,
  targets: Readonly<ExcavationBedTargets>,
  invSr: number,
  stratum: ExcavationStratum,
  strength: number,
  pan: number,
): boolean {
  if (targets.masterGain <= 1e-4) return false;
  const safeStratum = isExcavationStratum(stratum) ? stratum : 'soil';
  const profile = STRATUM_ACOUSTIC_PROFILES[safeStratum];
  const amp = clamp01(strength) * (targets.reducedMotion ? 0.55 : 1);
  if (amp <= 0.01) return false;

  const p = targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
  const angle = (p + 1) * (Math.PI * 0.25);
  const vacAtten = targets.inVacuum ? profile.solidConductGain * 0.5 : 1;

  const bodyTauS = safeStratum === 'soil' ? 0.032 : safeStratum === 'basalt' ? 0.026 : 0.022;
  const scrapeTauS =
    safeStratum === 'builderAlloy'
      ? 0.14
      : safeStratum === 'calcite'
        ? 0.12
        : safeStratum === 'basalt'
          ? 0.105
          : 0.095;
  const startThudHz =
    safeStratum === 'soil'
      ? 96
      : safeStratum === 'basalt'
        ? 122
        : safeStratum === 'calcite'
          ? 144
          : 176;
  const floorThudHz =
    safeStratum === 'soil'
      ? 46
      : safeStratum === 'basalt'
        ? 56
        : safeStratum === 'calcite'
          ? 68
          : 84;

  slot.active = true;
  slot.isGlassPing = false;
  slot.env = amp * (targets.inVacuum ? 0.12 : 0.32) * vacAtten;
  slot.decayPerSample = Math.exp(-invSr / scrapeTauS);
  slot.attackEnv = 0;
  slot.attackAlpha = 1 - Math.exp(-invSr / 0.0035);
  slot.bodyEnv = amp * 0.34 * vacAtten;
  slot.bodyDecay = Math.exp(-invSr / bodyTauS);
  slot.minInc = EXCAVATION_TWO_PI * floorThudHz * invSr;
  slot.gritEnv = 0.32;
  slot.phase1 = 0;
  slot.phase2 = 0;
  slot.inc1 = EXCAVATION_TWO_PI * startThudHz * invSr;
  slot.inc2 = EXCAVATION_TWO_PI * profile.resonanceHz * invSr;
  // Zero synthetic tone on soil; subtle deep mineral/hull resonance only on harder strata.
  slot.toneMix =
    safeStratum === 'builderAlloy'
      ? 0.18
      : safeStratum === 'calcite'
        ? 0.05
        : safeStratum === 'basalt'
          ? 0.025
          : 0;
  slot.panL = Math.cos(angle);
  slot.panR = Math.sin(angle);
  slot.ic1 = 0;
  slot.ic2 = 0;
  slot.g = Math.tan(Math.PI * Math.min(profile.crunchHz * invSr, 0.42));
  slot.k = Math.max(VOICE_MIN_DAMPING_K, 1 / Math.max(0.5, profile.crunchQ));
  return true;
}

export function configureGlassGuardVoice(
  slot: BurstVoice,
  targets: Readonly<ExcavationBedTargets>,
  invSr: number,
  strength: number,
  pan: number,
): boolean {
  if (targets.masterGain <= 1e-4) return false;
  const amp = clamp01(strength) * (targets.reducedMotion ? 0.55 : 1);
  if (amp <= 0.01) return false;

  const p = targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
  const angle = (p + 1) * (Math.PI * 0.25);

  slot.active = true;
  slot.isGlassPing = true;
  slot.env = amp * 0.24 * (targets.inVacuum ? 0.65 : 1);
  slot.decayPerSample = Math.exp(-invSr / 0.2);
  slot.attackEnv = 0;
  slot.attackAlpha = 1 - Math.exp(-invSr / 0.0025);
  slot.bodyEnv = 0;
  slot.bodyDecay = 0.999;
  slot.minInc = 0;
  slot.gritEnv = 0;
  slot.phase1 = 0;
  slot.phase2 = 0;
  // Soft crystalline glass-bay guard interval (660 Hz + 988.9 Hz perfect fifth).
  slot.inc1 = EXCAVATION_TWO_PI * 660 * invSr;
  slot.inc2 = EXCAVATION_TWO_PI * 988.9 * invSr;
  slot.toneMix = 0;
  slot.panL = Math.cos(angle);
  slot.panR = Math.sin(angle);
  slot.ic1 = 0;
  slot.ic2 = 0;
  slot.g = 0.1;
  slot.k = VOICE_MIN_DAMPING_K;
  return true;
}

/** Steps one active burst voice by one sample (exact mirror of `excavation-bed-kernel.wat`). */
export function stepBurstVoiceSample(v: BurstVoice, nL: number, nR: number): number {
  v.attackEnv += (1 - v.attackEnv) * v.attackAlpha;

  if (v.isGlassPing) {
    v.phase1 += v.inc1;
    if (v.phase1 >= EXCAVATION_TWO_PI) v.phase1 -= EXCAVATION_TWO_PI;
    v.phase2 += v.inc2;
    if (v.phase2 >= EXCAVATION_TWO_PI) v.phase2 -= EXCAVATION_TWO_PI;
    const outV = (0.68 * Math.sin(v.phase1) + 0.32 * Math.sin(v.phase2)) * v.env * v.attackEnv;
    v.env *= v.decayPerSample;
    if (v.env < EXCAVATION_SILENT_EPS) {
      v.active = false;
      v.env = 0;
      v.attackEnv = 0;
      v.ic1 = 0;
      v.ic2 = 0;
    }
    return outV;
  }

  // Soft damped pitch-dropping earth thud.
  v.phase1 += v.inc1;
  if (v.phase1 >= EXCAVATION_TWO_PI) v.phase1 -= EXCAVATION_TWO_PI;
  const nextInc = v.inc1 * THUD_PITCH_DECAY;
  v.inc1 = Math.max(nextInc, v.minInc);
  const thud = Math.sin(v.phase1) * v.bodyEnv * 0.48;
  v.bodyEnv *= v.bodyDecay;

  // Band-limited granular soil/gravel/rock scrape + settling grit tail.
  const a1 = 1 / (1 + v.g * (v.g + v.k));
  const a2 = v.g * a1;
  const a3 = v.g * a2;
  const v3 = nL - v.ic2;
  const v1 = a1 * v.ic1 + a2 * v3;
  const v2 = v.ic2 + a2 * v.ic1 + a3 * v3;
  v.ic1 = 2 * v1 - v.ic1;
  v.ic2 = 2 * v2 - v.ic2;
  v.gritEnv += (nR * nR - v.gritEnv) * VOICE_GRIT_ALPHA;
  const scrape = (v1 * 0.56 + v2 * 0.44) * (0.5 + 1.35 * v.gritEnv);

  let undertone = 0;
  if (v.toneMix > 0.001) {
    v.phase2 += v.inc2;
    if (v.phase2 >= EXCAVATION_TWO_PI) v.phase2 -= EXCAVATION_TWO_PI;
    undertone = Math.sin(v.phase2) * v.toneMix * 0.3;
  }

  const outV = (thud + (scrape * 0.85 + undertone) * v.env) * v.attackEnv;
  v.env *= v.decayPerSample;
  if (v.env < EXCAVATION_SILENT_EPS && v.bodyEnv < EXCAVATION_SILENT_EPS) {
    v.active = false;
    v.env = 0;
    v.bodyEnv = 0;
    v.attackEnv = 0;
    v.gritEnv = 0;
    v.ic1 = 0;
    v.ic2 = 0;
  }
  return outV;
}
