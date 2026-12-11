// Pure parameter types, world-state adapter, and activity weights for `audio-fauna`
// (`docs/tasks/audio-fauna.md`, `docs/design/25-audio.md`, `docs/design/30-accessibility.md`).
// Zero heap allocations inside audio/simulation hot-path helpers.
import { airDensityScale, DEFAULT_AIR_THICKNESS_M } from '../ambience/params.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** URL query flag (`?flags=fauna`) enabling wildlife audio synthesis. */
export const FAUNA_AUDIO_FLAG = 'fauna';

/** Local compatibility mirror of `worldgen-fauna` `FaunaBodyPlan` (merged cleanly when `PR #1286` lands). */
export type FaunaBodyPlanMirror = 'grazer' | 'glider' | 'shoaler' | 'burrower' | 'construct';

/** Local compatibility mirror of `worldgen-fauna` `ActivityCycle`. */
export type ActivityCycleMirror = 'diurnal' | 'crepuscular' | 'nocturnal' | 'continuous';

/** Continuous environmental and accessibility parameters driving `FaunaVoice`. */
export interface FaunaAudioParams {
  /** Aggregate nearby wildlife concentration in `[0, 1]`. */
  faunaDensity: number;
  /** Underlying ecology productivity/health in `[0, 1]`. */
  ecologyHealth: number;
  /** Canopy / shorebird melodic chirp rate in `[0, 1]`. */
  birdActivity: number;
  /** Insect stridulation / cicada swarm intensity in `[0, 1]`. */
  insectActivity: number;
  /** Soaring aerial glider vocalization intensity in `[0, 1]`. */
  gliderActivity: number;
  /** Stereo pan toward dominant glider call in `[-1, 1]`. */
  gliderPan: number;
  /** Nearby ground grazing / herd vocalization proximity in `[0, 1]`. */
  herdProximity: number;
  /** Stereo pan toward nearest herd in `[-1, 1]`. */
  herdPan: number;
  /** Local daylight fraction in `[0, 1]` (`0` night, `~0.4` twilight, `1` high noon). */
  daylight: number;
  /** Explicit crepuscular dawn/dusk chorus intensity in `[0, 1]`. */
  dawnDuskFactor: number;
  /** Overhead / cave / indoor enclosure muffling in `[0, 1]`. */
  shelter: number;
  /** Underwater submersion blend in `[0, 1]` (`1` silences terrestrial/aerial fauna). */
  submerged: number;
  /** Atmospheric density multiplier in `[0, 4]` (`0` vacuum -> strict silence). */
  airDensity: number;
  /** Local air slab thickness in metres (`0` vacuum). */
  airThicknessM: number;
  /** Listener height above datum in metres (`>= airThicknessM` falls silent in thin air). */
  heightM: number;
  /** Independent accessibility gain trim in `[0, 2]` (`30-accessibility.md`). */
  faunaGain: number;
  /** Collapse stereo bird/glider/herd panning identically (`30-accessibility.md`). */
  mono: boolean;
}

export const DEFAULT_FAUNA_AUDIO_PARAMS: Readonly<FaunaAudioParams> = {
  faunaDensity: 0,
  ecologyHealth: 0.65,
  birdActivity: 0,
  insectActivity: 0,
  gliderActivity: 0,
  gliderPan: 0,
  herdProximity: 0,
  herdPan: 0,
  daylight: 0.75,
  dawnDuskFactor: 0,
  shelter: 0,
  submerged: 0,
  airDensity: 1,
  airThicknessM: DEFAULT_AIR_THICKNESS_M,
  heightM: 0,
  faunaGain: 1,
  mono: false,
};

/** Pre-computed normalized acoustic weights for `FaunaVoice` and cue rules. */
export interface FaunaActivityWeights {
  dawnBoost: number;
  birdMix: number;
  insectMix: number;
  gliderMix: number;
  herdMix: number;
  /** Combined air-density, submersion, and accessibility gain scale (`0` -> silent). */
  envScale: number;
}

/** High-level world summary input adapted into `FaunaAudioParams` without allocating. */
export interface FaunaWorldAudioInput {
  readonly ecologyHealth?: number;
  readonly birdScore?: number;
  readonly insectScore?: number;
  readonly gliderCount?: number;
  readonly grazerCount?: number;
  readonly burrowerCount?: number;
  readonly gliderPan?: number;
  readonly herdPan?: number;
  readonly daylight?: number;
  readonly shelter?: number;
  readonly submerged?: number;
  readonly airDensity?: number;
  readonly airThicknessM?: number;
  readonly heightM?: number;
  /** Listener height above local terrain in metres (`0` = ground level; attenuates ground/canopy fauna when flying). */
  readonly aglM?: number;
  readonly faunaGain?: number;
  readonly mono?: boolean;
}

export function emptyFaunaAudioParams(): FaunaAudioParams {
  return { ...DEFAULT_FAUNA_AUDIO_PARAMS };
}

export function emptyFaunaActivityWeights(): FaunaActivityWeights {
  return {
    dawnBoost: 1,
    birdMix: 0,
    insectMix: 0,
    gliderMix: 0,
    herdMix: 0,
    envScale: 0,
  };
}

/** Sanitizes `input` into preallocated `out`, clamping every numeric field cleanly. */
export function sanitizeFaunaAudioParams(
  input: Readonly<Partial<FaunaAudioParams>> | null | undefined,
  out: FaunaAudioParams,
): FaunaAudioParams {
  const s = input && typeof input === 'object' ? input : {};
  out.faunaDensity = clampFinite(s.faunaDensity, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.faunaDensity);
  out.ecologyHealth = clampFinite(s.ecologyHealth, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.ecologyHealth);
  out.birdActivity = clampFinite(s.birdActivity, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.birdActivity);
  out.insectActivity = clampFinite(
    s.insectActivity,
    0,
    1,
    DEFAULT_FAUNA_AUDIO_PARAMS.insectActivity,
  );
  out.gliderActivity = clampFinite(
    s.gliderActivity,
    0,
    1,
    DEFAULT_FAUNA_AUDIO_PARAMS.gliderActivity,
  );
  out.gliderPan = clampFinite(s.gliderPan, -1, 1, DEFAULT_FAUNA_AUDIO_PARAMS.gliderPan);
  out.herdProximity = clampFinite(s.herdProximity, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.herdProximity);
  out.herdPan = clampFinite(s.herdPan, -1, 1, DEFAULT_FAUNA_AUDIO_PARAMS.herdPan);
  out.daylight = clampFinite(s.daylight, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.daylight);
  out.dawnDuskFactor = clampFinite(
    s.dawnDuskFactor,
    0,
    1,
    DEFAULT_FAUNA_AUDIO_PARAMS.dawnDuskFactor,
  );
  out.shelter = clampFinite(s.shelter, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.shelter);
  out.submerged = clampFinite(s.submerged, 0, 1, DEFAULT_FAUNA_AUDIO_PARAMS.submerged);
  out.airDensity = clampFinite(s.airDensity, 0, 4, DEFAULT_FAUNA_AUDIO_PARAMS.airDensity);
  out.airThicknessM = clampFinite(
    s.airThicknessM,
    0,
    1e7,
    DEFAULT_FAUNA_AUDIO_PARAMS.airThicknessM,
  );
  out.heightM = clampFinite(s.heightM, -1e6, 1e7, DEFAULT_FAUNA_AUDIO_PARAMS.heightM);
  out.faunaGain = clampFinite(s.faunaGain, 0, 2, DEFAULT_FAUNA_AUDIO_PARAMS.faunaGain);
  out.mono = typeof s.mono === 'boolean' ? s.mono : DEFAULT_FAUNA_AUDIO_PARAMS.mono;
  return out;
}

/** Merges a partial patch over `target` with full finite sanitization. */
export function mergeFaunaAudioParams(
  target: FaunaAudioParams,
  patch: Readonly<Partial<FaunaAudioParams>> | null | undefined,
): FaunaAudioParams {
  if (!patch || typeof patch !== 'object') return target;
  target.faunaDensity = clampFinite(patch.faunaDensity, 0, 1, target.faunaDensity);
  target.ecologyHealth = clampFinite(patch.ecologyHealth, 0, 1, target.ecologyHealth);
  target.birdActivity = clampFinite(patch.birdActivity, 0, 1, target.birdActivity);
  target.insectActivity = clampFinite(patch.insectActivity, 0, 1, target.insectActivity);
  target.gliderActivity = clampFinite(patch.gliderActivity, 0, 1, target.gliderActivity);
  target.gliderPan = clampFinite(patch.gliderPan, -1, 1, target.gliderPan);
  target.herdProximity = clampFinite(patch.herdProximity, 0, 1, target.herdProximity);
  target.herdPan = clampFinite(patch.herdPan, -1, 1, target.herdPan);
  target.daylight = clampFinite(patch.daylight, 0, 1, target.daylight);
  target.dawnDuskFactor = clampFinite(patch.dawnDuskFactor, 0, 1, target.dawnDuskFactor);
  target.shelter = clampFinite(patch.shelter, 0, 1, target.shelter);
  target.submerged = clampFinite(patch.submerged, 0, 1, target.submerged);
  target.airDensity = clampFinite(patch.airDensity, 0, 4, target.airDensity);
  target.airThicknessM = clampFinite(patch.airThicknessM, 0, 1e7, target.airThicknessM);
  target.heightM = clampFinite(patch.heightM, -1e6, 1e7, target.heightM);
  target.faunaGain = clampFinite(patch.faunaGain, 0, 2, target.faunaGain);
  if (typeof patch.mono === 'boolean') target.mono = patch.mono;
  return target;
}

/** Idle zero-node gate predicate: false whenever wildlife audio must stay strictly silent. */
export function isFaunaAudioActive(p: Readonly<FaunaAudioParams> | null | undefined): boolean {
  if (!p || typeof p !== 'object') return false;
  if (
    !(p.faunaGain > 0) ||
    !(p.airDensity > 0) ||
    !(p.airThicknessM > 0) ||
    p.heightM >= p.airThicknessM ||
    p.submerged >= 0.99
  ) {
    return false;
  }
  return (
    p.faunaDensity > 0.005 ||
    p.birdActivity > 0.005 ||
    p.insectActivity > 0.005 ||
    p.gliderActivity > 0.005 ||
    p.herdProximity > 0.005
  );
}

/**
 * Computes effective guild mixes from wildlife densities, time of day, and environmental attenuation.
 * Allocates zero objects when caller passes `out`.
 */
export function computeFaunaActivityWeights(
  p: Readonly<FaunaAudioParams> | null | undefined,
  out: FaunaActivityWeights = emptyFaunaActivityWeights(),
): FaunaActivityWeights {
  if (!p || typeof p !== 'object') {
    out.birdMix = 0;
    out.insectMix = 0;
    out.gliderMix = 0;
    out.herdMix = 0;
    out.dawnBoost = 1;
    out.envScale = 0;
    return out;
  }
  const air = airDensityScale(p.airDensity, p.heightM, p.airThicknessM);
  const dry = 1 - clamp01(p.submerged);
  const shelterAtt = 1 - 0.72 * clamp01(p.shelter);
  const gain = clampFinite(p.faunaGain, 0, 2, 1);
  out.envScale = air * dry * shelterAtt * gain;

  const daylight = clampFinite(p.daylight, 0, 1, 0.75);
  const twilightCurve = clamp01(4 * daylight * (1 - daylight));
  const dawnFactor = Math.max(clamp01(p.dawnDuskFactor), twilightCurve);
  out.dawnBoost = 1 + 0.85 * dawnFactor;

  const eco = 0.4 + 0.6 * clamp01(p.ecologyHealth);
  const dayBirdFactor = 0.25 + 0.75 * clamp01(daylight * 1.45);
  const nightInsectFactor = 0.25 + 0.75 * clamp01(1 - daylight * 1.25 + 0.4 * dawnFactor);

  out.birdMix = clamp01(
    Math.max(clamp01(p.birdActivity), clamp01(p.faunaDensity) * 0.65) *
      eco *
      dayBirdFactor *
      (0.75 + 0.35 * dawnFactor),
  );
  out.insectMix = clamp01(
    Math.max(clamp01(p.insectActivity), clamp01(p.faunaDensity) * 0.55) * eco * nightInsectFactor,
  );
  out.gliderMix = clamp01(clamp01(p.gliderActivity) * (0.65 + 0.35 * dayBirdFactor));
  out.herdMix = clamp01(clamp01(p.herdProximity) * (0.75 + 0.25 * eco));
  return out;
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Converts high-level ecology & nearby wildlife counts into sanitized `FaunaAudioParams`. */
export function faunaParamsFromWorldState(
  input: FaunaWorldAudioInput | null | undefined,
  out: FaunaAudioParams = emptyFaunaAudioParams(),
): FaunaAudioParams {
  const s: Partial<FaunaWorldAudioInput> = input && typeof input === 'object' ? input : {};
  const eco = clampFinite(s.ecologyHealth, 0, 1, 0.65);
  const daylight = clampFinite(s.daylight, 0, 1, 0.75);
  const dawnDusk = clamp01(4 * daylight * (1 - daylight));
  const aglM = clampFinite(s.aglM, 0, 1e7, 0);
  const birdAglAtt = 1 - smoothstep01(18, 90, aglM);
  const insectAglAtt = 1 - smoothstep01(10, 55, aglM);
  const herdAglAtt = 1 - smoothstep01(15, 80, aglM);
  const groundAglAtt = Math.max(birdAglAtt, insectAglAtt, herdAglAtt);

  const gliderAct = clamp01((s.gliderCount ?? 0) * 0.35);
  const herdAct = clamp01(((s.grazerCount ?? 0) + (s.burrowerCount ?? 0) * 0.4) * 0.2 * herdAglAtt);
  const birdAct = clampFinite(s.birdScore, 0, 1, eco * 0.65 * (0.4 + 0.6 * daylight)) * birdAglAtt;
  const insectAct =
    clampFinite(
      s.insectScore,
      0,
      1,
      eco * 0.6 * (0.35 + 0.65 * clamp01(1 - daylight + 0.35 * dawnDusk)),
    ) * insectAglAtt;
  const density = clamp01(
    Math.max(eco * 0.7 * groundAglAtt, birdAct, insectAct, gliderAct, herdAct),
  );

  out.faunaDensity = density;
  out.ecologyHealth = eco;
  out.birdActivity = birdAct;
  out.insectActivity = insectAct;
  out.gliderActivity = gliderAct;
  out.gliderPan = clampFinite(s.gliderPan, -1, 1, 0);
  out.herdProximity = herdAct;
  out.herdPan = clampFinite(s.herdPan, -1, 1, 0);
  out.daylight = daylight;
  out.dawnDuskFactor = dawnDusk;
  out.shelter = clampFinite(s.shelter, 0, 1, 0);
  out.submerged = clampFinite(s.submerged, 0, 1, 0);
  out.airDensity = clampFinite(s.airDensity, 0, 4, 1);
  out.airThicknessM = clampFinite(s.airThicknessM, 0, 1e7, DEFAULT_AIR_THICKNESS_M);
  out.heightM = clampFinite(s.heightM, -1e6, 1e7, 0);
  out.faunaGain = clampFinite(s.faunaGain, 0, 2, 1);
  out.mono = Boolean(s.mono);
  return out;
}
