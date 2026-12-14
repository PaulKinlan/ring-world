import {
  type CraftTelemetry,
  deltaPosS,
  isZeroSpinRing,
  type RingPos,
  type RingSpec,
  STANDARD_GRAVITY_MPS2,
  spinGravityG,
} from '@arcward/core';
import { clamp, datan2, dhypot, dsin, dsqrt, floorMod } from '@arcward/detmath';
import {
  type CylinderPhysicsSpec,
  coriolisAccelerationInto,
  cylinderAngularVelocityRadS,
  cylinderRimSpeedMps,
  effectiveGravityAt,
  type MutableCylinderAcceleration,
} from '@arcward/sim';

export type SpinHorizonPresetId = 'live' | 'great' | 'small' | 'bishop';

export type HorizonRegime = 'NOMINAL' | 'CAUTION' | 'STALL_WARN';

export type SpinDirectionTag = 'SPINWARD' | 'ANTISPINWARD' | 'CROSSRING';

export interface SpinHorizonInput {
  readonly spec?: RingSpec;
  readonly pos?: RingPos | null;
  readonly prevPos?: RingPos | null;
  readonly altitudeM?: number;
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
const EARTH_G_MS2 = STANDARD_GRAVITY_MPS2;
const TWO_PI = 2 * Math.PI;
const RAD_TO_DEG = 180 / Math.PI;
const BASE_STALL_EAS_MPS = 22;
const coriolisScratch: MutableCylinderAcceleration = { as: 0, au: 0, ah: 0 };

interface PresetShape {
  readonly label: string;
  readonly radiusM: number;
  readonly gravityG: number;
  readonly spinMps?: number;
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

function safeHorizonDeltaS(from: RingPos, to: RingPos, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    return Number.isFinite(fast) ? normZero(fast) : 0;
  }
  return 0;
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
  const label = `Live (${liveSpec.name || liveSpec.ringClass || 'Ring'})`;
  const hasExplicitSpin =
    typeof liveSpec.spinMps === 'number' &&
    Number.isFinite(liveSpec.spinMps) &&
    liveSpec.spinMps > 0;
  const zeroSpin = isZeroSpinRing(liveSpec) || (liveSpec.gravityG === 0 && !hasExplicitSpin);
  if (zeroSpin) {
    return { label, radiusM, gravityG: 0, spinMps: 0 };
  }
  const hasExplicitG =
    typeof liveSpec.gravityG === 'number' &&
    Number.isFinite(liveSpec.gravityG) &&
    liveSpec.gravityG > 0;
  const gravityG = hasExplicitG
    ? clamp(liveSpec.gravityG, 0, 15)
    : hasExplicitSpin
      ? clamp(spinGravityG(radiusM, liveSpec.spinMps), 0, 15)
      : 1;
  return {
    label,
    radiusM,
    gravityG,
    ...(hasExplicitSpin ? { spinMps: liveSpec.spinMps } : {}),
  };
}

/**
 * Computes deterministic aerospace artificial horizon telemetry, spinward vs
 * antispinward apparent gravity, Coriolis bank-angle compensation, boost G-load,
 * dynamic pressure, and stall margin using shared `@arcward/sim` rotating-frame helpers.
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
  const curPos =
    safeInput.pos && typeof safeInput.pos === 'object' && !Array.isArray(safeInput.pos)
      ? safeInput.pos
      : null;
  const prevPos =
    safeInput.prevPos && typeof safeInput.prevPos === 'object' && !Array.isArray(safeInput.prevPos)
      ? safeInput.prevPos
      : null;
  const safeLook = Array.isArray(safeInput.look) ? safeInput.look : null;
  const preset = resolveHorizonPreset(presetId, safeSpec);
  const radiusM = preset.radiusM;
  const baseG = preset.gravityG;
  const frameSpec: CylinderPhysicsSpec = {
    ends: presetId === 'live' ? safeSpec?.ends : undefined,
    radiusM,
    gravityG: baseG,
    ...(preset.spinMps !== undefined ? { spinMps: preset.spinMps } : {}),
  };

  const spinVelocityMps = normZero(cylinderRimSpeedMps(frameSpec));
  const omegaRadS = normZero(cylinderAngularVelocityRadS(frameSpec));

  const yawRad = safeLook ? finiteOr(safeLook[0], 0) : 0;
  const lookPitchRad = safeLook ? finiteOr(safeLook[1], 0) : 0;
  const headingDeg = normZero(floorMod(yawRad * RAD_TO_DEG, 360));

  const dtS = finiteOr(safeInput.dtS, 0);
  const altitudeM = finiteOr(safeInput.altitudeM, curPos ? finiteOr(curPos.h, 0) : 0);
  const hasLiveCraftMotion =
    safeCraft != null && (safeCraft.mounted === true || safeCraft.tier !== 'none');

  let velS = 0;
  let velU = 0;
  let velH = 0;
  if (hasLiveCraftMotion) {
    velS = finiteOr(safeCraft.velS, 0);
    velU = finiteOr(safeCraft.velU, 0);
    velH = finiteOr(safeCraft.velH, 0);
  } else if (curPos && prevPos && dtS > 1e-4) {
    const circM =
      safeSpec && Number.isFinite(safeSpec.circumferenceM) && safeSpec.circumferenceM > 0
        ? safeSpec.circumferenceM
        : radiusM * TWO_PI;
    const ds = safeHorizonDeltaS(prevPos, curPos, circM);
    const prevU = finiteOr(prevPos.u, 0);
    const curU = finiteOr(curPos.u, prevU);
    const prevH = finiteOr(prevPos.h, altitudeM);
    velS = ds / dtS;
    velU = (curU - prevU) / dtS;
    velH = (altitudeM - prevH) / dtS;
  }
  const craftSpeed = hasLiveCraftMotion ? Math.max(0, finiteOr(safeCraft.speedMps, 0)) : 0;

  const horizSpeed = normZero(dhypot(velS, velU));
  const airspeedMps = normZero(Math.max(craftSpeed, dhypot(horizSpeed, velH)));
  const spinwardVelMps = normZero(velS);
  const verticalVelMps = normZero(velH);

  // Exact rotating-frame apparent gravity at local radius r_eff = max(1, R - altitudeM).
  const effectiveG = normZero(
    effectiveGravityAt(frameSpec, altitudeM, spinwardVelMps) / EARTH_G_MS2,
  );
  const speedMag = Math.abs(spinwardVelMps) > 0.1 ? Math.abs(spinwardVelMps) : airspeedMps;
  const spinwardG = normZero(effectiveGravityAt(frameSpec, altitudeM, speedMag) / EARTH_G_MS2);
  const antiSpinwardG = normZero(effectiveGravityAt(frameSpec, altitudeM, -speedMag) / EARTH_G_MS2);

  // Pitch from craft climb path when airborne, falling back to camera pitch
  const flightPitchDeg =
    airspeedMps > 1
      ? datan2(velH, Math.max(0.5, horizSpeed)) * RAD_TO_DEG
      : lookPitchRad * RAD_TO_DEG;
  const pitchDeg = normZero(clamp(flightPitchDeg, -85, 85));

  // Shared rotating-frame Coriolis acceleration (axial velocity u has zero Coriolis: aU = 0).
  coriolisAccelerationInto(
    frameSpec,
    { altitudeM, vs: spinwardVelMps, vu: velU, vh: verticalVelMps },
    coriolisScratch,
  );
  const coriolisLatMs2 = coriolisScratch.as;
  const effGMs2 = Math.max(0.1, effectiveG * EARTH_G_MS2);
  const coriolisBankDeg = normZero(clamp(datan2(coriolisLatMs2, effGMs2) * RAD_TO_DEG, -45, 45));

  // Combine heading-based bank hint + Coriolis compensation
  const turnBankHintDeg = clamp(dsin(yawRad) * (airspeedMps * 0.04), -35, 35);
  const rollDeg = normZero(clamp(coriolisBankDeg + turnBankHintDeg, -75, 75));

  // Boost G-load from pitch rate & thrust-coupled climb acceleration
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
