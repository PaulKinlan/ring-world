import type { CraftTelemetry, RingSpec } from '@arcward/core';
import { clamp, datan2, dhypot, dsin, dsqrt, floorMod } from '@arcward/detmath';

export type SpinHorizonPresetId = 'live' | 'great' | 'small' | 'bishop';

export type HorizonRegime = 'NOMINAL' | 'CAUTION' | 'STALL_WARN';

export type SpinDirectionTag = 'SPINWARD' | 'ANTISPINWARD' | 'CROSSRING';

export interface SpinHorizonInput {
  readonly spec?: RingSpec;
  readonly craft?: CraftTelemetry | null;
  readonly look?: readonly [number, number] | null;
  readonly presetId?: SpinHorizonPresetId;
  readonly dtS?: number;
  readonly prevPitchDeg?: number;
}

export interface SpinHorizonSample {
  readonly presetId: SpinHorizonPresetId;
  readonly presetLabel: string;
  readonly radiusM: number;
  readonly baseG: number;
  readonly spinVelocityMps: number;
  readonly omegaRadS: number;
  readonly airspeedMps: number;
  readonly spinwardVelMps: number;
  readonly verticalVelMps: number;
  readonly headingDeg: number;
  readonly pitchDeg: number;
  readonly coriolisBankDeg: number;
  readonly rollDeg: number;
  readonly effectiveG: number;
  readonly spinwardG: number;
  readonly antiSpinwardG: number;
  readonly boostGLoad: number;
  readonly airDensity: number;
  readonly dynPressurePa: number;
  readonly stallSpeedMps: number;
  readonly stallMarginPct: number;
  readonly direction: SpinDirectionTag;
  readonly regime: HorizonRegime;
}

export interface SpinHorizonPrefs {
  readonly presetId: SpinHorizonPresetId;
}

export const SPIN_HORIZON_STORAGE_KEY = 'arcward.spin-horizon.v1';
export const MAX_SPIN_HORIZON_PREFS_BYTES = 4096;
const EARTH_G_MS2 = 9.80665;
const RAD_TO_DEG = 180 / Math.PI;
const BASE_STALL_EAS_MPS = 22;

interface PresetShape {
  readonly label: string;
  readonly radiusM: number;
  readonly gravityG: number;
}

const PRESETS: Record<Exclude<SpinHorizonPresetId, 'live'>, PresetShape> = {
  great: { label: 'Great Ring', radiusM: 153_000_000_000, gravityG: 1 },
  small: { label: 'Small Ring', radiusM: 5_000_000, gravityG: 1 },
  bishop: { label: 'Bishop Ring', radiusM: 1_000_000, gravityG: 1 },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function resolveHorizonPreset(
  presetId: SpinHorizonPresetId,
  liveSpec?: RingSpec,
): PresetShape {
  if (presetId !== 'live') {
    return typeof presetId === 'string' && Object.hasOwn(PRESETS, presetId)
      ? PRESETS[presetId as Exclude<SpinHorizonPresetId, 'live'>]
      : PRESETS.great;
  }
  if (!liveSpec || typeof liveSpec !== 'object' || Array.isArray(liveSpec)) return PRESETS.great;
  const radiusM =
    Number.isFinite(liveSpec.radiusM) && liveSpec.radiusM > 1000
      ? liveSpec.radiusM
      : PRESETS.great.radiusM;
  const gravityG = clamp(finiteOr(liveSpec.gravityG, 1), 0.05, 15);
  return {
    label: `Live (${liveSpec.name || liveSpec.ringClass || 'Ring'})`,
    radiusM,
    gravityG,
  };
}

/**
 * Computes deterministic aerospace artificial horizon telemetry, spinward vs
 * antispinward apparent gravity, Coriolis bank-angle compensation, boost G-load,
 * dynamic pressure, and stall margin via `@arcward/detmath`.
 */
export function sampleSpinHorizon(input: SpinHorizonInput): SpinHorizonSample {
  const safeInput: SpinHorizonInput =
    input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const presetId: SpinHorizonPresetId = isValidPresetId(safeInput.presetId)
    ? safeInput.presetId
    : 'live';
  const safeSpec =
    safeInput.spec && typeof safeInput.spec === 'object' && !Array.isArray(safeInput.spec)
      ? safeInput.spec
      : undefined;
  const safeCraft =
    safeInput.craft && typeof safeInput.craft === 'object' && !Array.isArray(safeInput.craft)
      ? safeInput.craft
      : null;
  const safeLook = Array.isArray(safeInput.look) ? safeInput.look : null;
  const preset = resolveHorizonPreset(presetId, safeSpec);
  const radiusM = preset.radiusM;
  const baseG = preset.gravityG;
  const gMs2 = baseG * EARTH_G_MS2;

  const spinVelocityMps = normZero(dsqrt(gMs2 * radiusM));
  const omegaRadS = normZero(spinVelocityMps / radiusM);

  const yawRad = safeLook ? finiteOr(safeLook[0], 0) : 0;
  const lookPitchRad = safeLook ? finiteOr(safeLook[1], 0) : 0;
  const headingDeg = normZero(floorMod(yawRad * RAD_TO_DEG, 360));

  const velS = safeCraft ? finiteOr(safeCraft.velS, 0) : 0;
  const velU = safeCraft ? finiteOr(safeCraft.velU, 0) : 0;
  const velH = safeCraft ? finiteOr(safeCraft.velH, 0) : 0;
  const craftSpeed = safeCraft ? Math.max(0, finiteOr(safeCraft.speedMps, 0)) : 0;

  const horizSpeed = normZero(dhypot(velS, velU));
  const airspeedMps = normZero(Math.max(craftSpeed, dhypot(horizSpeed, velH)));
  const spinwardVelMps = normZero(velS);
  const verticalVelMps = normZero(velH);

  // Spinward vs antispinward apparent centrifuge gravity g_eff = (v_spin +/- v_ground)^2 / (R * g0)
  const denom = radiusM * EARTH_G_MS2;
  const vTotal = spinVelocityMps + spinwardVelMps;
  const effectiveG = normZero((vTotal / denom) * vTotal);
  const speedMag = Math.abs(spinwardVelMps) > 0.1 ? Math.abs(spinwardVelMps) : airspeedMps;
  const vSpin = spinVelocityMps + speedMag;
  const vAnti = spinVelocityMps - speedMag;
  const spinwardG = normZero((vSpin / denom) * vSpin);
  const antiSpinwardG = normZero((vAnti / denom) * vAnti);

  // Pitch from craft climb path when airborne, falling back to camera pitch
  const flightPitchDeg =
    airspeedMps > 1
      ? datan2(velH, Math.max(0.5, horizSpeed)) * RAD_TO_DEG
      : lookPitchRad * RAD_TO_DEG;
  const pitchDeg = normZero(clamp(flightPitchDeg, -85, 85));

  // Coriolis lateral compensation bank angle from vertical velocity & spin frame
  const coriolisLatMs2 = 2 * omegaRadS * verticalVelMps + omegaRadS * velU * 0.5;
  const effGMs2 = Math.max(0.1, effectiveG * EARTH_G_MS2);
  const coriolisBankDeg = normZero(clamp(datan2(coriolisLatMs2, effGMs2) * RAD_TO_DEG, -45, 45));

  // Combine heading-based bank hint + Coriolis compensation
  const turnBankHintDeg = clamp(dsin(yawRad) * (airspeedMps * 0.04), -35, 35);
  const rollDeg = normZero(clamp(coriolisBankDeg + turnBankHintDeg, -75, 75));

  // Boost G-load from pitch rate & thrust-coupled climb acceleration
  const dtS = finiteOr(safeInput.dtS, 0);
  const prevPitch = finiteOr(safeInput.prevPitchDeg, pitchDeg);
  const pitchRateRadS = dtS > 1e-4 ? ((pitchDeg - prevPitch) / dtS) * (Math.PI / 180) : 0;
  const turnNormalG = clamp((airspeedMps * Math.abs(pitchRateRadS)) / EARTH_G_MS2, 0, 6);
  const latG = Math.abs(coriolisLatMs2) / EARTH_G_MS2;
  const boostGLoad = normZero(dhypot(effectiveG + turnNormalG, latG));

  const relDensity = clamp(
    finiteOr(safeCraft ? safeCraft.airDensity : safeSpec?.atmosphere?.density, 1),
    0,
    4,
  );
  const airDensity = normZero(relDensity * 1.225);
  const dynPressurePa = normZero(0.5 * airDensity * airspeedMps * airspeedMps);
  const stallSpeedMps = normZero(
    relDensity > 0.01 ? BASE_STALL_EAS_MPS * dsqrt(Math.max(0.05, effectiveG) / relDensity) : 0,
  );

  const stallMarginPct = normZero(
    stallSpeedMps > 0.1
      ? clamp(((airspeedMps - stallSpeedMps) / stallSpeedMps) * 100, -100, 300)
      : 100,
  );

  let direction: SpinDirectionTag = 'CROSSRING';
  if (spinwardVelMps > 2) {
    direction = 'SPINWARD';
  } else if (spinwardVelMps < -2) {
    direction = 'ANTISPINWARD';
  }

  let regime: HorizonRegime = 'NOMINAL';
  if (airspeedMps > 1 && relDensity > 0.05 && airspeedMps < stallSpeedMps) {
    regime = 'STALL_WARN';
  } else if (
    boostGLoad > 2.8 ||
    Math.abs(coriolisBankDeg) > 10 ||
    (airspeedMps > 1 && stallMarginPct < 20)
  ) {
    regime = 'CAUTION';
  }

  return {
    presetId,
    presetLabel: preset.label,
    radiusM,
    baseG,
    spinVelocityMps,
    omegaRadS,
    airspeedMps,
    spinwardVelMps,
    verticalVelMps,
    headingDeg,
    pitchDeg,
    coriolisBankDeg,
    rollDeg,
    effectiveG,
    spinwardG,
    antiSpinwardG,
    boostGLoad,
    airDensity,
    dynPressurePa,
    stallSpeedMps,
    stallMarginPct,
    direction,
    regime,
  };
}

export function isValidSpinHorizonPresetId(v: unknown): v is SpinHorizonPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

function isValidPresetId(v: unknown): v is SpinHorizonPresetId {
  return isValidSpinHorizonPresetId(v);
}

export function loadSpinHorizonPrefs(storage?: Pick<Storage, 'getItem'> | null): SpinHorizonPrefs {
  const defaults: SpinHorizonPrefs = { presetId: 'live' };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(SPIN_HORIZON_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_SPIN_HORIZON_PREFS_BYTES) {
      return defaults;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const presetId =
      Object.hasOwn(rec, 'presetId') && isValidPresetId(rec.presetId)
        ? rec.presetId
        : defaults.presetId;
    return { presetId };
  } catch {
    return defaults;
  }
}

export function saveSpinHorizonPrefs(
  prefs: SpinHorizonPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const safePrefs =
      prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : undefined;
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      SPIN_HORIZON_STORAGE_KEY,
      JSON.stringify({
        presetId: isValidPresetId(safePrefs?.presetId) ? safePrefs.presetId : 'live',
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
