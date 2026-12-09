// Waterfall, rapids, and rim-cascade feature model, synthetic presets, worldgen adapter,
// and documented rapids-tuning contract with `@arcward/render`'s water pass (#325 / #323).
//
// `@arcward/render` may not import `@arcward/worldgen` (layer 6 rule), so constants and
// `NetworkFeatureInput` mirror `packages/worldgen/src/water/network/features.ts` locally.

import type { RingSpec } from '@arcward/core';
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { DEFAULT_RAPIDS_TUNING, type RapidsTuning } from '../water/pass.ts';

/** Mirrors `FEATURE_KIND` in `packages/worldgen/src/water/network/features.ts`. */
export const WATERFALL_FEATURE_KIND = {
  waterfall: 1,
  rapids: 2,
  rimCascade: 3,
  dryCascade: 4,
} as const;

export type WaterfallFeatureKindId =
  (typeof WATERFALL_FEATURE_KIND)[keyof typeof WATERFALL_FEATURE_KIND];

export type WaterfallKind = 'waterfall' | 'rapids' | 'rimCascade' | 'dryCascade';

export const WATERFALL_DROP_THRESHOLD_M = 20;
export const WATERFALL_SLOPE_THRESHOLD = 0.03;
export const RAPIDS_SLOPE_THRESHOLD = 0.006;

/** Exact mirror of `Feature` from `worldgen-water-network`. */
export interface NetworkFeatureInput {
  readonly kind: number;
  readonly cell: number;
  readonly sRelM: number;
  readonly uRelM: number;
  readonly dropM: number;
  readonly dischargeM3s: number;
}

export interface NetworkFeatureConvertOptions {
  readonly provinceId: number;
  readonly originS: number;
  readonly originU: number;
  readonly ringCircumferenceM: number;
  readonly halfWidthM: number;
  readonly cellM?: number;
  readonly features: readonly NetworkFeatureInput[];
  /** Optional lip height lookup in ring `(ts0, s, u)` coordinates. */
  readonly resolveLipH?: (ts0: number, s: number, u: number, feat: NetworkFeatureInput) => number;
  /** Optional horizontal flow direction resolver returning unit `[dirS, dirU]`. */
  readonly resolveFlowDir?: (
    ts0: number,
    s: number,
    u: number,
    feat: NetworkFeatureInput,
  ) => readonly [number, number];
}

export interface WaterfallFeature {
  readonly id: string;
  readonly kind: WaterfallKind;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly lipH: number;
  readonly dropM: number;
  readonly dischargeM3s: number;
  readonly widthM: number;
  readonly chuteRunM: number;
  readonly flowDirS: number;
  readonly flowDirU: number;
  readonly rapidsRadiusM: number;
}

/**
 * Rapids tuning parameters shared directly with `WaterPass` (`packages/render/src/water/pass.ts`, #323).
 */
export { DEFAULT_RAPIDS_TUNING, type RapidsTuning };

export const WATERFALL_RAPIDS_TUNING: Readonly<RapidsTuning> = {
  slopeThreshold: 0.018,
  speedThresholdMs: 0.95,
  foamGain: 1.45,
  foamBrightness: 1.32,
};

export interface WaterPassRapidsTarget {
  setRapidsTuning?(tuning: Partial<RapidsTuning>): void;
}

export type WaterfallPresetId = 'cascade-10m' | 'cataract-300m' | 'rim-cascade-5km';

export interface WaterfallPresetMeta {
  readonly id: WaterfallPresetId;
  readonly label: string;
  readonly dropM: number;
  readonly dischargeM3s: number;
  readonly description: string;
}

export const WATERFALL_PRESET_METAS: readonly WaterfallPresetMeta[] = [
  {
    id: 'cascade-10m',
    label: '10 m Forest Cascade',
    dropM: 10,
    dischargeM3s: 24,
    description: '10 m steep shelf waterfall feeding a foaming rapids reach and plunge apron.',
  },
  {
    id: 'cataract-300m',
    label: '300 m Canyon Cataract',
    dropM: 300,
    dischargeM3s: 260,
    description: '300 m multi-chute cliff drop with roaring plunge-pool mist and rapids tail.',
  },
  {
    id: 'rim-cascade-5km',
    label: '5 km Rim Cascade',
    dropM: 5000,
    dischargeM3s: 360,
    description:
      "Builders' return-works plume pouring 5 km off the rim wall, turning into sunlit mist.",
  },
];

export function waterfallKindFromId(kindId: number): WaterfallKind {
  if (kindId === WATERFALL_FEATURE_KIND.rapids) return 'rapids';
  if (kindId === WATERFALL_FEATURE_KIND.rimCascade) return 'rimCascade';
  if (kindId === WATERFALL_FEATURE_KIND.dryCascade) return 'dryCascade';
  return 'waterfall';
}

/**
 * Computes waterfall crest width (m) monotonically from discharge (m^3/s), matching
 * `worldgen`'s `channelShape(q)` (`4 * q^0.5`) scaling for rivers and widening cleanly for rim cascades.
 */
export function waterfallWidthM(dischargeM3s: number, kind: WaterfallKind): number {
  if (kind === 'dryCascade') return 26;
  const safeQ = Number.isFinite(dischargeM3s) ? dischargeM3s : 0;
  const q = Math.max(0.25, safeQ);
  if (kind === 'rimCascade') {
    return Math.min(180, Math.max(24, 14 + 4.4 * Math.sqrt(q)));
  }
  return Math.min(160, Math.max(3.2, 4 * Math.sqrt(q)));
}

/**
 * Computes horizontal chute/overhang projection (m) from crest lip to plunge impact.
 * Tall free-falls arc gently out from cliffs; rim cascades widen into kilometres-tall wall chutes.
 */
export function waterfallChuteRunM(
  dropM: number,
  dischargeM3s: number,
  kind: WaterfallKind,
): number {
  const d = Math.max(1, Number.isFinite(dropM) ? dropM : 0);
  const q = Math.max(0, Number.isFinite(dischargeM3s) ? dischargeM3s : 0);
  if (kind === 'rimCascade' || kind === 'dryCascade') {
    return Math.max(45, Math.min(d * 0.22, 95 + d * 0.055));
  }
  if (kind === 'rapids') {
    return Math.max(30, d / RAPIDS_SLOPE_THRESHOLD);
  }
  const ballistic = 3.2 + 0.45 * d ** 0.72 + 0.38 * Math.sqrt(q);
  return Math.max(3.5, Math.min(d * 1.45, ballistic));
}

/** Normalises ring coordinates `absS` in `[0, circumferenceM)` into `{ ts0, s, u }`. */
export function wrapFeaturePosition(
  absS: number,
  u: number,
  circumferenceM: number,
): { ts0: number; s: number; u: number } {
  const safeU = Number.isFinite(u) ? u : 0;
  if (!Number.isFinite(absS) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return { ts0: 0, s: 0, u: safeU };
  }
  const wrapped = floorMod(absS, circumferenceM);
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const s = wrapped - ts0 * TILE_BASE_M;
  return { ts0, s, u: safeU };
}

/** Normalises a 2D horizontal vector `(ds, du)`, defaulting to `(+1, 0)` when near zero or non-finite. */
export function normaliseFlowDir(ds: number, du: number): readonly [number, number] {
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return [1, 0];
  const len = Math.hypot(ds, du);
  if (len < 1e-6) return [1, 0];
  return [ds / len, du / len];
}

/**
 * Converts a province's unpacked `worldgen` features into `WaterfallFeature` inputs for `WaterfallsPass`.
 * Filters out dry inland features (keeping flowing falls, rapids, flowing rim cascades, and dry chutes).
 */
export function networkFeaturesToWaterfalls(
  opts: NetworkFeatureConvertOptions,
): WaterfallFeature[] {
  const out: WaterfallFeature[] = [];
  if (
    !opts ||
    typeof opts !== 'object' ||
    !Array.isArray(opts.features) ||
    !Number.isFinite(opts.ringCircumferenceM) ||
    !(opts.ringCircumferenceM > 0) ||
    !Number.isFinite(opts.originS) ||
    !Number.isFinite(opts.originU) ||
    !Number.isFinite(opts.halfWidthM)
  ) {
    return out;
  }
  const halfW = Math.max(1, opts.halfWidthM);
  for (let i = 0; i < opts.features.length; i++) {
    const f = opts.features[i];
    if (!f || typeof f !== 'object') continue;
    const kind = waterfallKindFromId(f.kind);
    const dischargeM3s = Number.isFinite(f.dischargeM3s) ? f.dischargeM3s : 0;
    const dropM = Number.isFinite(f.dropM) ? f.dropM : 0;
    if (!Number.isFinite(f.sRelM) || !Number.isFinite(f.uRelM)) continue;
    if (kind !== 'dryCascade' && dischargeM3s <= 0) continue;
    const absS = opts.originS + f.sRelM;
    const uRaw = opts.originU + f.uRelM;
    const u = Math.max(-halfW, Math.min(halfW, uRaw));
    const wrapped = wrapFeaturePosition(absS, u, opts.ringCircumferenceM);

    let flowDirS = 0;
    let flowDirU = 0;
    if (kind === 'rimCascade' || kind === 'dryCascade') {
      flowDirU = u >= 0 ? -1 : 1;
    } else if (opts.resolveFlowDir) {
      const [ds, du] = opts.resolveFlowDir(wrapped.ts0, wrapped.s, wrapped.u, f);
      [flowDirS, flowDirU] = normaliseFlowDir(ds, du);
    } else {
      // Deterministic gentle inward bias when network vector isn't supplied.
      const signU = u === 0 ? 1 : -Math.sign(u);
      [flowDirS, flowDirU] = normaliseFlowDir(0.85, signU * 0.52);
    }

    const safeDropM = Math.max(1, dropM);
    const defaultLipH =
      kind === 'rimCascade' || kind === 'dryCascade'
        ? 2600 + safeDropM
        : Math.max(safeDropM + 2, safeDropM * 1.1);
    const resolvedLipH = opts.resolveLipH
      ? opts.resolveLipH(wrapped.ts0, wrapped.s, wrapped.u, f)
      : defaultLipH;
    const lipH = Number.isFinite(resolvedLipH) ? resolvedLipH : defaultLipH;

    const widthM = waterfallWidthM(dischargeM3s, kind);
    const chuteRunM = waterfallChuteRunM(safeDropM, dischargeM3s, kind);
    const rapidsRadiusM =
      kind === 'rapids' ? Math.max(40, widthM * 2.2) : Math.max(8, widthM * 1.6);

    out.push({
      id: `p${opts.provinceId}:${kind}:${f.cell}:${i}`,
      kind,
      ts0: wrapped.ts0,
      s: wrapped.s,
      u: wrapped.u,
      lipH,
      dropM: safeDropM,
      dischargeM3s: Math.max(0, dischargeM3s),
      widthM,
      chuteRunM,
      flowDirS,
      flowDirU,
      rapidsRadiusM,
    });
  }
  return out;
}

/** Signed shortest distance along a ring perimeter between two scalar s coordinates (m). */
function wrappedDeltaS(a: number, b: number, circumferenceM: number): number {
  let d = (a - b) % circumferenceM;
  if (d > circumferenceM * 0.5) d -= circumferenceM;
  else if (d <= -circumferenceM * 0.5) d += circumferenceM;
  return d;
}

/**
 * Builds a spatial boost callback `(s, u) -> [0, 1]` matching `WaterPass`'s optional
 * `rapidsBoostAt` tile-packing hook (#323 `#748`). Boosts both steep `rapids` reaches and
 * turbulent plunge pools at the foot of waterfalls.
 */
export function createRapidsBoostAt(
  features: readonly WaterfallFeature[],
  circumferenceM: number,
): (s: number, u: number) => number {
  if (!Array.isArray(features) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return () => 0;
  }
  interface RapidsZone {
    readonly footS: number;
    readonly footU: number;
    readonly dirS: number;
    readonly dirU: number;
    readonly radiusM: number;
    readonly reachLengthM: number;
    readonly weight: number;
  }
  const zones: RapidsZone[] = [];
  for (const f of features) {
    if (
      !f ||
      typeof f !== 'object' ||
      f.kind === 'dryCascade' ||
      !Number.isFinite(f.dischargeM3s) ||
      !(f.dischargeM3s > 0) ||
      !Number.isFinite(f.ts0) ||
      !Number.isFinite(f.s) ||
      !Number.isFinite(f.u) ||
      !Number.isFinite(f.chuteRunM) ||
      !Number.isFinite(f.flowDirS) ||
      !Number.isFinite(f.flowDirU) ||
      !Number.isFinite(f.rapidsRadiusM) ||
      !Number.isFinite(f.widthM)
    ) {
      continue;
    }
    const lipAbsS = f.ts0 * TILE_BASE_M + f.s;
    const isRapids = f.kind === 'rapids';
    // Rapids stretch downstream from `(lipAbsS, u)` across `chuteRunM`; waterfalls churn at the plunge foot.
    const footS = isRapids
      ? floorMod(lipAbsS, circumferenceM)
      : floorMod(lipAbsS + f.flowDirS * f.chuteRunM, circumferenceM);
    const footU = isRapids ? f.u : f.u + f.flowDirU * f.chuteRunM;
    zones.push({
      footS,
      footU,
      dirS: f.flowDirS,
      dirU: f.flowDirU,
      radiusM: Math.max(8, f.rapidsRadiusM),
      reachLengthM: isRapids ? Math.max(60, f.chuteRunM) : Math.max(12, f.widthM * 1.4),
      weight: isRapids ? 1.0 : 0.85,
    });
  }
  if (zones.length === 0) return () => 0;

  return (s: number, u: number): number => {
    if (!Number.isFinite(s) || !Number.isFinite(u)) return 0;
    const sw = floorMod(s, circumferenceM);
    let best = 0;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i] as RapidsZone;
      const ds = wrappedDeltaS(sw, z.footS, circumferenceM);
      const du = u - z.footU;
      // Capsule distance along downstream rapids vector.
      const along = ds * z.dirS + du * z.dirU;
      const clampedAlong = Math.max(-z.radiusM * 0.35, Math.min(z.reachLengthM, along));
      const perpS = ds - z.dirS * clampedAlong;
      const perpU = du - z.dirU * clampedAlong;
      const d = Math.hypot(perpS, perpU);
      if (d < z.radiusM) {
        const t = 1 - d / z.radiusM;
        const boost = t * t * (3 - 2 * t) * z.weight;
        if (boost > best) best = boost;
      }
    }
    return Math.min(1, best);
  };
}

/** Builds deterministic synthetic features for the 10 m, 300 m, and 5 km rim cascade presets. */
export function buildWaterfallPreset(
  preset: WaterfallPresetId,
  ring: RingSpec,
  baseTerrainH = 2,
): {
  readonly features: WaterfallFeature[];
  readonly baseBedH: number;
} {
  const safeBaseH = Number.isFinite(baseTerrainH) ? baseTerrainH : 2;
  if (
    !ring ||
    typeof ring !== 'object' ||
    !Number.isFinite(ring.circumferenceM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(ring.widthM) ||
    !(ring.widthM > 0)
  ) {
    return { baseBedH: safeBaseH, features: [] };
  }
  const c = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  // Separate presets cleanly round the perimeter so TerrainPass tiles never collide across swaps.
  if (preset === 'cascade-10m') {
    const lipH = safeBaseH + 10;
    const baseS = floorMod(1_000_000, c);
    const p = wrapFeaturePosition(baseS + 38, 0, c);
    const pRap = wrapFeaturePosition(baseS + 54, 0, c);
    return {
      baseBedH: safeBaseH,
      features: [
        {
          id: 'preset:cascade-10m',
          kind: 'waterfall',
          ts0: p.ts0,
          s: p.s,
          u: p.u,
          lipH,
          dropM: 10,
          dischargeM3s: 24,
          widthM: waterfallWidthM(24, 'waterfall'),
          chuteRunM: waterfallChuteRunM(10, 24, 'waterfall'),
          flowDirS: 1,
          flowDirU: 0,
          rapidsRadiusM: 28,
        },
        {
          id: 'preset:cascade-10m-rapids',
          kind: 'rapids',
          ts0: pRap.ts0,
          s: pRap.s,
          u: 0,
          lipH: baseTerrainH + 1.2,
          dropM: 1.2,
          dischargeM3s: 24,
          widthM: waterfallWidthM(24, 'rapids'),
          chuteRunM: 85,
          flowDirS: 1,
          flowDirU: 0,
          rapidsRadiusM: 12,
        },
      ],
    };
  }
  if (preset === 'cataract-300m') {
    const lipH = baseTerrainH + 300;
    const baseS = floorMod(2_000_000, c);
    const p = wrapFeaturePosition(baseS + 180, 0, c);
    return {
      baseBedH: baseTerrainH,
      features: [
        {
          id: 'preset:cataract-300m',
          kind: 'waterfall',
          ts0: p.ts0,
          s: p.s,
          u: p.u,
          lipH,
          dropM: 300,
          dischargeM3s: 260,
          widthM: waterfallWidthM(260, 'waterfall'),
          chuteRunM: waterfallChuteRunM(300, 260, 'waterfall'),
          flowDirS: 1,
          flowDirU: 0,
          rapidsRadiusM: 96,
        },
      ],
    };
  }
  // rim-cascade-5km: pours 5 km down the +W/2 rim wall onto the foothills base (`baseBedH = 120 m`).
  const wallBaseH = 120;
  const baseS = floorMod(3_000_000, c);
  const p = wrapFeaturePosition(baseS + 24_000, halfW - 2, c);
  return {
    baseBedH: wallBaseH,
    features: [
      {
        id: 'preset:rim-cascade-5km',
        kind: 'rimCascade',
        ts0: p.ts0,
        s: p.s,
        u: p.u,
        lipH: wallBaseH + 5000,
        dropM: 5000,
        dischargeM3s: 360,
        widthM: waterfallWidthM(360, 'rimCascade'),
        chuteRunM: waterfallChuteRunM(5000, 360, 'rimCascade'),
        flowDirS: 0,
        flowDirU: -1,
        rapidsRadiusM: 320,
      },
    ],
  };
}
