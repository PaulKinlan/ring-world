import {
  type CraftTelemetry,
  deltaPosS,
  isZeroSpinRing,
  normalisePos,
  type RingPos,
  type RingSpec,
  STANDARD_GRAVITY_MPS2,
  spinGravityG,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, dexp, dhypot, dsqrt, floorMod } from '@arcward/detmath';
import {
  axialMicrogravityState,
  type CylinderPhysicsSpec,
  coriolisAccelerationInto,
  effectiveGravityAt,
  isClosedCylinderPhysics,
  type MicrogravityZone,
  type MutableCylinderAcceleration,
} from '@arcward/sim';

export type FlightDeckProfile = 'walk' | 'flycycle' | 'ship';
export type FlightEnvelopeStatus =
  | 'nominal'
  | 'boost'
  | 'stall'
  | 'overspeed'
  | 'vacuum'
  | 'microgravity';

export interface ProfileEnvelope {
  readonly label: string;
  readonly stallMps: number;
  readonly overspeedMps: number;
  readonly maxBoostDrainPerS: number;
  readonly rechargePerS: number;
}

export interface FlightDeckInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly prevPos?: RingPos | null;
  readonly look: readonly [number, number];
  readonly prevLook?: readonly [number, number] | null;
  readonly dtS?: number;
  readonly profile?: FlightDeckProfile;
  readonly craft?: CraftTelemetry | null;
  readonly boostCharge01?: number;
  readonly boosting?: boolean;
}

export interface FlightDeckTelemetry {
  readonly profile: FlightDeckProfile;
  readonly profileLabel: string;
  readonly status: FlightEnvelopeStatus;
  readonly statusLabel: string;
  readonly speedMps: number;
  readonly speedKph: number;
  readonly spinwardVelMps: number;
  readonly lateralVelMps: number;
  readonly verticalVelMps: number;
  readonly mach: number | null;
  readonly soundSpeedMps: number;
  readonly airDensity: number;
  readonly scaleHeightM: number;
  readonly altMslM: number;
  readonly altAglM: number;
  readonly headingDeg: number;
  readonly pitchDeg: number;
  readonly bankDeg: number;
  readonly baseG: number;
  readonly deltaCentrifugalG: number;
  readonly coriolisSpinwardMps2: number;
  readonly coriolisTotalMps2: number;
  readonly effectiveG: number;
  /** True when flying inside a closed O'Neill cylinder (`ends === 'caps'`). */
  readonly isCylinder: boolean;
  /** Radial distance to the central spin axis `max(0, R - h)` in metres (`null` on open rings). */
  readonly cylinderAxisRadiusM: number | null;
  /** Discrete interior microgravity regime (`null` on open rings). */
  readonly microgravityZone: MicrogravityZone | null;
  readonly boostCharge01: number;
  readonly boostChargePct: number;
  readonly boostActive: boolean;
}

const TWO_PI = 2 * Math.PI;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_G0_MPS2 = STANDARD_GRAVITY_MPS2;
const EARTH_SCALE_HEIGHT_M = 8500;
const SEA_LEVEL_SOUND_MPS = 340.3;
const STRATO_SOUND_MPS = 295.0;
const STRATO_ALT_M = 11000;
const MIN_RADIUS_M = 1000;
const DEFAULT_CIRC_M = 1_000_000;
const coriolisScratch: MutableCylinderAcceleration = { as: 0, au: 0, ah: 0 };

const PROFILE_ENVELOPES: Record<FlightDeckProfile, ProfileEnvelope> = {
  walk: {
    label: 'Foot / Suit',
    stallMps: 0,
    overspeedMps: 85,
    maxBoostDrainPerS: 0.35,
    rechargePerS: 0.22,
  },
  flycycle: {
    label: 'Flycycle',
    stallMps: 18,
    overspeedMps: 380,
    maxBoostDrainPerS: 0.28,
    rechargePerS: 0.18,
  },
  ship: {
    label: 'Ship',
    stallMps: 32,
    overspeedMps: 1400,
    maxBoostDrainPerS: 0.22,
    rechargePerS: 0.2,
  },
};

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function normZero(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  return v;
}

function safeCircM(spec: RingSpec | undefined): number {
  const raw = spec?.circumferenceM;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  const r = spec?.radiusM;
  if (typeof r === 'number' && Number.isFinite(r) && r > 0) return r * TWO_PI;
  return DEFAULT_CIRC_M;
}

function safeRadiusM(spec: RingSpec | undefined, circM: number): number {
  const r = spec?.radiusM;
  if (typeof r === 'number' && Number.isFinite(r) && r >= MIN_RADIUS_M) return r;
  return Math.max(MIN_RADIUS_M, circM / TWO_PI);
}

function resolveFrameSpec(
  spec: RingSpec | undefined,
  radiusM: number,
): { readonly baseG: number; readonly spinMps: number; readonly frameSpec: CylinderPhysicsSpec } {
  const zeroSpin =
    isZeroSpinRing(spec) ||
    (spec?.gravityG === 0 &&
      !(typeof spec?.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0));
  if (zeroSpin) {
    return {
      baseG: 0,
      spinMps: 0,
      frameSpec: { ends: spec?.ends, radiusM, gravityG: 0, spinMps: 0 },
    };
  }
  const hasExplicitSpin =
    typeof spec?.spinMps === 'number' && Number.isFinite(spec.spinMps) && spec.spinMps > 0;
  const gRaw = spec?.gravityG;
  const hasExplicitG = typeof gRaw === 'number' && Number.isFinite(gRaw) && gRaw > 0;
  const baseG = hasExplicitG
    ? clamp(gRaw, 0, 20)
    : hasExplicitSpin
      ? clamp(spinGravityG(radiusM, spec.spinMps), 0, 20)
      : 1;
  const spinMps = hasExplicitSpin ? spec.spinMps : dsqrt(baseG * EARTH_G0_MPS2 * radiusM);
  return {
    baseG,
    spinMps,
    frameSpec: { ends: spec?.ends, radiusM, gravityG: baseG, spinMps },
  };
}

function resolveSafeProfile(profile: unknown): FlightDeckProfile {
  if (typeof profile === 'string' && Object.hasOwn(PROFILE_ENVELOPES, profile)) {
    return profile as FlightDeckProfile;
  }
  return 'flycycle';
}

/** Overflow-safe wrapped circumferential coordinate for `ts0 = 1e305` / `s = 1e308`. */
export function wrapFlightDeckAbsS(pos: RingPos | null | undefined, circM: number): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart =
    Number.isFinite(pos.ts0) && Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(pos.ts0, tilesPerRing) * TILE_BASE_M
      : 0;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(pos.s) ? floorMod(pos.s, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe signed delta along `s`, using canonical `deltaPosS` on normal coordinates. */
export function safeFlightDeckDeltaS(
  from: RingPos | null | undefined,
  to: RingPos | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  const maxSafeTile = 1e11;
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= maxSafeTile &&
    Math.abs(to.ts0) <= maxSafeTile &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapFlightDeckAbsS(from, circM);
  const b = wrapFlightDeckAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function safeRingPos(pos: RingPos | null | undefined, circM: number): RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const rawU = Number.isFinite(pos.u) ? pos.u : 0;
  const rawH = Number.isFinite(pos.h) ? pos.h : 0;
  if (Math.abs(rawTs0) > 1e11 || Math.abs(rawS) > circM * 4) {
    return { ts0: 0, s: wrapFlightDeckAbsS(pos, circM), u: normZero(rawU), h: normZero(rawH) };
  }
  return normalisePos({ ts0: rawTs0, s: rawS, u: rawU, h: rawH }, circM);
}

function shortestAngleDiffRad(prevRad: number, nextRad: number): number {
  return floorMod(nextRad - prevRad + Math.PI, TWO_PI) - Math.PI;
}

export function getFlightProfileEnvelope(profile: FlightDeckProfile): ProfileEnvelope {
  return PROFILE_ENVELOPES[resolveSafeProfile(profile)];
}

export function profileFromCraftTier(tier: CraftTelemetry['tier'] | undefined): FlightDeckProfile {
  if (tier === 'ship') return 'ship';
  if (tier === 'flycycle') return 'flycycle';
  return 'walk';
}

/** Deterministic boost capacitor step for standalone HUD telemetry when `craft` telemetry is inactive. */
export function stepBoostCharge01(
  current01: number,
  boosting: boolean,
  dtS: number,
  profile: FlightDeckProfile,
): number {
  const safeCur = clamp(finiteOr(current01, 1), 0, 1);
  const safeDt = clamp(finiteOr(dtS, 0), 0, 1);
  if (safeDt === 0) return normZero(safeCur);
  const env = PROFILE_ENVELOPES[resolveSafeProfile(profile)];
  const next = boosting
    ? safeCur - env.maxBoostDrainPerS * safeDt
    : safeCur + env.rechargePerS * safeDt;
  return normZero(clamp(next, 0, 1));
}

/**
 * Computes Ringworld cockpit flight & rotating-frame telemetry deterministically
 * using `@arcward/detmath` (`0` raw `Math.*`, `Date`, or `**`).
 */
export function computeFlightDeckTelemetry(input: FlightDeckInput): FlightDeckTelemetry {
  const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : undefined;
  const safeSpec =
    safeInput?.spec && typeof safeInput.spec === 'object' && !Array.isArray(safeInput.spec)
      ? safeInput.spec
      : undefined;
  const safeCraft =
    safeInput?.craft && typeof safeInput.craft === 'object' && !Array.isArray(safeInput.craft)
      ? safeInput.craft
      : null;
  const safePrevLook = Array.isArray(safeInput?.prevLook) ? safeInput.prevLook : null;
  const circM = safeCircM(safeSpec);
  const radiusM = safeRadiusM(safeSpec, circM);
  const { baseG, frameSpec } = resolveFrameSpec(safeSpec, radiusM);
  const profile: FlightDeckProfile = resolveSafeProfile(
    safeInput?.profile ?? (safeCraft ? profileFromCraftTier(safeCraft.tier) : 'flycycle'),
  );
  const envelope = PROFILE_ENVELOPES[profile];

  const curPos = safeRingPos(safeInput?.pos, circM);
  const dtS = finiteOr(safeInput?.dtS, 0);
  const hasLiveCraftMotion =
    safeCraft != null && (safeCraft.mounted === true || safeCraft.tier !== 'none');

  let velS = 0;
  let velU = 0;
  let velH = 0;
  if (hasLiveCraftMotion) {
    velS = finiteOr(safeCraft.velS, 0);
    velU = finiteOr(safeCraft.velU, 0);
    velH = finiteOr(safeCraft.velH, 0);
  } else if (safeInput?.prevPos && dtS > 1e-4) {
    const prevPos = safeRingPos(safeInput.prevPos, circM);
    const ds = safeFlightDeckDeltaS(safeInput.prevPos, safeInput.pos, circM);
    velS = ds / dtS;
    velU = (curPos.u - prevPos.u) / dtS;
    velH = (curPos.h - prevPos.h) / dtS;
  }

  const derivedSpeed = dhypot(dhypot(velS, velU), velH);
  const speedMps = normZero(
    hasLiveCraftMotion ? Math.max(0, finiteOr(safeCraft.speedMps, derivedSpeed)) : derivedSpeed,
  );
  const speedKph = normZero(speedMps * 3.6);

  const altMslM = normZero(curPos.h);
  const altAglM = normZero(
    safeCraft ? finiteOr(safeCraft.altAglM, Math.max(0, curPos.h)) : Math.max(0, curPos.h),
  );

  // Atmospheric scale height H = H_0 * (g_0 / g) from docs/design/01-physics-and-scale.md
  const scaleHeightM = normZero(
    baseG > 0.01 ? EARTH_SCALE_HEIGHT_M * (1 / baseG) : EARTH_SCALE_HEIGHT_M,
  );
  const atmoBaseDensity = clamp(finiteOr(safeSpec?.atmosphere?.density, 1), 0, 4);
  const computedDensity =
    atmoBaseDensity <= 0
      ? 0
      : clamp(atmoBaseDensity * dexp(-Math.max(0, altMslM) / Math.max(1, scaleHeightM)), 0, 4);
  const hasLiveCraftAir =
    hasLiveCraftMotion ||
    (safeCraft != null && typeof safeCraft.airDensity === 'number' && safeCraft.airDensity > 0);
  const airDensity = normZero(
    hasLiveCraftAir
      ? clamp(finiteOr(safeCraft?.airDensity, computedDensity), 0, 4)
      : computedDensity,
  );

  const tropoFrac = clamp(Math.max(0, altMslM) / STRATO_ALT_M, 0, 1);
  const soundSpeedMps = normZero(
    SEA_LEVEL_SOUND_MPS - (SEA_LEVEL_SOUND_MPS - STRATO_SOUND_MPS) * tropoFrac,
  );
  const mach = airDensity >= 0.005 && soundSpeedMps > 1 ? normZero(speedMps / soundSpeedMps) : null;

  const lookArr = Array.isArray(safeInput?.look) ? safeInput.look : ([0, 0] as const);
  const yawRad = finiteOr(lookArr[0], 0);
  const pitchRad = finiteOr(lookArr[1], 0);
  const headingDeg = normZero(floorMod(yawRad * RAD_TO_DEG, 360));
  const pitchDeg = normZero(clamp(pitchRad * RAD_TO_DEG, -89.9, 89.9));

  let bankDeg = 0;
  if (hasLiveCraftMotion) {
    bankDeg = clamp(finiteOr(safeCraft.rollRad, 0) * RAD_TO_DEG, -85, 85);
  } else if (safePrevLook && dtS > 1e-4) {
    const prevYaw = finiteOr(safePrevLook[0], yawRad);
    const yawRate = shortestAngleDiffRad(prevYaw, yawRad) / dtS;
    bankDeg = clamp(-yawRate * 14, -60, 60);
  }
  bankDeg = normZero(bankDeg);

  // End caps (`ends === 'caps'`) gate geometry-only cylinder regime badges and axis radius;
  // rotating-frame gravity & Coriolis use the exact shared @arcward/sim frame helpers on all habitats.
  const cylinderActive = safeSpec ? isClosedCylinderPhysics(safeSpec) : false;
  const micro = cylinderActive && safeSpec ? axialMicrogravityState(frameSpec, altMslM) : null;
  const isCylinder = Boolean(micro?.active);
  const cylinderAxisRadiusM = isCylinder
    ? normZero(Math.max(0, radiusM - Math.max(0, altMslM)))
    : null;
  const microgravityZone: MicrogravityZone | null = isCylinder && micro ? micro.zone : null;

  const effG = Math.max(0, effectiveGravityAt(frameSpec, altMslM, velS) / EARTH_G0_MPS2);
  coriolisAccelerationInto(
    frameSpec,
    { altitudeM: altMslM, vs: velS, vu: velU, vh: velH },
    coriolisScratch,
  );
  const computedEffG = normZero(effG);
  const deltaCentrifugalG = normZero(computedEffG - baseG);
  const coriolisSpinwardMps2 = normZero(-coriolisScratch.ah);
  const coriolisTotalMps2 = normZero(dhypot(coriolisScratch.as, coriolisScratch.ah));
  const effectiveG = normZero(
    hasLiveCraftMotion ? Math.max(0, finiteOr(safeCraft.effectiveG, computedEffG)) : computedEffG,
  );

  const boostCharge01 = normZero(
    clamp(safeCraft ? finiteOr(safeCraft.energy, 1) : finiteOr(safeInput?.boostCharge01, 1), 0, 1),
  );
  const boostChargePct = normZero(Math.round(boostCharge01 * 100));
  const boostActive = Boolean(safeCraft ? safeCraft.boostActive : safeInput?.boosting);

  const inMicrogravity = isCylinder && effectiveG < 0.15;

  let status: FlightEnvelopeStatus = 'nominal';
  let statusLabel = 'NOMINAL';
  if (airDensity < 0.005) {
    status = 'vacuum';
    statusLabel = 'VACUUM / RCS';
  } else if (speedMps > envelope.overspeedMps || effectiveG > 4.5) {
    status = 'overspeed';
    statusLabel = 'OVERSPEED';
  } else if (inMicrogravity) {
    status = 'microgravity';
    statusLabel = 'MICROGRAVITY / AXIS';
  } else if (
    envelope.stallMps > 0 &&
    altAglM > 8 &&
    speedMps > 0.25 &&
    speedMps < envelope.stallMps &&
    !safeCraft?.grounded
  ) {
    status = 'stall';
    statusLabel = 'LOW SPD / STALL';
  } else if (boostActive) {
    status = 'boost';
    statusLabel = 'BOOST ACTIVE';
  }

  return {
    profile,
    profileLabel: envelope.label,
    status,
    statusLabel,
    speedMps: normZero(speedMps),
    speedKph,
    spinwardVelMps: normZero(velS),
    lateralVelMps: normZero(velU),
    verticalVelMps: normZero(velH),
    mach,
    soundSpeedMps,
    airDensity,
    scaleHeightM,
    altMslM,
    altAglM,
    headingDeg,
    pitchDeg,
    bankDeg,
    baseG: normZero(baseG),
    deltaCentrifugalG,
    coriolisSpinwardMps2,
    coriolisTotalMps2,
    effectiveG,
    isCylinder,
    cylinderAxisRadiusM,
    microgravityZone,
    boostCharge01,
    boostChargePct,
    boostActive,
  };
}

export function formatCompassCardinal(headingDeg: number): string {
  const wrapped = floorMod(finiteOr(headingDeg, 0), 360);
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
  const idx = Math.floor((wrapped + 22.5) / 45) % 8;
  return dirs[idx < 0 ? idx + 8 : idx] ?? 'N';
}

export function formatSigned(value: number, decimals: number): string {
  const safe = normZero(finiteOr(value, 0));
  const scale = decimals === 0 ? 1 : decimals === 1 ? 10 : decimals === 2 ? 100 : 1000;
  const rounded = Math.round(Math.abs(safe) * scale) / scale;
  if (rounded === 0) return (0).toFixed(decimals);
  return `${safe >= 0 ? '+' : '-'}${rounded.toFixed(decimals)}`;
}
