// Where a model stands: the province's dust settles on it, and its upward faces gather snow,
// moss or drifted sand. Colours come from the same province surface sets the terrain uses
// (render-surface-materials, #161), so a model sits in the ground's colours.
import type { ProvinceStyleData } from '@arcward/content';
import type { Rgb } from '@arcward/core';
import {
  type ProvinceSurfaceSet,
  resolveProvinceSurfaceSet,
} from '../../terrain/materials/index.ts';

/** What builds up on upward faces. Numbers are the WGSL `cover kind` values; never renumber. */
export const COVER_KIND = { none: 0, snow: 1, moss: 2, drift: 3 } as const;
export type CoverKind = keyof typeof COVER_KIND;

export interface ModelProvinceLook {
  readonly id: string;
  /** Linear RGB of the fine dust that settles everywhere, most in crevices. */
  readonly dustRgb: Rgb;
  /** 0..1 strength of that dust on a fully weathered model. */
  readonly dustAmount: number;
  readonly cover: CoverKind;
  readonly coverRgb: Rgb;
  readonly coverRoughness: number;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function coverFor(set: ProvinceSurfaceSet): CoverKind {
  const flat = set.layers[0];
  if (flat === 'ice' || set.snowLineM < 500) return 'snow';
  if (flat === 'moss' || flat === 'xenomoss-lattice') return 'moss';
  if (flat === 'sand' || flat === 'salt-crust' || flat === 'dry-soil') return 'drift';
  return 'none';
}

/** The model-facing part of a province's look. Unknown or missing provinces get the default set. */
export function modelProvinceLook(
  province?: string | ProvinceStyleData | ProvinceSurfaceSet,
): ModelProvinceLook {
  const set = resolveProvinceSurfaceSet(province);
  const cover = coverFor(set);
  const dustRgb = mix(set.tints[0], set.tints[1], 0.5);
  const coverRgb: Rgb =
    cover === 'snow'
      ? set.snowTint
      : cover === 'drift'
        ? mix(set.tints[0], dustRgb, 0.3)
        : set.tints[0];
  const coverRoughness =
    cover === 'snow' ? set.snowRoughness : cover === 'moss' ? 0.9 : cover === 'drift' ? 0.95 : 1;
  const dustAmount = cover === 'drift' ? 0.6 : cover === 'moss' ? 0.3 : 0.2;
  return { id: set.id, dustRgb, dustAmount, cover, coverRgb, coverRoughness };
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Where each cover starts and is full, in dot(normal, up), and its peak strength. */
const COVER_RAMP: Readonly<Record<CoverKind, readonly [number, number, number]>> = {
  none: [1, 2, 0],
  snow: [0.35, 0.75, 1],
  moss: [0.15, 0.8, 0.85],
  drift: [0.55, 0.92, 0.75],
};

/**
 * How much of the province's cover lies on a face whose normal has `upFacing` = dot(n, up)
 * (-1 facing down .. 1 facing up), before noise, age and occlusion. 0..1.
 * Mirrors `modelAccumulation` in material.wgsl.ts.
 */
export function accumulation(
  province: ModelProvinceLook | CoverKind | string | ProvinceStyleData | undefined,
  upFacing: number,
): number {
  const kind: CoverKind =
    typeof province === 'string' && province in COVER_KIND
      ? (province as CoverKind)
      : typeof province === 'object' && province !== null && 'cover' in province
        ? province.cover
        : modelProvinceLook(province as string | ProvinceStyleData | undefined).cover;
  const [e0, e1, peak] = COVER_RAMP[kind];
  return smoothstep(e0, e1, upFacing) * peak;
}

/** The ramps as packed for the shader: vec4(e0, e1, peak, 0) by cover kind. */
export function coverRampFor(kind: CoverKind): readonly [number, number, number] {
  return COVER_RAMP[kind];
}
