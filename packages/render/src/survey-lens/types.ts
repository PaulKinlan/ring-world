// Types, mode profiles, and zero-allocation GPU uniform packing for M5-C
// screen-space Survey Lens visor pass (`?flags=gear`, #1616).

import {
  absS,
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';

/** Feature flag gating the Survey Lens screen-space pass (`?flags=gear`). */
export const SURVEY_LENS_FLAG = 'gear' as const;

/**
 * Runs inside `[PASS_ORDER.water, PASS_ORDER.resolve)` cleanly before `debug-grid` (790)
 * and `resolve` (800) so geological contours and ruin highlights participate in TAA & tone map.
 */
export const SURVEY_LENS_PASS_ORDER = PASS_ORDER.resolve - 15; // 785

/** Supported visor modes matching M5-C survey lens progression. */
export const SURVEY_LENS_MODES = [
  'standard',
  'long-range',
  'script-decoder',
  'thermal-scanner',
] as const;
export type SurveyLensMode = (typeof SURVEY_LENS_MODES)[number];

/** Maximum world/camera-relative ruin resonance markers passed into `lens.wgsl`. */
export const MAX_SURVEY_RUIN_MARKERS = 4;

/** `8 x vec4<f32>` = `32` floats = `128` bytes per-frame uniform buffer. */
export const SURVEY_LENS_UNIFORM_FLOATS = 32;
export const SURVEY_LENS_UNIFORM_BYTES = SURVEY_LENS_UNIFORM_FLOATS * 4;

/** Real Apple Metal 3 GPU budget target in milliseconds for `SurveyLensPass`. */
export const BUDGET_SURVEY_LENS_GPU_MS = 0.35;

export interface SurveyRuinMarker {
  /** Ring-space marker coordinate converted in Float64 relative to active camera. */
  readonly ringPos?: RingPos;
  /** Direct camera-relative position in metres `(x=+s, y=+u, z=+h)` when `ringPos` is omitted. */
  readonly camRelPosM?: readonly [number, number, number];
  /** Resonance pulse radius in metres (clamped `[4, 2500]`). */
  readonly radiusM: number;
  /** Optional relative signature weight `[0, 1]` (default `1`). */
  readonly strength?: number;
}

export interface SurveyLensState {
  readonly active: boolean;
  readonly mode?: SurveyLensMode;
  /** Overall overlay alpha/strength `[0, 1]` (default `1`). */
  readonly intensity?: number;
  /** Effective scan reach in metres (overrides mode default if finite positive). */
  readonly rangeM?: number;
  /** Elevation contour spacing in metres (default `12`, clamped `[2, 200]`). */
  readonly contourStepM?: number;
  /** Weight override `[0, 2]` for geological elevation contours. */
  readonly contourWeight?: number;
  /** Weight override `[0, 2]` for hydrological channel/basin veins. */
  readonly hydroWeight?: number;
  /** Weight override `[0, 2]` for ruin & structural resonance highlights. */
  readonly ruinWeight?: number;
  /** Subtle visor edge vignette strength `[0, 1]`. */
  readonly vignetteWeight?: number;
  /** Active ruin/script markers highlighted by resonance rings (up to 4). */
  readonly ruinMarkers?: readonly SurveyRuinMarker[];
}

export interface SurveyLensProfile {
  readonly modeCode: 0 | 1 | 2 | 3;
  readonly defaultRangeM: number;
  readonly contourWeight: number;
  readonly hydroWeight: number;
  readonly ruinWeight: number;
  readonly edgeWeight: number;
  readonly accentRgb: readonly [number, number, number];
}

export interface SurveyLensPassStats {
  lastDrawn: boolean;
  lastCoalesced: boolean;
  lastMode: SurveyLensMode;
  lastRangeM: number;
  lastMarkerCount: number;
  lastUploadedBytes?: number;
}

const MODE_PROFILES: Record<SurveyLensMode, SurveyLensProfile> = {
  standard: {
    modeCode: 0,
    defaultRangeM: 450,
    contourWeight: 0.72,
    hydroWeight: 0.55,
    ruinWeight: 0.45,
    edgeWeight: 0.35,
    accentRgb: [0.32, 0.88, 0.78],
  },
  'long-range': {
    modeCode: 1,
    defaultRangeM: 1_800,
    contourWeight: 0.9,
    hydroWeight: 0.78,
    ruinWeight: 0.62,
    edgeWeight: 0.48,
    accentRgb: [0.24, 0.82, 0.98],
  },
  'script-decoder': {
    modeCode: 2,
    defaultRangeM: 720,
    contourWeight: 0.45,
    hydroWeight: 0.35,
    ruinWeight: 1.0,
    edgeWeight: 0.78,
    accentRgb: [0.98, 0.78, 0.3],
  },
  'thermal-scanner': {
    modeCode: 3,
    defaultRangeM: 1_100,
    contourWeight: 0.65,
    hydroWeight: 0.95,
    ruinWeight: 0.88,
    edgeWeight: 0.68,
    accentRgb: [1.0, 0.46, 0.24],
  },
};

/**
 * Overflow-safe wrapped along-ring arc coordinate `s in [0, circ)` for extreme `ts0`.
 */
export function wrapSurveyLensAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
}

/**
 * Overflow-safe shortest signed along-ring delta `to - from` in `[-circ / 2, circ / 2]`.
 */
export function safeSurveyLensDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from as RingPos, to as RingPos, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapSurveyLensAbsS(from, circ);
  const b = wrapSurveyLensAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d === 0 ? 0 : d;
}

function clampFinite(v: number | undefined, fallback: number, lo: number, hi: number): number {
  if (v === undefined || !Number.isFinite(v)) return fallback;
  const c = Math.max(lo, Math.min(hi, v));
  return c === 0 ? 0 : c;
}

/** Returns immutable default optical profile for a given `SurveyLensMode`. */
export function getSurveyLensProfile(mode: SurveyLensMode): SurveyLensProfile {
  return MODE_PROFILES[mode];
}

/**
 * Packs screen-space survey lens uniforms directly into caller-owned `out32` (`Float32Array(32)`).
 * Returns `false` when the visor is inactive or zero-intensity so `SurveyLensPass` performs zero GPU work.
 */
export function packSurveyLensUniformsInto(
  state: SurveyLensState | null,
  ring: RingSpec,
  view: Readonly<ViewState>,
  reducedMotion: boolean,
  out32: Float32Array,
): { active: boolean; mode: SurveyLensMode; rangeM: number; markerCount: number } {
  const mode: SurveyLensMode =
    state?.mode && Object.hasOwn(MODE_PROFILES, state.mode) ? state.mode : 'standard';
  const profile = MODE_PROFILES[mode];
  const intensity = state?.active ? clampFinite(state.intensity, 1, 0, 1) : 0;

  if (intensity <= 1e-4) {
    return { active: false, mode, rangeM: 0, markerCount: 0 };
  }

  const rangeM = clampFinite(state?.rangeM, profile.defaultRangeM, 10, 50_000);
  const contourStepM = clampFinite(state?.contourStepM, 12, 2, 200);
  const contourWeight = clampFinite(state?.contourWeight, profile.contourWeight, 0, 2);
  const hydroWeight = clampFinite(state?.hydroWeight, profile.hydroWeight, 0, 2);
  const ruinWeight = clampFinite(state?.ruinWeight, profile.ruinWeight, 0, 2);
  const vignetteWeight = clampFinite(state?.vignetteWeight, 0.35, 0, 1);
  const camHeightM = Number.isFinite(view.h) ? view.h : 0;

  const rawTimeS = Number.isFinite(view.timeS) ? view.timeS : 0;
  // Gentle 0.25 Hz scan sweep period; frozen strictly at 0 under prefers-reduced-motion.
  const wrappedPhase = floorMod(rawTimeS * 0.25, 1);
  const scanPhase = reducedMotion ? 0 : wrappedPhase === 0 ? 0 : wrappedPhase;
  const pulseAmp = reducedMotion ? 0 : 1;

  out32.fill(0, 0, SURVEY_LENS_UNIFORM_FLOATS);
  // 0: config
  out32[0] = intensity;
  out32[1] = rangeM;
  out32[2] = contourStepM;
  out32[3] = scanPhase;

  // 1: weights & world elevation origin
  out32[4] = contourWeight;
  out32[5] = hydroWeight;
  out32[6] = ruinWeight;
  out32[7] = camHeightM;

  // 2: motion & mode metadata
  out32[8] = pulseAmp;
  out32[9] = profile.modeCode;
  out32[11] = vignetteWeight;

  // 3: accent RGB + structural edge highlight weight
  out32[12] = profile.accentRgb[0];
  out32[13] = profile.accentRgb[1];
  out32[14] = profile.accentRgb[2];
  out32[15] = profile.edgeWeight;

  // 4..7: Up to 4 camera-relative ruin/script resonance markers converted in Float64.
  const markers = state?.ruinMarkers;
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  let markerCount = 0;
  if (Array.isArray(markers) && markers.length > 0) {
    const viewU = Number.isFinite(view.u) ? view.u : 0;
    const viewH = camHeightM;
    for (let i = 0; i < markers.length && markerCount < MAX_SURVEY_RUIN_MARKERS; i++) {
      const m = markers[i];
      if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      if (m.ringPos && circM > 0) {
        if (
          !Number.isFinite(m.ringPos.ts0) ||
          !Number.isFinite(m.ringPos.s) ||
          !Number.isFinite(m.ringPos.u) ||
          !Number.isFinite(m.ringPos.h)
        ) {
          continue;
        }
        cx = safeSurveyLensDeltaS(view, m.ringPos, circM);
        cy = m.ringPos.u - viewU;
        cz = m.ringPos.h - viewH;
        if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) continue;
      } else if (Array.isArray(m.camRelPosM)) {
        const [rx, ry, rz] = m.camRelPosM;
        if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) continue;
        cx = rx;
        cy = ry;
        cz = rz;
      } else {
        continue;
      }
      const radiusM = clampFinite(m.radiusM, 0, 4, 2_500);
      const strength = clampFinite(m.strength, 1, 0, 1);
      if (radiusM <= 0 || strength <= 0) continue;
      const base = 16 + markerCount * 4;
      out32[base] = cx;
      out32[base + 1] = cy;
      out32[base + 2] = cz;
      out32[base + 3] = radiusM * (0.5 + 0.5 * strength);
      markerCount++;
    }
  }
  out32[10] = markerCount;

  return { active: true, mode, rangeM, markerCount };
}
