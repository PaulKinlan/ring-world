import {
  type BuildersGatePhase,
  type BuildersGateSample,
  type BuildersGateTargets,
  computeBuildersGateTargets,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { clamp01, ringSpecSeedUint32 } from './shared.ts';
import { BUILDERS_GATE_VACUUM_DENSITY } from './thresholds.ts';

function isBuildersGatePhase(v: unknown): v is BuildersGatePhase {
  return (
    v === 'on-ring' ||
    v === 'rim-port' ||
    v === 'launching' ||
    v === 'orbital' ||
    v === 'gate-transit'
  );
}

/** Default base gain for `builders-gate` (M6 orbital cabin vacuum hush, harmonic choir & rim launch rail). */
export const AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN = 0.17;

/** Live status snapshot for the `builders-gate` M6 orbital cabin, choir & rim-launch AudioWorklet bridge. */
export interface AudioDirectorBuildersGateStatus {
  readonly active: boolean;
  readonly phase: BuildersGatePhase;
  readonly cabinPressurized: boolean;
  readonly airDensity: number;
  readonly gateProximity: number;
  readonly railCharge: number;
  readonly speedFactor: number;
  readonly orbitalHush: number;
  readonly gateChoir: number;
  readonly orbitalCabinHush: number;
  readonly railResonance: number;
  readonly railHz: number;
  readonly exteriorVacuumSilent: boolean;
}

export interface BuildBuildersGateInput {
  readonly spec: RingSpec | null | undefined;
  readonly altitudeM: number;
  readonly phase?: BuildersGatePhase | null;
  readonly craftMounted?: boolean;
  readonly craftRegime?: string | null;
  readonly craftSpeedMps?: number;
  readonly craftAirDensity?: number | null;
  readonly rcsAuthority?: number;
  readonly orbitalHandoffReady?: boolean;
  readonly cabinPressurized?: boolean;
  readonly gateProximity?: number;
  readonly gatePan?: number;
  readonly railCharge?: number;
  readonly orbitalHush?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, altitude, and M6 craft-flight-envelope / system-space telemetry into a
 * `BuildersGateSample` (enforcing strict exterior EVA vacuum silence vs pressurized orbital cabin
 * conduction).
 */
export function buildBuildersGateSample(input: BuildBuildersGateInput): BuildersGateSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 0;
  const rawSpecDensity = spec?.atmosphere?.density;
  const specDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const rawAirDensity =
    typeof input.craftAirDensity === 'number' && Number.isFinite(input.craftAirDensity)
      ? Math.max(0, Math.min(4, input.craftAirDensity))
      : specDensity <= BUILDERS_GATE_VACUUM_DENSITY || altitudeM >= 28_000
        ? 0
        : specDensity;
  const safeAirDensity = rawAirDensity <= BUILDERS_GATE_VACUUM_DENSITY ? 0 : rawAirDensity;

  const gateProximity = clamp01(input.gateProximity ?? 0);
  const gatePan =
    typeof input.gatePan === 'number' && Number.isFinite(input.gatePan)
      ? Math.max(-1, Math.min(1, input.gatePan))
      : 0;
  const railCharge = clamp01(input.railCharge ?? 0);
  const rcsAuthority = clamp01(input.rcsAuthority ?? 0);
  const craftSpeedMps =
    typeof input.craftSpeedMps === 'number' && Number.isFinite(input.craftSpeedMps)
      ? Math.max(0, input.craftSpeedMps)
      : 0;
  const speedFactor = clamp01(craftSpeedMps / 800);
  const craftMounted = Boolean(input.craftMounted);
  const regime = typeof input.craftRegime === 'string' ? input.craftRegime : '';
  const orbitalHandoffReady = Boolean(input.orbitalHandoffReady);

  let phase: BuildersGatePhase;
  if (isBuildersGatePhase(input.phase) && input.phase !== 'on-ring') {
    phase = input.phase;
  } else if (
    orbitalHandoffReady ||
    regime === 'orbital-handoff' ||
    (craftMounted && (regime === 'exosphere-rcs' || altitudeM >= 20_000))
  ) {
    phase = 'orbital';
  } else if (
    railCharge > 0.15 ||
    (craftMounted && regime === 'stratosphere-blend' && craftSpeedMps >= 120)
  ) {
    phase = 'launching';
  } else if (gateProximity > 0.08) {
    phase = 'rim-port';
  } else {
    phase = 'on-ring';
  }

  const cabinPressurized = Boolean(input.cabinPressurized || craftMounted);
  const derivedHush =
    phase === 'orbital' || phase === 'gate-transit'
      ? Math.max(0.65, rcsAuthority)
      : rcsAuthority * 0.5;
  const orbitalHush = clamp01(Math.max(input.orbitalHush ?? 0, derivedHush));

  return {
    phase,
    cabinPressurized,
    airDensity: safeAirDensity,
    gateProximity,
    gatePan,
    railCharge,
    speedFactor,
    orbitalHush,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x6b1d_4e29),
  };
}

/** Resolves live `AudioDirectorBuildersGateStatus` from a `BuildersGateSample` and active flag. */
export function resolveAudioDirectorBuildersGateStatus(
  active: boolean,
  sample: Readonly<BuildersGateSample>,
  precomputed?: Readonly<BuildersGateTargets> | null,
): AudioDirectorBuildersGateStatus {
  const t = precomputed ?? computeBuildersGateTargets(sample);
  return {
    active,
    phase: sample.phase,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    gateProximity: sample.gateProximity,
    railCharge: sample.railCharge,
    speedFactor: sample.speedFactor,
    orbitalHush: sample.orbitalHush,
    gateChoir: t.gateChoir,
    orbitalCabinHush: t.orbitalCabinHush,
    railResonance: t.railResonance,
    railHz: t.railHz,
    exteriorVacuumSilent: t.exteriorVacuumSilent,
  };
}

export function formatAudioDirectorBuildersGateStatus(
  active: boolean,
  sample: Readonly<BuildersGateSample>,
  precomputed?: Readonly<BuildersGateTargets> | null,
): AudioDirectorBuildersGateStatus {
  if (precomputed) {
    return {
      active,
      phase: sample.phase,
      cabinPressurized: sample.cabinPressurized,
      airDensity: sample.airDensity,
      gateProximity: sample.gateProximity,
      railCharge: sample.railCharge,
      speedFactor: sample.speedFactor,
      orbitalHush: sample.orbitalHush,
      gateChoir: precomputed.gateChoir,
      orbitalCabinHush: precomputed.orbitalCabinHush,
      railResonance: precomputed.railResonance,
      railHz: precomputed.railHz,
      exteriorVacuumSilent: precomputed.exteriorVacuumSilent,
    };
  }
  return {
    active,
    phase: sample.phase,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    gateProximity: sample.gateProximity,
    railCharge: sample.railCharge,
    speedFactor: sample.speedFactor,
    orbitalHush: sample.orbitalHush,
    gateChoir: 0,
    orbitalCabinHush: 0,
    railResonance: 0,
    railHz: 0,
    exteriorVacuumSilent: sample.airDensity <= BUILDERS_GATE_VACUUM_DENSITY,
  };
}
