// Validation and zero-allocation RGBA8 texel packing for near-field `HullSurfacePatch` grids
// sampled from worldgen `hullSurfaceInto` (#5175). Pure arithmetic, zero `@arcward/worldgen` import.
import {
  HULL_PATCH_MATERIAL_COUNT,
  HULL_PATCH_MAX_SIZE,
  HULL_PATCH_MIN_SIZE,
  HULL_PATCH_RELIEF_MAX_M,
  HULL_PATCH_RELIEF_MIN_M,
  HULL_PATCH_RELIEF_SPAN_M,
  type HullSurfacePatch,
} from './types.ts';

/** Default roughness byte (`round(0.62 * 255)`) matching plain hull plate when omitted. */
const DEFAULT_ROUGHNESS_BYTE = 158;

/** Encodes a signed outward relief in metres into `[0..255]` for the patch texture's `R` channel. */
export function encodeHullPatchRelief(reliefM: number): number {
  const safe = Number.isFinite(reliefM) ? reliefM : 0;
  const clamped = Math.max(HULL_PATCH_RELIEF_MIN_M, Math.min(HULL_PATCH_RELIEF_MAX_M, safe));
  return Math.round(((clamped - HULL_PATCH_RELIEF_MIN_M) / HULL_PATCH_RELIEF_SPAN_M) * 255);
}

/** Decodes an `R` channel byte (`0..255`) back to signed outward relief in metres. */
export function decodeHullPatchRelief(byte: number): number {
  const safe = Number.isFinite(byte) ? Math.max(0, Math.min(255, byte)) : 0;
  return (safe / 255) * HULL_PATCH_RELIEF_SPAN_M + HULL_PATCH_RELIEF_MIN_M;
}

/** True when `patch` has valid dimensions, finite centre/span, and sufficiently sized buffers. */
export function isValidHullSurfacePatch(
  patch: HullSurfacePatch | null | undefined,
): patch is HullSurfacePatch {
  if (!patch || typeof patch !== 'object') return false;
  const c = patch.center;
  if (
    !c ||
    !Number.isFinite(c.ts0) ||
    !Number.isFinite(c.s) ||
    !Number.isFinite(c.u) ||
    !Number.isFinite(patch.spanM) ||
    !(patch.spanM > 0) ||
    !Number.isInteger(patch.size) ||
    patch.size < HULL_PATCH_MIN_SIZE ||
    patch.size > HULL_PATCH_MAX_SIZE
  ) {
    return false;
  }
  const n = patch.size * patch.size;
  if (!(patch.reliefM instanceof Float32Array) || patch.reliefM.length < n) return false;
  if (!(patch.materialId instanceof Uint8Array) || patch.materialId.length < n) return false;
  return true;
}

function packUnitChannel(
  src: Float32Array | Uint8Array | undefined,
  i: number,
  fallback: number,
): number {
  if (!src || i >= src.length) return fallback;
  if (src instanceof Uint8Array) return src[i] as number;
  const v = src[i] as number;
  if (!Number.isFinite(v)) return fallback;
  return v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
}

/**
 * Packs `patch` into tightly packed RGBA8 bytes (`size * size * 4`) with zero heap allocations:
 * - `R`: encoded outward relief (`[-8 m, +16 m]`)
 * - `G`: exact worldgen material ID (`0..8`, clamped to `0` if out of range)
 * - `B`: thermal/beacon emissive (`0..255`)
 * - `A`: surface roughness (`0..255`, default `0.62`)
 */
export function packHullPatchTexelsInto(
  patch: HullSurfacePatch | null | undefined,
  outRgba: Uint8Array,
): boolean {
  if (!isValidHullSurfacePatch(patch)) return false;
  const count = patch.size * patch.size;
  if (!(outRgba instanceof Uint8Array) || outRgba.length < count * 4) return false;

  const relief = patch.reliefM;
  const mat = patch.materialId;
  const emit = patch.emissive;
  const rough = patch.roughness;

  for (let i = 0; i < count; i++) {
    const o = i * 4;
    outRgba[o] = encodeHullPatchRelief(relief[i] as number);
    const id = mat[i] as number;
    outRgba[o + 1] = id < HULL_PATCH_MATERIAL_COUNT ? id : 0;
    outRgba[o + 2] = packUnitChannel(emit, i, 0);
    outRgba[o + 3] = packUnitChannel(rough, i, DEFAULT_ROUGHNESS_BYTE);
  }
  return true;
}
