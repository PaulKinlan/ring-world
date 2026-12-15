// Harmonizes near-field GroundCoverPass foliage, wildflower, and stem palettes with each ring's
// procedural FloraGrammar pigments and RingProvinceMutation palette offset (#6609).
// Layer-6 structural contract only: zero upward @arcward/worldgen imports and zero per-frame allocs.
import type { GroundcoverSpecies } from '@arcward/content';
import type { Rgb } from '@arcward/core';
import { resolveGroundCoverSpecies } from './species.ts';

/** Structural subset of `@arcward/worldgen` `FloraGrammar` consumed by `GroundCoverPass`. */
export interface GroundCoverFloraGrammarInput {
  readonly barkColour?: Rgb;
  readonly leafColours?: readonly [Rgb, Rgb];
  readonly autumnColour?: Rgb;
  readonly duskGlowRgb?: Rgb;
}

/** Structural subset of `@arcward/worldgen` `RingProvinceMutation` consumed by `GroundCoverPass`. */
export interface GroundCoverMutationInput {
  readonly paletteOffsetDelta?: readonly [number, number, number];
  readonly canopyColorA?: Rgb;
  readonly canopyColorB?: Rgb;
}

/** Combined ring-biosphere palette descriptor for `GroundCoverPass.setBiospherePalette`. */
export interface GroundCoverBiospherePalette {
  readonly grammars: readonly GroundCoverFloraGrammarInput[] | null;
  readonly mutation?: GroundCoverMutationInput | null;
  readonly provinceStyleId?: string;
}

const MIN_LINEAR = 0.015;
const MAX_LINEAR = 0.92;

function clampChannel(v: number, fallback: number): number {
  const n = Number.isFinite(v) ? v : fallback;
  return Math.max(MIN_LINEAR, Math.min(MAX_LINEAR, n));
}

function validRgb(v: unknown): v is Rgb {
  return (
    Array.isArray(v) &&
    v.length >= 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function validDelta(v: unknown): v is readonly [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length >= 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function mixShiftRgb(
  base: Rgb,
  target: Rgb | undefined,
  blend: number,
  delta: readonly [number, number, number] | undefined,
  deltaScale: number,
): Rgb {
  const t = target ? blend : 0;
  const inv = 1 - t;
  const dr = delta ? Math.max(-0.22, Math.min(0.22, delta[0])) * deltaScale : 0;
  const dg = delta ? Math.max(-0.22, Math.min(0.22, delta[1])) * deltaScale : 0;
  const db = delta ? Math.max(-0.22, Math.min(0.22, delta[2])) * deltaScale : 0;
  const r = base[0] * inv + (target ? target[0] : base[0]) * t + dr;
  const g = base[1] * inv + (target ? target[1] : base[1]) * t + dg;
  const b = base[2] * inv + (target ? target[2] : base[2]) * t + db;
  return [clampChannel(r, base[0]), clampChannel(g, base[1]), clampChannel(b, base[2])];
}

/**
 * Returns a groundcover species array whose leaf, wildflower, and stem pigments harmonize with
 * the ring's active `FloraGrammar` lineages and `RingProvinceMutation` offset. Returns `species`
 * unmodified (zero allocation) when no biosphere grammars or mutation are active (canonical look).
 */
export function applyBiospherePaletteToSpecies(
  species: readonly GroundcoverSpecies[],
  grammars: readonly GroundCoverFloraGrammarInput[] | null | undefined,
  mutation?: GroundCoverMutationInput | null,
): readonly GroundcoverSpecies[] {
  const list = Array.isArray(grammars) ? grammars : null;
  const hasGrammars = list !== null && list.length > 0;
  const delta =
    mutation && validDelta(mutation.paletteOffsetDelta) ? mutation.paletteOffsetDelta : undefined;
  const mutCanopyA =
    mutation && validRgb(mutation.canopyColorA) ? mutation.canopyColorA : undefined;
  const mutCanopyB =
    mutation && validRgb(mutation.canopyColorB) ? mutation.canopyColorB : undefined;
  if (!hasGrammars && !delta && !mutCanopyA && !mutCanopyB) {
    return species;
  }

  const out: GroundcoverSpecies[] = new Array(species.length);
  for (let i = 0; i < species.length; i++) {
    const sp = species[i] as GroundcoverSpecies;
    const g = hasGrammars ? list[i % list.length] : undefined;
    const gLeafA =
      g && Array.isArray(g.leafColours) && validRgb(g.leafColours[0])
        ? g.leafColours[0]
        : mutCanopyA;
    const gLeafB =
      g && Array.isArray(g.leafColours) && validRgb(g.leafColours[1])
        ? g.leafColours[1]
        : (mutCanopyB ?? gLeafA);
    const gBark = g && validRgb(g.barkColour) ? g.barkColour : undefined;
    const gAccent =
      g && validRgb(g.duskGlowRgb)
        ? g.duskGlowRgb
        : g && validRgb(g.autumnColour)
          ? g.autumnColour
          : gLeafB;

    const isBloom = sp.id === 'meadow-bloom';
    const nextLeafA = mixShiftRgb(sp.leafColours[0], gLeafA, 0.72, delta, 0.45);
    const nextLeafB = mixShiftRgb(
      sp.leafColours[1],
      isBloom ? gAccent : gLeafB,
      isBloom ? 0.68 : 0.72,
      delta,
      isBloom ? 0.3 : 0.45,
    );
    const nextBark = mixShiftRgb(sp.barkColour, gBark, 0.65, delta, 0.35);

    out[i] = {
      ...sp,
      barkColour: nextBark,
      leafColours: [nextLeafA, nextLeafB],
    };
  }
  return out;
}

/** Resolves content groundcover species and applies optional ring biosphere palette harmonization. */
export function resolveBiosphereGroundCoverSpecies(
  provinceStyleId?: string,
  override?: readonly GroundcoverSpecies[],
  palette?: GroundCoverBiospherePalette | null,
): readonly GroundcoverSpecies[] {
  const base = resolveGroundCoverSpecies(provinceStyleId, override);
  return palette ? applyBiospherePaletteToSpecies(base, palette.grammars, palette.mutation) : base;
}
