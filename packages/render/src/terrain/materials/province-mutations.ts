// Continuous ring-seeded province mutations across all 19 PBR terrain surfaces (`0..18`), strata,
// wetness, roughness, canopy macro-albedo, and province fog hue shifts (Wave 40 Pillar 2B #5677).
// Strictly sibling module with ZERO edits to `#5647`'s `manifest.ts`/`provinces.ts`/`library.ts`/
// `streaming.ts`/`weights.ts`/`terrain-material.wgsl` until `#5647` lands on `main`.
// Isolated local mirror of `#5673` `RingProvinceMutation`; swap to `@arcward/worldgen` imports once `#5673` lands.
import type { Rgb } from '@arcward/core';
import type { ProvinceSurfaceSet } from './provinces.ts';

/**
 * Full 19-surface catalog IDs combining the 13 terrestrial scans (`0..12`) and Wave 39 `#5647`'s
 * 6 ring-native alien surfaces (`13..18`, Design 71 §3.1).
 */
export const EXTENDED_SURFACE_IDS_19 = [
  'rock-layered',
  'rock-broken',
  'rock-smooth',
  'scree',
  'sand',
  'dry-soil',
  'wet-mud',
  'moss',
  'bark-furrowed',
  'bark-smooth',
  'ice',
  'salt-crust',
  'pebbles',
  'builder-alloy-plate',
  'xenomoss-lattice',
  'columnar-basalt',
  'monolith-relief',
  'chitin-strata',
  'alien-bark-plated',
] as const;

export type ExtendedSurfaceId19 = (typeof EXTENDED_SURFACE_IDS_19)[number];

/** Safe terrestrial fallback layer index for each Wave 39 alien surface (`13..18`) when `< 19` layers are resident. */
const ALIEN_TO_TERRESTRIAL_FALLBACK: Readonly<Record<number, number>> = Object.freeze({
  13: 2, // builder-alloy-plate -> rock-smooth
  14: 7, // xenomoss-lattice -> moss
  15: 1, // columnar-basalt -> rock-broken
  16: 0, // monolith-relief -> rock-layered
  17: 0, // chitin-strata -> rock-layered
  18: 8, // alien-bark-plated -> bark-furrowed
});

/**
 * Local mirror of `#5673` `RingProvinceMutation` describing continuous per-ring surface, strata,
 * wetness, roughness, canopy, and fog hue mutations for one province style.
 */
export interface RingProvinceMutationMirror {
  readonly styleId: string;
  /** Four remixed surface layer indices across `[0..18]`: `[flat, slope, cliff, wetMargin]`. */
  readonly layerIndices: readonly [number, number, number, number];
  /** Optional snow/frost surface layer index `[0..18]`. */
  readonly snowLayerIndex?: number;
  /** Multiplicative scale applied to `strataStepM` (`[0.5, 2.2]`). */
  readonly strataStepMul: number;
  /** Additive delta applied to `strataStrength` (`[-0.35, +0.45]`). */
  readonly strataStrengthDelta: number;
  /** Optional mutated sedimentary strata tints. */
  readonly strataColorA?: Rgb;
  readonly strataColorB?: Rgb;
  /** Additive wetness/specular sheen bias (`[-0.25, +0.35]`, reduces roughness when positive). */
  readonly wetnessBias: number;
  /** Additive baseline roughness shift (`[-0.22, +0.22]`). */
  readonly roughnessOffset: number;
  /** Multiplicative tile scale modulation (`[0.7, 1.45]`). */
  readonly tileScaleMul: number;
  /** Subtle per-province linear RGB aerial/fog hue shift (`[-0.18, +0.18]` per channel). */
  readonly fogHueShiftRgb: Rgb;
  /** Optional per-slot linear RGB tint offset deltas (`[flat, slope, cliff, wetMargin]`). */
  readonly tintDeltas?: readonly [Rgb, Rgb, Rgb, Rgb];
  /** Optional star-spectrum-synced far-forest canopy macro albedos. */
  readonly canopyColorA?: Rgb;
  readonly canopyColorB?: Rgb;
}

/** Extended province surface set adding resolved 19-surface indices and province fog hue shift. */
export interface MutatedProvinceSurfaceSet extends ProvinceSurfaceSet {
  /** Resolved 19-surface layer IDs (`0..18`) for all 4 slots `[flat, slope, cliff, wetMargin]`. */
  readonly extendedLayers: readonly [
    ExtendedSurfaceId19,
    ExtendedSurfaceId19,
    ExtendedSurfaceId19,
    ExtendedSurfaceId19,
  ];
  /** Resolved 19-surface layer indices (`0..18`, or clamped to `0..12` if `availableSurfaceCount === 13`). */
  readonly resolvedLayerIndices: readonly [number, number, number, number];
  /** Effective wetness bias `[0, 1]` modulating margin sheen & roughness response. */
  readonly wetnessBias: number;
  /** Linear RGB province aerial/fog hue shift (`[-0.18, +0.18]` per channel). */
  readonly fogHueShiftRgb: Rgb;
  /** Whether a ring-seeded mutation was applied (`false` when `opts.enabled === false` or no mutation). */
  readonly mutationApplied: boolean;
}

export interface ApplyProvinceMutationOptions {
  /** Set `false` for instant A/B comparison against unmutated base province surfaces. Defaults to `true`. */
  readonly enabled?: boolean;
  /** Resident terrain surface count (`13` pre-`#5647`, `19` once `#5647` lands). Defaults to `19`. */
  readonly availableSurfaceCount?: number;
}

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return Math.max(lo, Math.min(hi, x));
}

function clampRgb(rgb: Rgb, lo = 0.02, hi = 0.96): Rgb {
  return [
    clamp(rgb?.[0] ?? lo, lo, hi),
    clamp(rgb?.[1] ?? lo, lo, hi),
    clamp(rgb?.[2] ?? lo, lo, hi),
  ];
}

function addRgbDelta(base: Rgb, delta: Rgb | undefined): Rgb {
  if (!delta) return clampRgb(base);
  return [
    clamp((base[0] ?? 0.3) + clamp(delta[0] ?? 0, -0.35, 0.35), 0.02, 0.96),
    clamp((base[1] ?? 0.3) + clamp(delta[1] ?? 0, -0.35, 0.35), 0.02, 0.96),
    clamp((base[2] ?? 0.3) + clamp(delta[2] ?? 0, -0.35, 0.35), 0.02, 0.96),
  ];
}

/** Resolves a `0..18` surface layer index against `availableSurfaceCount` (`13` or `19`). */
export function resolveMutatedSurfaceIndex(rawIndex: number, availableSurfaceCount = 19): number {
  const maxIdx =
    Math.max(1, Math.min(EXTENDED_SURFACE_IDS_19.length, Math.floor(availableSurfaceCount))) - 1;
  const clamped19 = Number.isFinite(rawIndex)
    ? Math.max(0, Math.min(EXTENDED_SURFACE_IDS_19.length - 1, Math.floor(rawIndex)))
    : 0;
  if (clamped19 <= maxIdx) return clamped19;
  const fallback = ALIEN_TO_TERRESTRIAL_FALLBACK[clamped19];
  return fallback !== undefined && fallback <= maxIdx ? fallback : 0;
}

/**
 * Applies a deterministic per-ring `RingProvinceMutationMirror` onto `baseSet`, producing a
 * mutated province surface set across all 19 PBR surfaces (`0..18`), strata, wetness, roughness,
 * tile scale, far-forest canopy colour, and province fog hue shift.
 */
export function applyRingProvinceMutation(
  baseSet: ProvinceSurfaceSet,
  mutation: RingProvinceMutationMirror | null | undefined,
  opts: ApplyProvinceMutationOptions = {},
): MutatedProvinceSurfaceSet {
  const availCount = opts.availableSurfaceCount ?? EXTENDED_SURFACE_IDS_19.length;
  const baseIndices: [number, number, number, number] = [
    Math.max(0, EXTENDED_SURFACE_IDS_19.indexOf(baseSet.layers[0])),
    Math.max(0, EXTENDED_SURFACE_IDS_19.indexOf(baseSet.layers[1])),
    Math.max(0, EXTENDED_SURFACE_IDS_19.indexOf(baseSet.layers[2])),
    Math.max(0, EXTENDED_SURFACE_IDS_19.indexOf(baseSet.layers[3])),
  ];

  if (!mutation || opts.enabled === false) {
    return {
      ...baseSet,
      extendedLayers: [
        EXTENDED_SURFACE_IDS_19[baseIndices[0]] ?? 'dry-soil',
        EXTENDED_SURFACE_IDS_19[baseIndices[1]] ?? 'scree',
        EXTENDED_SURFACE_IDS_19[baseIndices[2]] ?? 'rock-layered',
        EXTENDED_SURFACE_IDS_19[baseIndices[3]] ?? 'wet-mud',
      ],
      resolvedLayerIndices: baseIndices,
      wetnessBias: 0,
      fogHueShiftRgb: [0, 0, 0],
      mutationApplied: false,
    };
  }

  const i0 = resolveMutatedSurfaceIndex(mutation.layerIndices[0], availCount);
  const i1 = resolveMutatedSurfaceIndex(mutation.layerIndices[1], availCount);
  const i2 = resolveMutatedSurfaceIndex(mutation.layerIndices[2], availCount);
  const i3 = resolveMutatedSurfaceIndex(mutation.layerIndices[3], availCount);

  const t0 = resolveMutatedSurfaceIndex(i0, 13);
  const t1 = resolveMutatedSurfaceIndex(i1, 13);
  const t2 = resolveMutatedSurfaceIndex(i2, 13);
  const t3 = resolveMutatedSurfaceIndex(i3, 13);

  const wetness = clamp(mutation.wetnessBias, -0.25, 0.35);
  const roughOff = clamp(mutation.roughnessOffset, -0.22, 0.22);
  const wetRoughShift = -wetness * 0.28;

  const mutatedRoughness: [number, number, number, number] = [
    clamp(baseSet.roughness[0] + roughOff + wetRoughShift * 0.4, 0.14, 0.96),
    clamp(baseSet.roughness[1] + roughOff + wetRoughShift * 0.3, 0.14, 0.96),
    clamp(baseSet.roughness[2] + roughOff, 0.14, 0.96),
    clamp(baseSet.roughness[3] + roughOff + wetRoughShift, 0.08, 0.94),
  ];

  const mutatedTints: [Rgb, Rgb, Rgb, Rgb] = [
    addRgbDelta(baseSet.tints[0], mutation.tintDeltas?.[0]),
    addRgbDelta(baseSet.tints[1], mutation.tintDeltas?.[1]),
    addRgbDelta(baseSet.tints[2], mutation.tintDeltas?.[2]),
    addRgbDelta(baseSet.tints[3], mutation.tintDeltas?.[3]),
  ];

  const strataStepMul = clamp(mutation.strataStepMul, 0.5, 2.2);
  const strataStrength = clamp(
    baseSet.strataStrength + clamp(mutation.strataStrengthDelta, -0.35, 0.45),
    0,
    0.95,
  );
  const tileScaleMul = clamp(
    baseSet.tileScaleMul * clamp(mutation.tileScaleMul, 0.7, 1.45),
    0.45,
    2.5,
  );
  const fogHueShiftRgb: Rgb = [
    clamp(mutation.fogHueShiftRgb?.[0] ?? 0, -0.18, 0.18),
    clamp(mutation.fogHueShiftRgb?.[1] ?? 0, -0.18, 0.18),
    clamp(mutation.fogHueShiftRgb?.[2] ?? 0, -0.18, 0.18),
  ];

  const snowIdx13 =
    mutation.snowLayerIndex !== undefined
      ? resolveMutatedSurfaceIndex(mutation.snowLayerIndex, 13)
      : Math.max(0, EXTENDED_SURFACE_IDS_19.indexOf(baseSet.snowLayer));

  return {
    ...baseSet,
    layers: [
      EXTENDED_SURFACE_IDS_19[t0] as ProvinceSurfaceSet['layers'][0],
      EXTENDED_SURFACE_IDS_19[t1] as ProvinceSurfaceSet['layers'][1],
      EXTENDED_SURFACE_IDS_19[t2] as ProvinceSurfaceSet['layers'][2],
      EXTENDED_SURFACE_IDS_19[t3] as ProvinceSurfaceSet['layers'][3],
    ],
    snowLayer: EXTENDED_SURFACE_IDS_19[snowIdx13] as ProvinceSurfaceSet['snowLayer'],
    tints: mutatedTints,
    roughness: mutatedRoughness,
    tileScaleMul,
    strataStepM: baseSet.strataStepM > 0 ? baseSet.strataStepM * strataStepMul : 0,
    strataStrength,
    strataColorA: mutation.strataColorA ? clampRgb(mutation.strataColorA) : baseSet.strataColorA,
    strataColorB: mutation.strataColorB ? clampRgb(mutation.strataColorB) : baseSet.strataColorB,
    ...(mutation.canopyColorA ? { canopyColorA: clampRgb(mutation.canopyColorA) } : {}),
    ...(mutation.canopyColorB ? { canopyColorB: clampRgb(mutation.canopyColorB) } : {}),
    extendedLayers: [
      EXTENDED_SURFACE_IDS_19[i0] ?? 'dry-soil',
      EXTENDED_SURFACE_IDS_19[i1] ?? 'scree',
      EXTENDED_SURFACE_IDS_19[i2] ?? 'rock-layered',
      EXTENDED_SURFACE_IDS_19[i3] ?? 'wet-mud',
    ],
    resolvedLayerIndices: [i0, i1, i2, i3],
    wetnessBias: wetness,
    fogHueShiftRgb,
    mutationApplied: true,
  };
}
