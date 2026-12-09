// Pure O'Neill cylinder HUD v2 telemetry, Option B strip normalization, safe cylinder ceiling
// warp poses, and shareable preset link helpers (`?flags=oneill-cylinder`, Refs #2219).
import { absS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { OneillCylinderPresetId } from '@arcward/render';

export type OneillStripKind = 'land' | 'window' | 'continuous' | 'open';

/** Safe cylinder flight ceiling fraction (`<= 0.85 * R`, matching `@arcward/sim` & autopilot). */
export const ONEILL_SAFE_CEILING_FRAC = 0.85;
/** Scenic zero-G axial vista altitude fraction (`0.72 * R`, strictly below `0.85 * R`). */
export const ONEILL_AXIS_VISTA_FRAC = 0.72;

export interface OneillHudReadout {
  readonly isCylinder: boolean;
  readonly habitatClass:
    | 'Open Ring'
    | 'Island Three · 3+3 Banded'
    | 'Island Three · Option A'
    | 'Rama · 49 km';
  readonly bandPairs: number;
  readonly stripKind: OneillStripKind;
  readonly stripNumber: number | null;
  readonly stripLabel: string;
  readonly radiusM: number;
  readonly radiusLabel: string;
  readonly lengthM: number;
  readonly lengthLabel: string;
  readonly circumferenceM: number;
  readonly circumferenceLabel: string;
  readonly altitudeM: number;
  readonly altitudeLabel: string;
  readonly gravityG: number | null;
  readonly gravityLabel: string;
  readonly ceilingM: number;
  readonly axisVistaM: number;
}

export interface OneillWarpPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly label: string;
}

export interface OneillPresetLinkDescriptor {
  readonly id: OneillCylinderPresetId;
  readonly label: string;
  readonly summary: string;
}

export const ONEILL_HUD_PRESET_LINKS: readonly OneillPresetLinkDescriptor[] = [
  {
    id: 'island-three-banded',
    label: 'Island Three 3+3 Banded',
    summary: '3.2 km radius · 32 km long · 3 land + 3 glass window strips',
  },
  {
    id: 'island-three',
    label: 'Island Three Option A',
    summary: '3.2 km radius · 32 km long · continuous 360° terrain barrel',
  },
  {
    id: 'rama',
    label: 'Rama 49 km',
    summary: '8.0 km radius · 50 km long · Cylindrical Sea megastructure',
  },
];

/**
 * Resolves O'Neill Option B band-pair count, normalizing both even (`bands: 6`) and odd (`bands: 3`)
 * specs to `3` pairs (`6` alternating `3L+3W` strips); returns `0` on Open Rings & Option A.
 */
export function resolveOneillHudBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 2) {
    const rounded = Math.round(raw);
    return Math.min(12, rounded % 2 === 0 ? rounded / 2 : rounded);
  }
  if (spec.generator === 'oneill-banded-v1') return 3;
  return 0;
}

/** Clamps cylinder altitude strictly to `[minM, floor(R * 0.85)]` so warps never exceed the spin axis. */
export function clampOneillCylinderAltitudeM(
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
  altitudeM: number,
  minM = 60,
): number {
  const safeAlt = Number.isFinite(altitudeM) ? altitudeM : minM;
  const radiusM = spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 3_200;
  const ceilingM = Math.max(minM, Math.floor(radiusM * ONEILL_SAFE_CEILING_FRAC));
  return Math.max(minM, Math.min(ceilingM, Math.round(safeAlt)));
}

/** Computes effective spin gravity `g(h) = g_surface * max(0, 1 - max(0, h) / R)` on closed cylinders. */
export function computeOneillEffectiveGravityG(
  spec: Pick<RingSpec, 'ends' | 'radiusM' | 'gravityG'> | null | undefined,
  altitudeM: number,
): number | null {
  if (spec?.ends !== 'caps') return null;
  const radiusM = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 0;
  if (radiusM <= 0) return null;
  const gSurface = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
  const clampedH = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  return gSurface * Math.max(0, 1 - clampedH / radiusM);
}

export function formatDistanceKmOrM(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 10_000) return `${(meters / 1_000).toFixed(1)} km`;
  if (meters >= 1_000) return `${(meters / 1_000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

/** Computes live O'Neill Cylinder HUD telemetry, Option B strip classification, and effective `g(h)`. */
export function buildOneillHudReadout(
  spec:
    | Pick<
        RingSpec,
        'ends' | 'bands' | 'generator' | 'radiusM' | 'widthM' | 'circumferenceM' | 'gravityG'
      >
    | null
    | undefined,
  pos: RingPos | null | undefined,
): OneillHudReadout {
  const isCylinder = spec?.ends === 'caps';
  const bandPairs = resolveOneillHudBandPairs(spec);
  const radiusM = spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 0;
  const lengthM = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 0;
  const circumferenceM =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const altitudeM = pos && Number.isFinite(pos.h) ? Math.max(0, pos.h) : 0;

  let habitatClass: OneillHudReadout['habitatClass'] = 'Open Ring';
  if (isCylinder) {
    if (bandPairs > 0) {
      habitatClass = 'Island Three · 3+3 Banded';
    } else if (
      (spec?.generator ?? '').trim().toLowerCase() === 'rama-sea-v1' ||
      radiusM >= 6_000 ||
      circumferenceM >= 38_000
    ) {
      habitatClass = 'Rama · 49 km';
    } else {
      habitatClass = 'Island Three · Option A';
    }
  }

  let stripKind: OneillStripKind = 'open';
  let stripNumber: number | null = null;
  let stripLabel = 'Open Ring';

  if (isCylinder) {
    if (bandPairs === 0) {
      stripKind = 'continuous';
      stripLabel = 'Continuous Land';
    } else {
      const totalBands = bandPairs * 2;
      const circ = circumferenceM > 0 ? circumferenceM : 1;
      const safePos: RingPos = {
        ts0: Number.isFinite(pos?.ts0) ? (pos?.ts0 ?? 0) : 0,
        s: Number.isFinite(pos?.s) ? (pos?.s ?? 0) : 0,
        u: Number.isFinite(pos?.u) ? (pos?.u ?? 0) : 0,
        h: altitudeM,
      };
      const rawS = absS(safePos);
      const sAbs = Number.isFinite(rawS) ? rawS : 0;
      const rawMod = floorMod(sAbs, circ);
      const frac = Number.isFinite(rawMod) && rawMod >= 0 && rawMod < circ ? rawMod / circ : 0;
      const idx = Math.floor(frac * totalBands) % totalBands;
      const num = Math.floor(idx / 2) + 1;
      stripNumber = num;
      if (idx % 2 === 0) {
        stripKind = 'land';
        stripLabel = `Land Strip ${num}/${bandPairs}`;
      } else {
        stripKind = 'window';
        stripLabel = `Window Strip ${num}/${bandPairs}`;
      }
    }
  }

  const gravityG = computeOneillEffectiveGravityG(spec, altitudeM);
  const ceilingM = radiusM > 0 ? Math.floor(radiusM * ONEILL_SAFE_CEILING_FRAC) : 0;
  const axisVistaM =
    radiusM > 0 ? Math.min(ceilingM, Math.round(radiusM * ONEILL_AXIS_VISTA_FRAC)) : 0;

  return {
    isCylinder,
    habitatClass,
    bandPairs,
    stripKind,
    stripNumber,
    stripLabel,
    radiusM,
    radiusLabel: formatDistanceKmOrM(radiusM),
    lengthM,
    lengthLabel: formatDistanceKmOrM(lengthM),
    circumferenceM,
    circumferenceLabel: formatDistanceKmOrM(circumferenceM),
    altitudeM,
    altitudeLabel: formatDistanceKmOrM(altitudeM),
    gravityG,
    gravityLabel: gravityG !== null ? `${gravityG.toFixed(2)} g` : '—',
    ceilingM,
    axisVistaM,
  };
}

/** Builds a safe wrap-normalized `RingPos` from absolute spinward distance `sAbs`, `u`, and `h`. */
function makeRingPos(sAbs: number, circM: number, u: number, h: number): RingPos {
  const safeCirc = Number.isFinite(circM) && circM > 0 ? circM : 20_480;
  const wrappedS = floorMod(Number.isFinite(sAbs) ? sAbs : 0, safeCirc);
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const s = wrappedS - ts0 * TILE_BASE_M;
  return { ts0, s, u, h };
}

/**
 * Computes a safe fly-mode warp pose centered inside Land Strip `1`, `2`, or `3`
 * (`sFrac = 1/12, 5/12, 9/12` on `3+3` cylinders), clamped cleanly within cylinder bounds.
 */
export function buildLandStripWarpPose(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'radiusM' | 'widthM' | 'circumferenceM'>,
  stripNumber: 1 | 2 | 3,
  currentPos?: RingPos | null,
): OneillWarpPose | null {
  if (spec.ends !== 'caps') return null;
  const pairs = resolveOneillHudBandPairs(spec) || 3;
  const clampedNum = Math.max(1, Math.min(pairs, Math.round(stripNumber)));
  const totalBands = pairs * 2;
  const bandIdx = (clampedNum - 1) * 2;
  const sFrac = (bandIdx + 0.5) / totalBands;
  const sAbs = spec.circumferenceM * sFrac;

  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.35 : 8_000;
  const rawU = currentPos && Number.isFinite(currentPos.u) ? currentPos.u : -2_000;
  const safeU = Math.max(-halfW, Math.min(halfW, Math.round(rawU)));
  const preferredH = Math.min(900, Math.round(spec.radiusM * 0.28));
  const safeH = clampOneillCylinderAltitudeM(spec, preferredH, 120);

  return {
    pos: makeRingPos(sAbs, spec.circumferenceM, safeU, safeH),
    look: [Math.PI / 2, 0.12],
    label: `Land Strip ${clampedNum}/${pairs}`,
  };
}

/**
 * Computes a safe Zero-G Axis Vista warp pose at `0.72 R` (strictly clamped `<= 0.85 R`),
 * centered longitudinally (`u = 0`) and snapped off Option B glass window strips onto safe land.
 */
export function buildAxisVistaWarpPose(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'radiusM' | 'widthM' | 'circumferenceM'>,
  currentPos?: RingPos | null,
): OneillWarpPose | null {
  if (spec.ends !== 'caps') return null;
  const pairs = resolveOneillHudBandPairs(spec);
  let sAbs = 0;
  if (currentPos) {
    const raw = absS({
      ts0: Number.isFinite(currentPos.ts0) ? currentPos.ts0 : 0,
      s: Number.isFinite(currentPos.s) ? currentPos.s : 0,
      u: 0,
      h: 0,
    });
    sAbs = Number.isFinite(raw) ? floorMod(raw, spec.circumferenceM) : 0;
  }
  // If standing over an Option B window strip, center over Land Strip 1 so descending is over solid ground.
  if (pairs > 0) {
    const totalBands = pairs * 2;
    const idx = Math.floor((sAbs / Math.max(1, spec.circumferenceM)) * totalBands) % totalBands;
    if (idx % 2 !== 0 || !currentPos) {
      sAbs = spec.circumferenceM * (0.5 / totalBands);
    }
  }
  const vistaH = clampOneillCylinderAltitudeM(
    spec,
    Math.round(spec.radiusM * ONEILL_AXIS_VISTA_FRAC),
    200,
  );
  return {
    pos: makeRingPos(sAbs, spec.circumferenceM, 0, vistaH),
    look: [Math.PI / 2, 0.04],
    label: `Zero-G Axis Vista (${formatDistanceKmOrM(vistaH)})`,
  };
}

/** Builds a clean shareable deep link URL for an O'Neill habitat preset while preserving existing flags. */
export function buildOneillPresetUrl(
  presetId: OneillCylinderPresetId,
  currentSearch = '',
  currentPathname = '/',
): string {
  const safePath =
    typeof currentPathname === 'string' && currentPathname.startsWith('/') ? currentPathname : '/';
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(currentSearch);
  } catch {
    params = new URLSearchParams();
  }
  const rawFlags = (params.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (!rawFlags.includes('oneill-cylinder')) {
    rawFlags.push('oneill-cylinder');
  }
  params.set('flags', rawFlags.join(','));
  params.set('cylinder', presetId);
  params.delete('preset');
  if (presetId === 'island-three-banded') {
    params.set('bands', '6');
  } else {
    params.delete('bands');
  }
  return `${safePath}?${params.toString()}`;
}
