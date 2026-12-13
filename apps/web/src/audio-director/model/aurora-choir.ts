import {
  type AuroraChoirMode,
  type AuroraChoirSample,
  type AuroraChoirTargets,
  type BuildersGatePhase,
  computeAuroraChoirTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import {
  clamp01,
  isPoseInOptionBWindow,
  resolveOptionBStripCount,
  ringSpecSeedUint32,
} from './shared.ts';
import { AURORA_CHOIR_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `aurora-choir` (M3/M6 polar aurora curtain, shadow-square eclipse corona & Option B skylight choir). */
export const AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN = 0.14;

/** Minimum cooldown (ms) between automatic aurora corona glint impulses on storm onset. */
export const AUDIO_DIRECTOR_AURORA_GLINT_COOLDOWN_MS = 15_000;

/** Live status snapshot for the `aurora-choir` M3/M6 magnetospheric aurora & shadow-square eclipse AudioWorklet bridge. */
export interface AudioDirectorAuroraChoirStatus {
  readonly active: boolean;
  readonly mode: AuroraChoirMode;
  readonly auroraIntensity: number;
  readonly eclipseDepth: number;
  readonly nightFactor: number;
  readonly altitudeM: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly choirLevel: number;
  readonly whisperLevel: number;
  readonly glintRateHz: number;
  readonly windowTransmission: number;
}

export interface BuildAuroraChoirSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly daylight: number;
  readonly eclipse: number;
  readonly altitudeM: number;
  readonly caveEnclosure?: number;
  readonly buildersGateProximity?: number;
  readonly buildersGatePhase?: BuildersGatePhase | null;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves magnetospheric aurora choir mode from live eclipse, Builders' Gate proximity, and world generator. */
export function resolveAuroraChoirMode(input: {
  readonly spec: Pick<RingSpec, 'generator'> | null | undefined;
  readonly eclipseDepth: number;
  readonly buildersGateProximity?: number;
  readonly buildersGatePhase?: BuildersGatePhase | null;
}): AuroraChoirMode {
  const eclipse = clamp01(input.eclipseDepth);
  if (eclipse >= 0.25) return 'eclipse-corona';
  const gateProx = clamp01(input.buildersGateProximity ?? 0);
  const phase = input.buildersGatePhase;
  if (
    gateProx >= 0.25 ||
    phase === 'launching' ||
    phase === 'orbital' ||
    phase === 'gate-transit' ||
    input.spec?.generator === 'orbital-ring-v1'
  ) {
    return 'relay-harmonic';
  }
  if (input.spec?.generator === 'bioluminescent-fjords-v1') {
    return 'fjord-phosphor';
  }
  return 'polar-curtain';
}

function isPoseInOptionBSkylightWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'> | null | undefined,
  pos: RingPos | null | undefined,
): boolean {
  if (!spec || !pos) return false;
  const stripCount = resolveOptionBStripCount(spec);
  if (stripCount < 2) return false;
  return isPoseInOptionBWindow(
    { ends: 'caps', bands: stripCount, circumferenceM: spec.circumferenceM },
    pos,
  );
}

/**
 * Maps live RingSpec, pose, daylight/eclipse light sample, altitude, subterranean occlusion, and
 * Builders' Gate telemetry into an Option-B-skylight-honest, vacuum-honest `AuroraChoirSample`
 * (brightens skyward harmonic transmission under O'Neill Option B glass bays; exact `0.0000`
 * silence in vacuum, on wrecked hulks, or during serene midday).
 */
export function buildAuroraChoirSample(input: BuildAuroraChoirSampleInput): AuroraChoirSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = wrecked || specAirDensity <= AURORA_CHOIR_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const daylight = clamp01(input.daylight);
  const nightFactor = clamp01(1 - daylight);
  const eclipseDepth = clamp01(input.eclipse);
  const altitudeM =
    typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM)
      ? Math.max(0, Math.min(30_000, input.altitudeM))
      : 0;
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const gateProx = clamp01(input.buildersGateProximity ?? 0);
  const mode = resolveAuroraChoirMode({
    spec,
    eclipseDepth,
    buildersGateProximity: gateProx,
    buildersGatePhase: input.buildersGatePhase,
  });

  const halfW =
    typeof spec?.widthM === 'number' && Number.isFinite(spec.widthM) && spec.widthM > 0
      ? spec.widthM * 0.5
      : 0;
  const rawU = input.pos && Number.isFinite(input.pos.u) ? Math.abs(input.pos.u) : 0;
  const rimFrac = halfW > 0 ? clamp01(rawU / halfW) : 0;
  const rimFactor = clamp01((rimFrac - 0.35) / 0.57);

  let biomeBoost = 0;
  const gen = spec?.generator;
  if (gen === 'bioluminescent-fjords-v1') biomeBoost = 0.32;
  else if (gen === 'glacial-icecap-v1' || gen === 'glacial-lagoons-v1') biomeBoost = 0.24;
  else if (gen === 'orbital-ring-v1') biomeBoost = 0.18;
  else if (gen === 'oneill-banded-v1' && inOptionBWindow) biomeBoost = 0.12;

  const skyClear = clamp01(1 - caveOcclusion * 0.92);
  const isQuietMidday =
    daylight > 0.94 &&
    eclipseDepth <= 0.12 &&
    gateProx < 0.25 &&
    input.buildersGatePhase !== 'orbital' &&
    input.buildersGatePhase !== 'gate-transit';

  const rawAurora = isQuietMidday
    ? 0
    : clamp01(
        (nightFactor * 0.62 +
          rimFactor * 0.38 +
          biomeBoost +
          eclipseDepth * 0.45 +
          gateProx * 0.4) *
          skyClear,
      );

  return {
    mode,
    auroraIntensity: airDensity <= 0 ? 0 : rawAurora,
    eclipseDepth: airDensity <= 0 ? 0 : clamp01(eclipseDepth * skyClear),
    nightFactor,
    altitudeM,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5a7f_3c91),
  };
}

/** Resolves live `AudioDirectorAuroraChoirStatus` from an `AuroraChoirSample` and active flag. */
export function resolveAudioDirectorAuroraChoirStatus(
  active: boolean,
  sample: Readonly<AuroraChoirSample>,
  precomputed?: Readonly<AuroraChoirTargets> | null,
): AudioDirectorAuroraChoirStatus {
  const t = precomputed ?? computeAuroraChoirTargets(sample);
  return {
    active,
    mode: sample.mode,
    auroraIntensity: sample.auroraIntensity,
    eclipseDepth: sample.eclipseDepth,
    nightFactor: sample.nightFactor,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    choirLevel: t.choirLevel,
    whisperLevel: t.whisperLevel,
    glintRateHz: t.glintRateHz,
    windowTransmission: t.windowTransmission,
  };
}

export function formatAudioDirectorAuroraChoirStatus(
  active: boolean,
  sample: Readonly<AuroraChoirSample>,
  precomputed?: Readonly<AuroraChoirTargets> | null,
): AudioDirectorAuroraChoirStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      auroraIntensity: sample.auroraIntensity,
      eclipseDepth: sample.eclipseDepth,
      nightFactor: sample.nightFactor,
      altitudeM: sample.altitudeM,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      choirLevel: precomputed.choirLevel,
      whisperLevel: precomputed.whisperLevel,
      glintRateHz: precomputed.glintRateHz,
      windowTransmission: precomputed.windowTransmission,
    };
  }
  return {
    active,
    mode: sample.mode,
    auroraIntensity: sample.auroraIntensity,
    eclipseDepth: sample.eclipseDepth,
    nightFactor: sample.nightFactor,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= AURORA_CHOIR_VACUUM_DENSITY,
    choirLevel: 0,
    whisperLevel: 0,
    glintRateHz: 0,
    windowTransmission: 0,
  };
}
