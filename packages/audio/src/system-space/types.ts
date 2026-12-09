// Parameter contract, snapshot adapter, and vacuum-honest mix calculations for
// opt-in M6-A/B system-space acoustics (`docs/tasks/audio-system-space.md`, `29-leaving-the-ring.md`).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Feature flag enabling M6 system-space kinematics and acoustics (`?flags=system-space`). */
export const SYSTEM_SPACE_AUDIO_FLAG = 'system-space';

/** Supported star-system flight phases matching `sim-system-space`. */
export const SYSTEM_SPACE_AUDIO_PHASES = ['on-ring', 'launching', 'orbital', 'returning'] as const;
export type SystemSpaceAudioPhase = (typeof SYSTEM_SPACE_AUDIO_PHASES)[number];

/** One-shot procedural acoustic events during leaving-the-ring & Builders' Gate jumps. */
export const SYSTEM_SPACE_EVENT_KINDS = [
  'rim-launch',
  'plasma-entry',
  'gate-jump',
  'dock-seal',
] as const;
export type SystemSpaceAudioEventKind = (typeof SYSTEM_SPACE_EVENT_KINDS)[number];

export interface SystemSpaceAudioParams {
  /** True only when `?flags=system-space` is enabled (strictly zero audio when false). */
  active: boolean;
  /** Current star-system flight phase. */
  phase: SystemSpaceAudioPhase;
  /** Normalized progress within current launch or return transition (`[0, 1]`). */
  phaseProgress: number;
  /** True while player is sealed inside a pressurized spacecraft cabin (exterior EVA = false). */
  cabinPressurized: boolean;
  /** Interior cabin life-support airflow & hull resonance gain (`[0, 1]`). */
  cabinLevel: number;
  /** Magnetic rim-port rail acceleration thrum drive (`[0, 1]`). */
  launchDrive: number;
  /** Normalized launch rail progression / speed fraction (`[0, 1]`) raising magnetic pitch. */
  launchSpeedFactor: number;
  /** Atmospheric return-entry plasma roar drive (`[0, 1]`, strictly scaled by `airDensity`). */
  returnPlasma: number;
  /** Exterior local air density (`[0, 1]`; `<= 0.001` is pure vacuum -> exact `0` exterior sound). */
  airDensity: number;
  /** Directional azimuth pan (`[-1, 1]`) toward target rim port or Builders' Gate. */
  dockPan: number;
  /** Master system-space linear gain (`[0, 2]`). */
  masterGain: number;
  /** Collapse stereo spatialization to identical L/R mono output (`30-accessibility.md`). */
  mono: boolean;
}

export interface SystemSpaceMixTargets {
  cabinMix: number;
  launchMix: number;
  plasmaMix: number;
  launchHz: number;
}

/** Plain telemetry struct matching `sim-system-space` `SystemSpaceSnapshot` (zero `@arcward/sim` dep). */
export interface SystemSpaceSnapshotAudioInput {
  readonly active: boolean;
  readonly phase: SystemSpaceAudioPhase;
  readonly phaseProgress?: number;
  readonly inOrbitalSpace?: boolean;
  readonly cabinPressurized?: boolean;
  readonly cabinLevel?: number;
  readonly ringSpinMps?: number;
  readonly shipSpeedMps?: number;
  readonly airDensity?: number;
  readonly dockPan?: number;
  readonly masterGain?: number;
  readonly mono?: boolean;
}

export const DEFAULT_SYSTEM_SPACE_AUDIO_PARAMS: Readonly<SystemSpaceAudioParams> = {
  active: false,
  phase: 'on-ring',
  phaseProgress: 0,
  cabinPressurized: false,
  cabinLevel: 0.72,
  launchDrive: 0,
  launchSpeedFactor: 0,
  returnPlasma: 0,
  airDensity: 1,
  dockPan: 0,
  masterGain: 0.75,
  mono: false,
};

export function isSystemSpaceAudioPhase(v: unknown): v is SystemSpaceAudioPhase {
  return v === 'on-ring' || v === 'launching' || v === 'orbital' || v === 'returning';
}

export function isSystemSpaceEventKind(v: unknown): v is SystemSpaceAudioEventKind {
  return v === 'rim-launch' || v === 'plasma-entry' || v === 'gate-jump' || v === 'dock-seal';
}

export function emptySystemSpaceAudioParams(): SystemSpaceAudioParams {
  return { ...DEFAULT_SYSTEM_SPACE_AUDIO_PARAMS };
}

export function emptySystemSpaceMixTargets(): SystemSpaceMixTargets {
  return {
    cabinMix: 0,
    launchMix: 0,
    plasmaMix: 0,
    launchHz: 54,
  };
}

export function sanitizeSystemSpaceAudioParams(
  patch: Readonly<Partial<SystemSpaceAudioParams>> | null | undefined,
  out: SystemSpaceAudioParams = emptySystemSpaceAudioParams(),
): SystemSpaceAudioParams {
  if (!patch || typeof patch !== 'object') return out;
  if (typeof patch.active === 'boolean') out.active = patch.active;
  if (isSystemSpaceAudioPhase(patch.phase)) out.phase = patch.phase;
  out.phaseProgress = clampFinite(patch.phaseProgress, 0, 1, out.phaseProgress);
  if (typeof patch.cabinPressurized === 'boolean') out.cabinPressurized = patch.cabinPressurized;
  out.cabinLevel = clampFinite(patch.cabinLevel, 0, 1, out.cabinLevel);
  out.launchDrive = clampFinite(patch.launchDrive, 0, 1, out.launchDrive);
  out.launchSpeedFactor = clampFinite(patch.launchSpeedFactor, 0, 1, out.launchSpeedFactor);
  out.returnPlasma = clampFinite(patch.returnPlasma, 0, 1, out.returnPlasma);
  out.airDensity = clampFinite(patch.airDensity, 0, 1, out.airDensity);
  out.dockPan = clampFinite(patch.dockPan, -1, 1, out.dockPan);
  out.masterGain = clampFinite(patch.masterGain, 0, 2, out.masterGain);
  if (typeof patch.mono === 'boolean') out.mono = patch.mono;
  return out;
}

export function mergeSystemSpaceAudioParams(
  base: SystemSpaceAudioParams,
  patch: Readonly<Partial<SystemSpaceAudioParams>>,
): SystemSpaceAudioParams {
  return sanitizeSystemSpaceAudioParams(patch, base);
}

/**
 * Computes normalized DSP bus weights cleanly without allocating.
 * Guarantees exact `0` exterior sound in unpressurized vacuum (`airDensity <= 0.001`).
 */
export function computeSystemSpaceMixTargets(
  p: Readonly<SystemSpaceAudioParams>,
  out: SystemSpaceMixTargets = emptySystemSpaceMixTargets(),
): SystemSpaceMixTargets {
  if (!p.active || !Number.isFinite(p.masterGain) || p.masterGain <= 0.0001) {
    out.cabinMix = 0;
    out.launchMix = 0;
    out.plasmaMix = 0;
    out.launchHz = 54;
    return out;
  }

  const air = clamp01(p.airDensity);
  const cabinMix = p.cabinPressurized ? clamp01(p.cabinLevel) : 0;

  // Magnetic rim-rail vibrations transmit structurally into pressurized cabins or dense rim air,
  // but never leak into unpressurized exterior vacuum (`air <= 0.001 && !cabinPressurized`).
  const canConductLaunch = p.cabinPressurized || air > 0.001;
  const rawLaunch =
    p.phase === 'launching' ? Math.max(clamp01(p.launchDrive), 0.15) : clamp01(p.launchDrive);
  const launchMix = canConductLaunch && rawLaunch > 0.001 ? rawLaunch : 0;

  // Atmospheric re-entry plasma strictly requires exterior gas (`air > 0.001`).
  const plasmaAir = air > 0.001 ? clamp01((air - 0.001) / 0.32) : 0;
  const plasmaMix = plasmaAir > 0 ? clamp01(p.returnPlasma) * plasmaAir : 0;

  const speedT = clamp01(p.launchSpeedFactor);
  out.cabinMix = cabinMix;
  out.launchMix = launchMix;
  out.plasmaMix = plasmaMix;
  out.launchHz = 54 + speedT * 136;
  return out;
}

const SHARED_MIX = emptySystemSpaceMixTargets();

/** Returns true when continuous system-space sound buses would emit non-zero energy. */
export function isSystemSpaceAudioActive(p: Readonly<SystemSpaceAudioParams>): boolean {
  computeSystemSpaceMixTargets(p, SHARED_MIX);
  return (
    SHARED_MIX.cabinMix > 0.001 || SHARED_MIX.launchMix > 0.001 || SHARED_MIX.plasmaMix > 0.001
  );
}

/**
 * Maps a `sim-system-space`-shaped snapshot into `SystemSpaceAudioParams` without allocating.
 */
export function systemSpaceParamsFromSnapshot(
  input: SystemSpaceSnapshotAudioInput,
  out: SystemSpaceAudioParams = emptySystemSpaceAudioParams(),
): SystemSpaceAudioParams {
  out.active = Boolean(input.active);
  out.phase = isSystemSpaceAudioPhase(input.phase) ? input.phase : 'on-ring';
  const progress = clamp01(clampFinite(input.phaseProgress, 0, 1, 0));
  out.phaseProgress = progress;

  const airDensity = clamp01(
    clampFinite(
      input.airDensity,
      0,
      1,
      out.phase === 'orbital' ? 0 : out.phase === 'on-ring' ? 1 : 0.08,
    ),
  );
  out.airDensity = airDensity;
  out.cabinPressurized =
    typeof input.cabinPressurized === 'boolean'
      ? input.cabinPressurized
      : out.active && (out.phase === 'launching' || out.phase === 'returning');
  out.cabinLevel = clampFinite(input.cabinLevel, 0, 1, out.cabinPressurized ? 0.72 : 0);

  if (out.phase === 'launching') {
    out.launchDrive = clamp01(0.3 + 0.7 * Math.sin(Math.min(1, progress) * Math.PI * 0.88));
    out.launchSpeedFactor = progress;
    out.returnPlasma = 0;
  } else if (out.phase === 'returning') {
    // Plasma peaks across the middle decel envelope where atmospheric density rises.
    const shockShape = Math.sin(progress * Math.PI);
    out.launchDrive = 0;
    out.launchSpeedFactor = 0;
    out.returnPlasma = clamp01(shockShape * (airDensity > 0.001 ? 1 : 0));
  } else {
    out.launchDrive = 0;
    out.launchSpeedFactor = 0;
    out.returnPlasma = 0;
  }

  out.dockPan = clampFinite(input.dockPan, -1, 1, 0);
  out.masterGain = clampFinite(input.masterGain, 0, 2, 0.75);
  if (typeof input.mono === 'boolean') out.mono = input.mono;
  return out;
}
