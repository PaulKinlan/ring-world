// Rule-7 Ringworld physics, scale, spin-gravity, Coriolis, rimwall scale-height,
// and @arcward/light shadow-square / orbital eclipse timeline evaluator.
// Uses docs/design/01-physics-and-scale.md formulas + real @arcward/light & @arcward/detmath.
import {
  CIRC_QUANTUM_M,
  type KnownRingClass,
  type RingSpec,
  type Seed,
} from '../../packages/core/src/index.ts';
import { datan2, dcos, dsin, dsqrt } from '../../packages/detmath/src/index.ts';
import {
  createLightSample,
  dayLengthS,
  lightAtInto,
  timeForDayFraction,
} from '../../packages/light/src/index.ts';

export const RING_G0_MPS2 = 9.80665;
export const SCALE_HEIGHT_G0_M = 8500;
export const EARTH_SURFACE_AREA_M2 = 5.100644719e14;
export const TWO_PI = Math.PI * 2;
export const RAD_TO_DEG = 180 / Math.PI;

export type CraftProfileId = 'walk' | 'flycycle' | 'ship';

export interface CraftProfile {
  readonly id: CraftProfileId;
  readonly label: string;
  readonly speedMps: number;
}

export const CRAFT_PROFILES: readonly CraftProfile[] = [
  { id: 'walk', label: 'Walk / Sprint', speedMps: 5 },
  { id: 'flycycle', label: 'Flycycle', speedMps: 90 },
  { id: 'ship', label: 'Rim Ship', speedMps: 600 },
];

export interface RingPhysicsMetrics {
  readonly ringClass: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly spinSpeedMps: number;
  readonly angularRateRadS: number;
  readonly rotationPeriodS: number;
  readonly surfaceAreaEarths: number;
  readonly groundRise100KmM: number;
  readonly groundRise1000KmM: number;
  readonly archDistOverheadM: number;
  readonly archWidthOverheadDeg: number;
  readonly scaleHeightM: number;
  readonly minRimWall12HM: number;
  readonly craftSpeedMps: number;
  readonly spinwardApparentG: number;
  readonly antiSpinwardApparentG: number;
  readonly spinwardDeltaG: number;
  readonly antiSpinwardDeltaG: number;
  readonly coriolisAccelMps2: number;
}

export interface EclipseTimelinePoint {
  readonly fraction: number;
  readonly sunVisible: number;
  readonly skyLight: number;
  readonly sunElevationDeg: number;
  readonly inEclipseOrNight: boolean;
}

export interface PresetReferenceInfo {
  readonly id: KnownRingClass;
  readonly title: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly gravityG: number;
  readonly rimWallHeightM: number;
  readonly lightKind: 'squares' | 'orbital';
  readonly dayLengthS: number;
  readonly plateCount: number;
}

export const REFERENCE_PRESETS: readonly PresetReferenceInfo[] = [
  {
    id: 'great',
    title: 'Great ring (Niven scale)',
    radiusM: 1.53e11,
    widthM: 1.6e9,
    gravityG: 1,
    rimWallHeightM: 1.5e6,
    lightKind: 'squares',
    dayLengthS: 108_000,
    plateCount: 20,
  },
  {
    id: 'orbital',
    title: 'Orbital (Banks scale)',
    radiusM: 1.86e9,
    widthM: 6.0e6,
    gravityG: 1,
    rimWallHeightM: 6.0e5,
    lightKind: 'orbital',
    dayLengthS: 86_400,
    plateCount: 0,
  },
  {
    id: 'tuned',
    title: 'Tuned ring (6° arch)',
    radiusM: 1.0e8,
    widthM: 2.0e7,
    gravityG: 1,
    rimWallHeightM: 5.0e5,
    lightKind: 'orbital',
    dayLengthS: 20_160,
    plateCount: 0,
  },
  {
    id: 'small',
    title: 'Small ring (Halo scale)',
    radiusM: 5.0e6,
    widthM: 3.2e5,
    gravityG: 1,
    rimWallHeightM: 3.0e5,
    lightKind: 'orbital',
    dayLengthS: 4_500,
    plateCount: 0,
  },
  {
    id: 'bishop',
    title: 'Bishop ring (1,000 km)',
    radiusM: 1.0e6,
    widthM: 5.0e5,
    gravityG: 1,
    rimWallHeightM: 2.0e5,
    lightKind: 'orbital',
    dayLengthS: 2_004,
    plateCount: 0,
  },
];

function quantiseCircumference(rawCircumferenceM: number): number {
  const quanta = Math.max(1, Math.round(rawCircumferenceM / CIRC_QUANTUM_M));
  return quanta * CIRC_QUANTUM_M;
}

/**
 * Builds a complete, `@arcward/light`-compatible `RingSpec` for one of the 5 reference
 * classes in `docs/design/01-physics-and-scale.md` without runtime `import.meta.glob`.
 */
export function buildReferenceRingSpec(presetId: KnownRingClass): RingSpec {
  const ref = REFERENCE_PRESETS.find((p) => p.id === presetId) ?? REFERENCE_PRESETS[0]!;
  const circumferenceM = quantiseCircumference(TWO_PI * ref.radiusM);
  const radiusM = circumferenceM / TWO_PI;
  const gAccel = ref.gravityG * RING_G0_MPS2;
  const spinMps = dsqrt(gAccel * radiusM);
  const rotationS = circumferenceM / spinMps;

  const light =
    ref.lightKind === 'squares'
      ? {
          kind: 'squares' as const,
          plates: {
            count: ref.plateCount,
            plateRadiusM: 0.28 * radiusM,
            angularLength: (TWO_PI / ref.plateCount) * 0.42,
            periodS: ref.dayLengthS * ref.plateCount,
            phase: 0,
          },
        }
      : {
          kind: 'orbital' as const,
          orbit: {
            tiltRad: 0.22,
            dayLengthS: ref.dayLengthS,
            phase: 0,
          },
        };

  return {
    gen: '1-dev',
    name: 'amber-hollow',
    seed: 1n as Seed,
    ringClass: ref.id,
    radiusM,
    widthM: ref.widthM,
    circumferenceM,
    gravityG: ref.gravityG,
    spinMps,
    rotationS,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.97, 0.9],
      angularRadiusRad: ref.lightKind === 'squares' ? 6.957e8 / radiusM : 6.957e8 / 1.496e11,
    },
    light,
    oceanFraction: 0.35,
    atmosphere: {
      density: 1,
      tintRGB: [0.16, 0.42, 1],
      haze: 0.22,
    },
    condition: 'pristine',
    rimWallHeightM: ref.rimWallHeightM,
  };
}

/** Computes Ringworld scale, curvature, apparent spin-gravity delta-g, and Coriolis readouts. */
export function computeRingPhysicsMetrics(
  spec: RingSpec,
  craftSpeedMps = 0,
): RingPhysicsMetrics {
  const radiusM = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1;
  const widthM = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 1;
  const gravityG = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
  const gAccel = gravityG * RING_G0_MPS2;
  const spinSpeedMps = dsqrt(gAccel * radiusM);
  const circumferenceM = TWO_PI * radiusM;
  const rotationPeriodS = spinSpeedMps > 0 ? circumferenceM / spinSpeedMps : 0;
  const angularRateRadS = radiusM > 0 ? spinSpeedMps / radiusM : 0;
  const surfaceAreaEarths = (circumferenceM * widthM) / EARTH_SURFACE_AREA_M2;
  const groundRise100KmM = (100_000 * 100_000) / (2 * radiusM);
  const groundRise1000KmM = (1_000_000 * 1_000_000) / (2 * radiusM);
  const archDistOverheadM = 2 * radiusM;
  const archWidthOverheadDeg = (widthM / archDistOverheadM) * RAD_TO_DEG;
  const scaleHeightM = SCALE_HEIGHT_G0_M / gravityG;
  const minRimWall12HM = 12 * scaleHeightM;

  const vCraft = Number.isFinite(craftSpeedMps) && craftSpeedMps >= 0 ? craftSpeedMps : 0;
  const vSpinward = spinSpeedMps + vCraft;
  const vAnti = Math.max(0, spinSpeedMps - vCraft);
  const spinwardApparentG = (vSpinward * vSpinward) / (radiusM * RING_G0_MPS2);
  const antiSpinwardApparentG = (vAnti * vAnti) / (radiusM * RING_G0_MPS2);
  const coriolisAccelMps2 = 2 * angularRateRadS * vCraft;

  return {
    ringClass: spec.ringClass,
    radiusM,
    widthM,
    circumferenceM,
    gravityG,
    spinSpeedMps,
    angularRateRadS,
    rotationPeriodS,
    surfaceAreaEarths,
    groundRise100KmM,
    groundRise1000KmM,
    archDistOverheadM,
    archWidthOverheadDeg,
    scaleHeightM,
    minRimWall12HM,
    craftSpeedMps: vCraft,
    spinwardApparentG,
    antiSpinwardApparentG,
    spinwardDeltaG: spinwardApparentG - gravityG,
    antiSpinwardDeltaG: antiSpinwardApparentG - gravityG,
    coriolisAccelMps2,
  };
}

/** Computes apparent arch width (deg) and distance (m) at ring-angle `phiRad` in `(0, pi]`. */
export function archViewAtAngle(
  spec: RingSpec,
  phiRad: number,
): { readonly distanceM: number; readonly elevationDeg: number; readonly widthDeg: number } {
  const safePhi = Math.max(1e-3, Math.min(Math.PI, Number.isFinite(phiRad) ? phiRad : Math.PI));
  const halfPhi = safePhi * 0.5;
  const sinHalf = Math.max(1e-4, dsin(halfPhi));
  const distM = 2 * spec.radiusM * sinHalf;
  return {
    distanceM: distM,
    elevationDeg: halfPhi * RAD_TO_DEG,
    widthDeg: (spec.widthM / distM) * RAD_TO_DEG,
  };
}

/** Samples one full local day [0, 1) using real `@arcward/light` `lightAtInto`. */
export function sampleEclipseTimeline(
  spec: RingSpec,
  steps = 96,
): readonly EclipseTimelinePoint[] {
  const count = Math.max(8, Math.floor(steps));
  const out: EclipseTimelinePoint[] = [];
  const sample = createLightSample();
  const absS = 0;

  for (let i = 0; i < count; i++) {
    const fraction = i / count;
    const t = timeForDayFraction(spec, absS, fraction);
    lightAtInto(spec, absS, 0, t, sample);
    const sz = sample.sunDirLocal[2];
    const horiz = dsqrt(
      sample.sunDirLocal[0] * sample.sunDirLocal[0] + sample.sunDirLocal[1] * sample.sunDirLocal[1],
    );
    const elevDeg = datan2(sz, horiz) * RAD_TO_DEG;
    out.push({
      fraction,
      sunVisible: sample.sunVisible,
      skyLight: sample.skyLight,
      sunElevationDeg: elevDeg,
      inEclipseOrNight: sample.sunVisible < 0.5,
    });
  }
  return out;
}

/** Builds a safe Arcward deep link with Eclipse Watch, Arch Lens, and Photo Mode enabled. */
export function buildExplorerDeepLink(
  origin: string,
  ringName: string,
  presetId: string,
  dayFraction: number,
): string {
  const safeOrigin = /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, '') : 'https://arcward.app';
  const safeRing = encodeURIComponent(ringName.trim() || 'amber-hollow');
  const safeClass = encodeURIComponent(presetId.trim() || 'small');
  const clampedFrac = Math.max(0, Math.min(0.999, Number.isFinite(dayFraction) ? dayFraction : 0.4));
  const fText = clampedFrac.toFixed(3);
  return `${safeOrigin}/r/${safeRing}?class=${safeClass}&t=${fText}&look=0,40&flags=eclipse-watch,arch-lens,photo-mode`;
}

/** Formats duration in seconds into readable s / min / h / days. */
export function formatPeriod(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  if (seconds < 120) return `${seconds.toFixed(1)} s`;
  if (seconds < 7200) return `${(seconds / 60).toFixed(1)} min`;
  if (seconds < 172_800) return `${(seconds / 3600).toFixed(2)} h`;
  return `${(seconds / 86_400).toFixed(2)} days`;
}

export function getSampleAtFraction(
  spec: RingSpec,
  fraction: number,
): {
  readonly timeS: number;
  readonly dayLengthS: number;
  readonly sunVisible: number;
  readonly skyLight: number;
  readonly starX: number;
  readonly starY: number;
  readonly starZ: number;
  readonly ringSpinAngleRad: number;
} {
  const f = Math.max(0, Math.min(0.9999, Number.isFinite(fraction) ? fraction : 0));
  const len = dayLengthS(spec);
  const t = timeForDayFraction(spec, 0, f);
  const sample = createLightSample();
  lightAtInto(spec, 0, 0, t, sample);
  const phaseRad = f * TWO_PI;
  return {
    timeS: t,
    dayLengthS: len,
    sunVisible: sample.sunVisible,
    skyLight: sample.skyLight,
    starX: sample.sunDirLocal[0],
    starY: sample.sunDirLocal[1],
    starZ: sample.sunDirLocal[2],
    ringSpinAngleRad: dcos(phaseRad) * 0 + phaseRad,
  };
}
