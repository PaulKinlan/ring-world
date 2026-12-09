// Temporary local mirror of `packages/core/src/models.ts` (`PR #1089` / `#1095`) for parallel
// staging while `contract-models` lands on `main`. Once `PR #1089` merges into `@arcward/core`,
// delete this file and import `MODEL_LIMITS`, `MODEL_MASK`, `MODEL_MASK_BYTES` from `@arcward/core`.

/** Bytes per vertex in `DecodedModel.masks`, and what each byte holds (`0..255`). */
export const MODEL_MASK_BYTES = 4;
export const MODEL_MASK = {
  materialId: 0,
  ambientOcclusion: 1,
  edgeWear: 2,
  spare: 3,
} as const;

/** Maximum distinct colour-free material slots per model (`MODEL_LIMITS.*.maxMaterials`). */
export const MODEL_MAX_MATERIALS = 8;

/**
 * Packs a vertex's 4-byte colour-free mask (`materialId`, `ambientOcclusion`, `edgeWear`, `spare`)
 * into a little-endian `u32` mask word matching `DecodedModel.masks` (`unorm8x4`).
 */
export function packModelMaskWord(
  materialId: number,
  ao01: number,
  edgeWear01: number,
  spareByte = 0,
): number {
  const mat = Number.isFinite(materialId)
    ? Math.max(0, Math.min(MODEL_MAX_MATERIALS - 1, Math.floor(materialId)))
    : 0;
  const ao = Number.isFinite(ao01) ? Math.round(Math.max(0, Math.min(1, ao01)) * 255) : 255;
  const wear = Number.isFinite(edgeWear01)
    ? Math.round(Math.max(0, Math.min(1, edgeWear01)) * 255)
    : 0;
  const spare = Number.isFinite(spareByte) ? Math.max(0, Math.min(255, Math.floor(spareByte))) : 0;
  return ((spare << 24) | (wear << 16) | (ao << 8) | mat) >>> 0;
}

/** Writes the 4 `MODEL_MASK` bytes for one vertex into `out` at `byteOffset`. */
export function writeModelMaskBytes(
  out: Uint8Array,
  byteOffset: number,
  materialId: number,
  ao01: number,
  edgeWear01: number,
  spareByte = 0,
): void {
  const word = packModelMaskWord(materialId, ao01, edgeWear01, spareByte);
  out[byteOffset + MODEL_MASK.materialId] = word & 0xff;
  out[byteOffset + MODEL_MASK.ambientOcclusion] = (word >>> 8) & 0xff;
  out[byteOffset + MODEL_MASK.edgeWear] = (word >>> 16) & 0xff;
  out[byteOffset + MODEL_MASK.spare] = (word >>> 24) & 0xff;
}

/** Unpacks a little-endian `u32` mask word into its normalized components. */
export function unpackModelMaskWord(maskWord: number): {
  materialId: number;
  ao: number;
  edgeWear: number;
  spare: number;
} {
  const w = maskWord >>> 0;
  return {
    materialId: Math.min(MODEL_MAX_MATERIALS - 1, w & 0xff),
    ao: ((w >>> 8) & 0xff) / 255,
    edgeWear: ((w >>> 16) & 0xff) / 255,
    spare: (w >>> 24) & 0xff,
  };
}
