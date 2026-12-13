// Shared allocation-free pass helpers for the 8 ring-native micro-ecology render passes (#5676).
// Centralizes shader-f16 detection/aliasing, WGSL ring-native uniform packing (4 x vec4<f32> = 16 floats),
// and math utilities so frozen pass files stay strictly at or below their god-file allowlist caps.
import type { Rgb } from '@arcward/core';
import type { NichePalette } from './ring-native-profile.ts';

/** Number of trailing `f32` uniform slots written by `writeRingNicheUniforms` (4 x `vec4<f32>`). */
export const RING_NICHE_UNIFORM_FLOATS = 16;

/** Returns true when `device` advertises `shader-f16` support without throwing on mocks. */
export function microEcologyDeviceHasF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has('shader-f16'));
  } catch {
    return false;
  }
}

/** Builds WGSL f16/f32 type alias preamble for a micro-ecology pass prefix (e.g. `'mb'`, `'rd'`). */
export function buildMicroEcologyF16Aliases(prefix: string, useF16: boolean): string {
  const scalar = useF16 ? 'f16' : 'f32';
  const lines = [
    `alias ${prefix}f16 = ${scalar};`,
    `alias ${prefix}vec2 = vec2<${scalar}>;`,
    `alias ${prefix}vec3 = vec3<${scalar}>;`,
    `alias ${prefix}vec4 = vec4<${scalar}>;`,
  ];
  return useF16 ? `enable f16;\n${lines.join('\n')}` : lines.join('\n');
}

export function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export function smoothstep01(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Packs 4 `vec4<f32>` ring-native uniform vectors into `buf` at `offset` (zero allocations):
 * - `[0..3]` `ringPrimary`: `(primaryRgb.xyz, morphA)`
 * - `[4..7]` `ringSecondary`: `(secondaryRgb.xyz, morphB)`
 * - `[8..11]` `ringAccent`: `(accentRgb.xyz, serenityAlpha)`
 * - `[12..15]` `ringBiolum`: `(biolumRgb.xyz, biolumGain)`
 */
export function writeRingNicheUniforms(
  buf: Float32Array,
  offset: number,
  palette: NichePalette,
  biolumRgb: Rgb,
  morphA: number,
  morphB: number,
  serenityAlpha: number,
  biolumGain: number,
): void {
  buf[offset + 0] = palette.primaryRgb[0];
  buf[offset + 1] = palette.primaryRgb[1];
  buf[offset + 2] = palette.primaryRgb[2];
  buf[offset + 3] = morphA;
  buf[offset + 4] = palette.secondaryRgb[0];
  buf[offset + 5] = palette.secondaryRgb[1];
  buf[offset + 6] = palette.secondaryRgb[2];
  buf[offset + 7] = morphB;
  buf[offset + 8] = palette.accentRgb[0];
  buf[offset + 9] = palette.accentRgb[1];
  buf[offset + 10] = palette.accentRgb[2];
  buf[offset + 11] = serenityAlpha;
  buf[offset + 12] = biolumRgb[0];
  buf[offset + 13] = biolumRgb[1];
  buf[offset + 14] = biolumRgb[2];
  buf[offset + 15] = biolumGain;
}

/** Default neutral fallback palette when `encode()` runs before `setRing()`. */
export const DEFAULT_NICHE_PALETTE: NichePalette = {
  primaryRgb: [0.24, 0.44, 0.3],
  secondaryRgb: [0.46, 0.48, 0.24],
  accentRgb: [0.54, 0.52, 0.36],
};

export const DEFAULT_BIOLUM_RGB: Rgb = [0.28, 0.64, 0.56];
