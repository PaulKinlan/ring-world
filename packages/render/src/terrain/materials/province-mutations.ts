// Continuous ring-seeded province mutations across all 19 PBR terrain surfaces (`0..18`), strata,
// wetness, roughness, canopy macro-albedo, and province fog hue shifts (Wave 40 Pillar 2B #5677).
// Structural interface matches `@arcward/worldgen` `RingProvinceMutation` (#5673) cleanly across
// `@arcward/render`'s Layer 6 boundary, resolving all 19 `#5647` surfaces (`SURFACE_IDS`).
import type { Rgb } from '@arcward/core';
import { SURFACE_COUNT, SURFACE_IDS, type SurfaceId } from './manifest.ts';
import type { ProvinceSurfaceSet } from './provinces.ts';

/** Canonical 19-surface catalog IDs (`SURFACE_IDS`, 13 terrestrial + 6 Wave 39 alien). */
export const EXTENDED_SURFACE_IDS_19 = SURFACE_IDS;
export type ExtendedSurfaceId19 = SurfaceId;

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
 * Per-ring province surface mutation consumed by `applyRingProvinceMutation` & `provinces.ts`.
 * Structurally matches `@arcward/worldgen`'s `RingProvinceMutation` (#5673).
 */
export interface RingProvinceMutation {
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
  /** Additive wetness/specular sheen bias (`[-0.35, +0.45]`, reduces roughness when positive). */
  readonly wetnessBias: number;
  /** Additive baseline roughness shift (`[-0.22, +0.22]`). */
  readonly roughnessOffset: number;
  /** Multiplicative tile scale modulation (`[0.65, 1.45]`). */
  readonly tileScaleMul: number;
  /** Subtle per-province linear RGB aerial/fog hue shift (`[-0.18, +0.18]` per channel). */
  readonly fogHueShiftRgb: Rgb;
  /** Uniform ring-wide palette RGB offset delta (`[-0.18, +0.18]`) from `@arcward/worldgen` (#5673). */
  readonly paletteOffsetDelta?: readonly [number, number, number];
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

/**
 * Normalizes a province `fogHueShiftRgb` input into a safe signed linear RGB aerial-perspective
 * shift in `[-0.18, 0.18]`. Accepts both signed deltas (`[-0.18, 0.18]`) and `@arcward/worldgen`'s
 * `0.5`-centered fog tint (`[0..1]` with `max > 0.25`), returning `[0, 0, 0]` when absent (#6620).
 */
export function normalizeFogHueShiftRgb(raw: Rgb | undefined): Rgb {
  if (!raw || !Array.isArray(raw)) return [0, 0, 0];
  const r = raw[0];
  const g = raw[1];
  const b = raw[2];
  const finiteR = Number.isFinite(r);
  const finiteG = Number.isFinite(g);
  const finiteB = Number.isFinite(b);
  if (
    finiteR &&
    finiteG &&
    finiteB &&
    r >= 0 &&
    g >= 0 &&
    b >= 0 &&
    r <= 1 &&
    g <= 1 &&
    b <= 1 &&
    Math.max(r, g, b) > 0.25
  ) {
    return [
      clamp((r - 0.5) * 0.5, -0.18, 0.18),
      clamp((g - 0.5) * 0.5, -0.18, 0.18),
      clamp((b - 0.5) * 0.5, -0.18, 0.18),
    ];
  }
  return [
    finiteR ? clamp(r, -0.18, 0.18) : 0,
    finiteG ? clamp(g, -0.18, 0.18) : 0,
    finiteB ? clamp(b, -0.18, 0.18) : 0,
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
 * Applies a deterministic per-ring `RingProvinceMutation` onto `baseSet`, producing a mutated
 * province surface set across all 19 PBR surfaces (`0..18`), strata, wetness, roughness,
 * tile scale, far-forest canopy colour, and province fog hue shift.
 */
export function applyRingProvinceMutation(
  baseSet: ProvinceSurfaceSet,
  mutation: RingProvinceMutation | null | undefined,
  opts: ApplyProvinceMutationOptions = {},
): MutatedProvinceSurfaceSet {
  const availCount = opts.availableSurfaceCount ?? SURFACE_COUNT;
  const baseIndices: [number, number, number, number] = [
    Math.max(0, SURFACE_IDS.indexOf(baseSet.layers[0])),
    Math.max(0, SURFACE_IDS.indexOf(baseSet.layers[1])),
    Math.max(0, SURFACE_IDS.indexOf(baseSet.layers[2])),
    Math.max(0, SURFACE_IDS.indexOf(baseSet.layers[3])),
  ];

  if (!mutation || opts.enabled === false) {
    return {
      ...baseSet,
      extendedLayers: [
        SURFACE_IDS[baseIndices[0]] ?? 'dry-soil',
        SURFACE_IDS[baseIndices[1]] ?? 'scree',
        SURFACE_IDS[baseIndices[2]] ?? 'rock-layered',
        SURFACE_IDS[baseIndices[3]] ?? 'wet-mud',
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

  const wetness = clamp(mutation.wetnessBias, -0.35, 0.45);
  const roughOff = clamp(mutation.roughnessOffset, -0.22, 0.22);
  const wetRoughShift = -wetness * 0.28;

  const mutatedRoughness: [number, number, number, number] = [
    clamp(baseSet.roughness[0] + roughOff + wetRoughShift * 0.4, 0.14, 0.96),
    clamp(baseSet.roughness[1] + roughOff + wetRoughShift * 0.3, 0.14, 0.96),
    clamp(baseSet.roughness[2] + roughOff, 0.14, 0.96),
    clamp(baseSet.roughness[3] + roughOff + wetRoughShift, 0.08, 0.94),
  ];

  const palOff = mutation.paletteOffsetDelta;
  const mutatedTints: [Rgb, Rgb, Rgb, Rgb] = [
    addRgbDelta(baseSet.tints[0], mutation.tintDeltas?.[0] ?? palOff),
    addRgbDelta(baseSet.tints[1], mutation.tintDeltas?.[1] ?? palOff),
    addRgbDelta(baseSet.tints[2], mutation.tintDeltas?.[2] ?? palOff),
    addRgbDelta(baseSet.tints[3], mutation.tintDeltas?.[3] ?? palOff),
  ];

  const strataStepMul = clamp(mutation.strataStepMul, 0.5, 2.2);
  const strataStrength = clamp(
    baseSet.strataStrength + clamp(mutation.strataStrengthDelta, -0.35, 0.45),
    0,
    0.95,
  );
  const tileScaleMul = clamp(
    baseSet.tileScaleMul * clamp(mutation.tileScaleMul, 0.65, 1.45),
    0.45,
    2.5,
  );
  const fogHueShiftRgb: Rgb = normalizeFogHueShiftRgb(mutation.fogHueShiftRgb);

  const snowIdx =
    mutation.snowLayerIndex !== undefined
      ? resolveMutatedSurfaceIndex(mutation.snowLayerIndex, availCount)
      : Math.max(0, SURFACE_IDS.indexOf(baseSet.snowLayer));

  return {
    ...baseSet,
    layers: [
      SURFACE_IDS[i0] ?? 'dry-soil',
      SURFACE_IDS[i1] ?? 'scree',
      SURFACE_IDS[i2] ?? 'rock-layered',
      SURFACE_IDS[i3] ?? 'wet-mud',
    ],
    snowLayer: SURFACE_IDS[snowIdx] ?? baseSet.snowLayer,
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
      SURFACE_IDS[i0] ?? 'dry-soil',
      SURFACE_IDS[i1] ?? 'scree',
      SURFACE_IDS[i2] ?? 'rock-layered',
      SURFACE_IDS[i3] ?? 'wet-mud',
    ],
    resolvedLayerIndices: [i0, i1, i2, i3],
    wetnessBias: wetness,
    fogHueShiftRgb,
    mutationApplied: true,
  };
}
