import type { CraftTelemetry, RingPos, RingSpec } from '@arcward/core';
import { clamp, datan2, dsqrt } from '@arcward/detmath';

export type GravityPresetId = 'live' | 'great' | 'small' | 'bishop';

export type GravityStatusBand = 'EARTHLIKE' | 'MICRO_G' | 'HEAVY_G';

export interface CraftForceVector {
  readonly label: string;
  readonly speedMps: number;
  readonly spinwardG: number;
  readonly antiSpinwardG: number;
  readonly deltaG: number;
}

export interface GravityLabInput {
  readonly spec?: RingSpec;
  readonly pos?: RingPos;
  readonly craft?: CraftTelemetry | null;
  readonly presetId?: GravityPresetId;
  readonly spinwardOffsetMps?: number;
  readonly dropHeightM?: number;
}

export interface GravityLabSample {
  readonly presetId: GravityPresetId;
  readonly presetLabel: string;
  readonly radiusM: number;
  readonly baseG: number;
  readonly spinVelocityMps: number;
  readonly omegaRadS: number;
  readonly rotationPeriodS: number;
  readonly spinwardVelMps: number;
  readonly verticalVelMps: number;
  readonly effectiveG: number;
  readonly deltaFromBaseG: number;
  readonly zeroGThresholdMps: number;
  readonly zeroGProgressPct: number;
  readonly dropHeightM: number;
  readonly dropTimeS: number;
  readonly coriolisDriftM: number;
  readonly coriolisAccelMs2: number;
  readonly plumbCantDeg: number;
  readonly band: GravityStatusBand;
  readonly craftVectors: readonly [CraftForceVector, CraftForceVector, CraftForceVector];
}

export interface GravityLabPrefs {
  readonly presetId: GravityPresetId;
  readonly spinwardOffsetMps: number;
}

export const GRAVITY_LAB_STORAGE_KEY = 'arcward.gravity-lab.v1';
const EARTH_G_MS2 = 9.80665;
const RAD_TO_DEG = 180 / Math.PI;

interface PresetShape {
  readonly label: string;
  readonly radiusM: number;
  readonly gravityG: number;
}

const PRESETS: Record<Exclude<GravityPresetId, 'live'>, PresetShape> = {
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

export function resolveGravityPreset(presetId: GravityPresetId, liveSpec?: RingSpec): PresetShape {
  if (presetId !== 'live') return PRESETS[presetId];
  if (!liveSpec) return PRESETS.great;
  const radiusM =
    Number.isFinite(liveSpec.radiusM) && liveSpec.radiusM > 1000
      ? liveSpec.radiusM
      : PRESETS.great.radiusM;
  const gravityG = clamp(finiteOr(liveSpec.gravityG, 1), 0.05, 15);
  return {
    label: `Live (${liveSpec.name || liveSpec.ringClass})`,
    radiusM,
    gravityG,
  };
}

function craftVector(
  label: string,
  speedMps: number,
  spinMps: number,
  radiusM: number,
): CraftForceVector {
  const denom = radiusM * EARTH_G_MS2;
  const vSpin = spinMps + speedMps;
  const vAnti = spinMps - speedMps;
  const spinwardG = normZero((vSpin * vSpin) / denom);
  const antiSpinwardG = normZero((vAnti * vAnti) / denom);
  return {
    label,
    speedMps,
    spinwardG,
    antiSpinwardG,
    deltaG: normZero(spinwardG - antiSpinwardG),
  };
}

/**
 * Computes rotating-frame artificial gravity, zero-g anti-spinward balance threshold,
 * free-fall Coriolis drift, plumb-bob cant angle, and Walk/Flycycle/Ship vectors
 * via `@arcward/detmath`.
 */
export function sampleGravityLab(input: GravityLabInput): GravityLabSample {
  const presetId: GravityPresetId = input.presetId ?? 'live';
  const preset = resolveGravityPreset(presetId, input.spec);
  const radiusM = preset.radiusM;
  const baseG = preset.gravityG;
  const gMs2 = baseG * EARTH_G_MS2;

  const spinVelocityMps = normZero(dsqrt(gMs2 * radiusM));
  const omegaRadS = normZero(spinVelocityMps / radiusM);
  const rotationPeriodS = normZero((2 * Math.PI * radiusM) / Math.max(1e-6, spinVelocityMps));

  const liveSpinward = input.craft ? finiteOr(input.craft.velS, 0) : 0;
  const spinwardVelMps = normZero(
    clamp(
      liveSpinward + finiteOr(input.spinwardOffsetMps, 0),
      -spinVelocityMps * 1.5,
      spinVelocityMps * 1.5,
    ),
  );
  const verticalVelMps = normZero(input.craft ? finiteOr(input.craft.velH, 0) : 0);

  const vTotal = spinVelocityMps + spinwardVelMps;
  const effectiveG = normZero((vTotal * vTotal) / (radiusM * EARTH_G_MS2));
  const deltaFromBaseG = normZero(effectiveG - baseG);
  const zeroGThresholdMps = normZero(-spinVelocityMps);
  const zeroGProgressPct = normZero(
    clamp((-spinwardVelMps / Math.max(1e-6, spinVelocityMps)) * 100, 0, 150),
  );

  const dropHeightM = normZero(clamp(finiteOr(input.dropHeightM, 100), 1, 20_000));
  const dropGMs2 = Math.max(0.05, effectiveG * EARTH_G_MS2);
  const dropTimeS = normZero(dsqrt((2 * dropHeightM) / dropGMs2));
  const coriolisDriftM = normZero((1 / 3) * omegaRadS * gMs2 * dropTimeS * dropTimeS * dropTimeS);

  // Coriolis lateral acceleration from vertical velocity (or drop end speed if stationary)
  const testVertSpeed = verticalVelMps !== 0 ? verticalVelMps : dropGMs2 * dropTimeS;
  const coriolisAccelMs2 = normZero(2 * omegaRadS * testVertSpeed);
  const plumbCantDeg = normZero(
    datan2(coriolisAccelMs2, Math.max(0.05, effectiveG * EARTH_G_MS2)) * RAD_TO_DEG,
  );

  let band: GravityStatusBand = 'EARTHLIKE';
  if (effectiveG < 0.2) {
    band = 'MICRO_G';
  } else if (effectiveG > baseG * 1.25) {
    band = 'HEAVY_G';
  }

  const craftVectors: readonly [CraftForceVector, CraftForceVector, CraftForceVector] = [
    craftVector('Walk', 5, spinVelocityMps, radiusM),
    craftVector('Flycycle', 90, spinVelocityMps, radiusM),
    craftVector('Ship', 600, spinVelocityMps, radiusM),
  ];

  return {
    presetId,
    presetLabel: preset.label,
    radiusM,
    baseG,
    spinVelocityMps,
    omegaRadS,
    rotationPeriodS,
    spinwardVelMps,
    verticalVelMps,
    effectiveG,
    deltaFromBaseG,
    zeroGThresholdMps,
    zeroGProgressPct,
    dropHeightM,
    dropTimeS,
    coriolisDriftM,
    coriolisAccelMs2,
    plumbCantDeg,
    band,
    craftVectors,
  };
}

function isValidPresetId(v: unknown): v is GravityPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

export function loadGravityLabPrefs(storage?: Pick<Storage, 'getItem'> | null): GravityLabPrefs {
  const defaults: GravityLabPrefs = { presetId: 'live', spinwardOffsetMps: 0 };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(GRAVITY_LAB_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const presetId =
      Object.hasOwn(rec, 'presetId') && isValidPresetId(rec.presetId)
        ? rec.presetId
        : defaults.presetId;
    const spinwardOffsetMps =
      Object.hasOwn(rec, 'spinwardOffsetMps') &&
      typeof rec.spinwardOffsetMps === 'number' &&
      Number.isFinite(rec.spinwardOffsetMps)
        ? normZero(rec.spinwardOffsetMps)
        : 0;
    return { presetId, spinwardOffsetMps };
  } catch {
    return defaults;
  }
}

export function saveGravityLabPrefs(
  prefs: GravityLabPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      GRAVITY_LAB_STORAGE_KEY,
      JSON.stringify({
        presetId: isValidPresetId(prefs.presetId) ? prefs.presetId : 'live',
        spinwardOffsetMps: normZero(prefs.spinwardOffsetMps),
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
