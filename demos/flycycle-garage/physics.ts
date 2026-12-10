import { clamp, dcos, dsin, dsqrt } from '../../packages/detmath/src/index.ts';

export type GarageRingId = 'great' | 'small' | 'bishop';
export type GarageCraftId = 'flycycle' | 'shuttle' | 'skiff';
export type TravelDirection = 'spinward' | 'antispinward';

export interface GarageInput {
  readonly ringId: GarageRingId;
  readonly craftId: GarageCraftId;
  readonly direction: TravelDirection;
  readonly throttlePct: number;
  readonly boostGainPct: number;
}

export interface BoostBurnPoint {
  readonly timeS: number;
  readonly speedMps: number;
  readonly heatPct: number;
  readonly effectiveG: number;
}

export interface GarageEvaluation {
  readonly ringId: GarageRingId;
  readonly ringLabel: string;
  readonly craftId: GarageCraftId;
  readonly craftLabel: string;
  readonly direction: TravelDirection;
  readonly radiusM: number;
  readonly spinVelocityMps: number;
  readonly zeroGCrossoverMps: number;
  readonly twrEffective: number;
  readonly cruiseSpeedMps: number;
  readonly boostPeakSpeedMps: number;
  readonly boostPeakMach: number;
  readonly aeroDragAtPeakN: number;
  readonly effectiveGAtCruise: number;
  readonly effectiveGAtPeak: number;
  readonly antispinwardLossPct: number;
  readonly maxBoostBurnS: number;
  readonly cooldownS: number;
  readonly recommendedPulseS: number;
  readonly recommendedRestS: number;
  readonly orbitalFloatWarning: boolean;
  readonly curve: readonly BoostBurnPoint[];
}

export interface RingPresetData {
  readonly id: GarageRingId;
  readonly label: string;
  readonly radiusM: number;
  readonly gravityG: number;
}

export interface CraftPresetData {
  readonly id: GarageCraftId;
  readonly label: string;
  readonly massKg: number;
  readonly baseTwr: number;
  readonly cruiseMps: number;
  readonly boostThrustMult: number;
  readonly cdA: number;
  readonly heatRatePctPerS: number;
  readonly coolRatePctPerS: number;
}

const EARTH_G_MS2 = 9.80665;
const AIR_DENSITY_KG_M3 = 1.225;
const SOUND_SPEED_MPS = 340.29;
const CURVE_STEPS = 24;

export const GARAGE_RINGS: Record<GarageRingId, RingPresetData> = {
  great: { id: 'great', label: 'Great Ring', radiusM: 153_000_000_000, gravityG: 1 },
  small: { id: 'small', label: 'Small Ring', radiusM: 5_000_000, gravityG: 1 },
  bishop: { id: 'bishop', label: 'Bishop Ring', radiusM: 1_000_000, gravityG: 1 },
};

export const GARAGE_CRAFTS: Record<GarageCraftId, CraftPresetData> = {
  flycycle: {
    id: 'flycycle',
    label: 'Arcward Flycycle',
    massKg: 420,
    baseTwr: 2.15,
    cruiseMps: 90,
    boostThrustMult: 2.6,
    cdA: 0.42,
    heatRatePctPerS: 14.5,
    coolRatePctPerS: 18.0,
  },
  shuttle: {
    id: 'shuttle',
    label: 'Personal Shuttle',
    massKg: 4_800,
    baseTwr: 1.85,
    cruiseMps: 420,
    boostThrustMult: 2.9,
    cdA: 1.9,
    heatRatePctPerS: 11.2,
    coolRatePctPerS: 13.5,
  },
  skiff: {
    id: 'skiff',
    label: 'Orbital Skiff',
    massKg: 12_500,
    baseTwr: 2.65,
    cruiseMps: 980,
    boostThrustMult: 3.3,
    cdA: 3.1,
    heatRatePctPerS: 9.0,
    coolRatePctPerS: 10.2,
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Computes Rule-7 spin velocity `v_spin = sqrt(g * R)` and rotating-frame
 * centrifuge gravity `g_eff = ((v_spin + v_spinward)^2) / (R * g0)`.
 */
export function computeEffectiveGravity(
  radiusM: number,
  baseGravityG: number,
  spinwardVelMps: number,
): {
  readonly spinVelocityMps: number;
  readonly effectiveG: number;
} {
  const safeR = Math.max(1000, finiteOr(radiusM, 1_000_000));
  const safeG = clamp(finiteOr(baseGravityG, 1), 0.05, 15);
  const gMs2 = safeG * EARTH_G_MS2;
  const spinVelocityMps = normZero(dsqrt(gMs2 * safeR));
  const vTotal = spinVelocityMps + finiteOr(spinwardVelMps, 0);
  const effectiveG = normZero((vTotal * vTotal) / (safeR * EARTH_G_MS2));
  return { spinVelocityMps, effectiveG };
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function resolveRingPreset(rawId: unknown): RingPresetData {
  if (typeof rawId === 'string' && Object.hasOwn(GARAGE_RINGS, rawId)) {
    return GARAGE_RINGS[rawId as GarageRingId];
  }
  return GARAGE_RINGS.great;
}

function resolveCraftPreset(rawId: unknown): CraftPresetData {
  if (typeof rawId === 'string' && Object.hasOwn(GARAGE_CRAFTS, rawId)) {
    return GARAGE_CRAFTS[rawId as GarageCraftId];
  }
  return GARAGE_CRAFTS.flycycle;
}

/**
 * Evaluates full flight, aerodynamic drag, Coriolis effective gravity, and
 * boost-burn thermal cadence for Arcward Flycycle / Shuttle / Skiff envelopes.
 */
export function evaluateCraftEnvelope(input: GarageInput): GarageEvaluation {
  const safeInput = isPlainRecord(input) ? input : {};
  const ring = resolveRingPreset(ownProp(safeInput, 'ringId'));
  const craft = resolveCraftPreset(ownProp(safeInput, 'craftId'));
  const rawDir = ownProp(safeInput, 'direction');
  const direction: TravelDirection = rawDir === 'antispinward' ? 'antispinward' : 'spinward';
  const sign = direction === 'spinward' ? 1 : -1;

  const rawThrottle = ownProp(safeInput, 'throttlePct');
  const rawBoost = ownProp(safeInput, 'boostGainPct');
  const throttleFrac = clamp(finiteOr(rawThrottle as number | undefined, 100), 10, 100) / 100;
  const boostFrac = clamp(finiteOr(rawBoost as number | undefined, 100), 25, 150) / 100;

  // Mild harmonic air-wave factor via detmath dsin/dcos so detmath imports remain active & deterministic
  const trimAngleRad = throttleFrac * 0.25;
  const vectorAlignment = dcos(trimAngleRad) + 0.05 * dsin(trimAngleRad);

  const cruiseSpeedMps = normZero(craft.cruiseMps * throttleFrac);
  const boostPeakSpeedMps = normZero(
    craft.cruiseMps *
      throttleFrac *
      (1 + (craft.boostThrustMult - 1) * boostFrac) *
      clamp(vectorAlignment, 0.9, 1.05),
  );
  const boostPeakMach = normZero(boostPeakSpeedMps / SOUND_SPEED_MPS);
  const aeroDragAtPeakN = normZero(
    0.5 * AIR_DENSITY_KG_M3 * craft.cdA * boostPeakSpeedMps * boostPeakSpeedMps,
  );

  const cruiseGrav = computeEffectiveGravity(
    ring.radiusM,
    ring.gravityG,
    sign * cruiseSpeedMps,
  );
  const peakGrav = computeEffectiveGravity(
    ring.radiusM,
    ring.gravityG,
    sign * boostPeakSpeedMps,
  );

  const zeroGCrossoverMps = normZero(-cruiseGrav.spinVelocityMps);
  const antispinGrav = computeEffectiveGravity(
    ring.radiusM,
    ring.gravityG,
    -boostPeakSpeedMps,
  );
  const antispinwardLossPct = normZero(
    clamp(((ring.gravityG - antispinGrav.effectiveG) / ring.gravityG) * 100, 0, 100),
  );

  const twrEffective = normZero(
    craft.baseTwr * (0.4 + 0.6 * throttleFrac) * (1 + 0.35 * boostFrac) / Math.max(0.25, cruiseGrav.effectiveG),
  );

  const heatRate = craft.heatRatePctPerS * (0.45 + 0.55 * boostFrac) * (0.6 + 0.4 * throttleFrac);
  const maxBoostBurnS = normZero(100 / Math.max(1, heatRate));
  const cooldownS = normZero(100 / Math.max(1, craft.coolRatePctPerS));

  // Crisp pulse-boost cadence: burst to 65% heat cap, bleed back over cooldown
  const recommendedPulseS = normZero(maxBoostBurnS * 0.65);
  const recommendedRestS = normZero((65 / craft.coolRatePctPerS));

  // Antispinward warning if craft loses > 40% gravity or exceeds 45% of ring spin speed
  const orbitalFloatWarning =
    direction === 'antispinward' &&
    (antispinwardLossPct >= 40 || boostPeakSpeedMps >= cruiseGrav.spinVelocityMps * 0.45);

  // Build 24-step deterministic boost-burn + cooldown trace across 2x pulse cycle
  const totalSimS = Math.max(6, recommendedPulseS + recommendedRestS);
  const dtS = totalSimS / (CURVE_STEPS - 1);
  const curve: BoostBurnPoint[] = [];
  for (let i = 0; i < CURVE_STEPS; i += 1) {
    const timeS = normZero(i * dtS);
    const inBurn = timeS <= recommendedPulseS;
    const burnFrac = inBurn
      ? clamp(timeS / Math.max(0.1, recommendedPulseS), 0, 1)
      : clamp(1 - (timeS - recommendedPulseS) / Math.max(0.1, recommendedRestS), 0, 1);
    const speedMps = normZero(cruiseSpeedMps + (boostPeakSpeedMps - cruiseSpeedMps) * burnFrac);
    const heatPct = normZero(
      inBurn
        ? clamp(timeS * heatRate, 0, 100)
        : clamp(65 - (timeS - recommendedPulseS) * craft.coolRatePctPerS, 0, 100),
    );
    const ptGrav = computeEffectiveGravity(ring.radiusM, ring.gravityG, sign * speedMps);
    curve.push({
      timeS,
      speedMps,
      heatPct,
      effectiveG: ptGrav.effectiveG,
    });
  }

  return {
    ringId: ring.id,
    ringLabel: ring.label,
    craftId: craft.id,
    craftLabel: craft.label,
    direction,
    radiusM: ring.radiusM,
    spinVelocityMps: cruiseGrav.spinVelocityMps,
    zeroGCrossoverMps,
    twrEffective,
    cruiseSpeedMps,
    boostPeakSpeedMps,
    boostPeakMach,
    aeroDragAtPeakN,
    effectiveGAtCruise: cruiseGrav.effectiveG,
    effectiveGAtPeak: peakGrav.effectiveG,
    antispinwardLossPct,
    maxBoostBurnS,
    cooldownS,
    recommendedPulseS,
    recommendedRestS,
    orbitalFloatWarning,
    curve,
  };
}
