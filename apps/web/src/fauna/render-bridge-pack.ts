// Versioned zero-copy ArrayBuffer pack/unpack and bounded slope sanitization for
// `apps/web/src/fauna/render-bridge.ts` (#6522). Preserves v1 (`42 B/creature`) flat fallback
// while carrying terrestrial-only bounded `(groundSlopeS, groundSlopeU)` in v2 (`50 B/creature`).
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import type { FaunaBodyPlan } from '@arcward/worldgen';
import {
  clampSNormToOptionBLand,
  isLandBoundBodyPlan,
  isOneillOptionBFaunaWindow,
  normalizeRingPosSNorm,
  optionBFaunaWindowPairCount,
  sNormToTileCoords,
} from './calls.ts';
import type { FaunaRenderBatch, FaunaSpeciesRenderSpec } from './render-bridge.ts';

/** Legacy `setBatchPacked` wire version (`42 B/creature`, flat orientation fallback). */
export const FAUNA_BRIDGE_VERSION_V1 = 1 as const;

/** Sloped `setBatchPacked` wire version (v1 prefix + 4-byte-aligned trailing `(groundSlopeS, groundSlopeU)`). */
export const FAUNA_BRIDGE_VERSION_V2 = 2 as const;

/** Current highest fauna render-bridge wire version. */
export const FAUNA_BRIDGE_VERSION = FAUNA_BRIDGE_VERSION_V2;

/** Supported `setBatchPacked` wire versions. */
export type FaunaBridgeVersion = typeof FAUNA_BRIDGE_VERSION_V1 | typeof FAUNA_BRIDGE_VERSION_V2;

/** Radial bound on local terrain slope magnitude `hypot(dh/ds, dh/du)` (`1.0` = `45°`). */
export const FAUNA_MAX_GROUND_SLOPE = 1.0;

const MAX_FAUNA_RING_KEY_CHARS = 256;
export const MAX_FAUNA_BATCH_COUNT = 8_192;

const V1_BYTES_PER_CREATURE = 42;
const MAX_SLOPE_SQ = FAUNA_MAX_GROUND_SLOPE * FAUNA_MAX_GROUND_SLOPE;

/** True for land-bound terrestrial plans whose mesh and contact shadow follow local terrain slope. */
function isTerrestrialFaunaBodyPlan(bodyPlan: FaunaBodyPlan): boolean {
  return bodyPlan === 'grazer' || bodyPlan === 'burrower' || bodyPlan === 'construct';
}

export function isValidFaunaRingKey(raw: unknown): raw is RingKey {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_FAUNA_RING_KEY_CHARS;
}

/**
 * Sanitizes one `(dh/ds, dh/du)` gradient entry in place: nonfinite inputs fall back to `(0, 0)`
 * and oversized gradients are radially clamped to `FAUNA_MAX_GROUND_SLOPE`.
 */
function writeSanitizedGroundSlope(
  outS: Float32Array,
  outU: Float32Array,
  idx: number,
  rawS: number,
  rawU: number,
): void {
  if (!Number.isFinite(rawS) || !Number.isFinite(rawU)) {
    outS[idx] = 0;
    outU[idx] = 0;
    return;
  }
  let gs = rawS;
  let gu = rawU;
  const magSq = gs * gs + gu * gu;
  if (magSq > MAX_SLOPE_SQ) {
    const scale = FAUNA_MAX_GROUND_SLOPE / Math.sqrt(magSq);
    gs *= scale;
    gu *= scale;
  }
  const fS = Math.fround(gs);
  const fU = Math.fround(gu);
  outS[idx] = fS === 0 ? 0 : fS;
  outU[idx] = fU === 0 ? 0 : fU;
}

/** Byte offset of the 4-byte-aligned trailing v2 slope section for `count` creatures. */
export function faunaBridgeV2SlopeOffset(count: number): number {
  return (count * V1_BYTES_PER_CREATURE + 3) & ~3;
}

/** Minimum byte length required for a valid packed buffer of `count` creatures at `version`. */
export function faunaBridgeMinByteLength(count: number, version: FaunaBridgeVersion): number {
  if (version === FAUNA_BRIDGE_VERSION_V1) return count * V1_BYTES_PER_CREATURE;
  return faunaBridgeV2SlopeOffset(count) + count * 8;
}

/** True when `batch` carries sized `(groundSlopeS, groundSlopeU)` typed arrays for all `count` entries. */
export function batchHasGroundSlopes(batch: FaunaRenderBatch): boolean {
  const n = Math.min(MAX_FAUNA_BATCH_COUNT, Math.max(0, Math.floor(batch.count)));
  return (
    ArrayBuffer.isView(batch.groundSlopeS) &&
    ArrayBuffer.isView(batch.groundSlopeU) &&
    batch.groundSlopeS.length >= n &&
    batch.groundSlopeU.length >= n
  );
}

/**
 * Packs a validated `FaunaRenderBatch` into a single 8-byte-aligned contiguous `ArrayBuffer`
 * for zero-copy `MessagePort` transfer (`[buffer]`).
 * - Version `1` (`42 B/creature`): legacy 9-array format (omits ground slopes; flat fallback).
 * - Version `2` (`50 B/creature` + alignment): v1 prefix plus bounded terrestrial-only `(groundSlopeS, groundSlopeU)`.
 * Defaults to v2 when `batch` supplies slope arrays, or v1 when omitted to preserve legacy buffers.
 */
export function packFaunaBatchBuffer(
  batch: FaunaRenderBatch,
  version?: FaunaBridgeVersion,
): ArrayBuffer {
  const n = Math.min(MAX_FAUNA_BATCH_COUNT, Math.max(0, Math.floor(batch.count)));
  const resolvedVersion: FaunaBridgeVersion =
    version === FAUNA_BRIDGE_VERSION_V1
      ? FAUNA_BRIDGE_VERSION_V1
      : version === FAUNA_BRIDGE_VERSION_V2
        ? FAUNA_BRIDGE_VERSION_V2
        : batchHasGroundSlopes(batch)
          ? FAUNA_BRIDGE_VERSION_V2
          : FAUNA_BRIDGE_VERSION_V1;
  const minBytes = faunaBridgeMinByteLength(n, resolvedVersion);
  const byteLength = (minBytes + 7) & ~7;
  const buffer = new ArrayBuffer(byteLength);
  if (n === 0) return buffer;

  const ts0Out = new Float64Array(buffer, 0, n);
  const uOut = new Float64Array(buffer, n * 8, n);
  const sOut = new Float32Array(buffer, n * 16, n);
  const hOut = new Float32Array(buffer, n * 20, n);
  const yawOut = new Float32Array(buffer, n * 24, n);
  const velSOut = new Float32Array(buffer, n * 28, n);
  const velUOut = new Float32Array(buffer, n * 32, n);
  const gaitOut = new Float32Array(buffer, n * 36, n);
  const speciesIdOut = new Uint16Array(buffer, n * 40, n);

  if (batch.ts0 && batch.ts0.length >= n) {
    for (let i = 0; i < n; i++) ts0Out[i] = batch.ts0[i] ?? 0;
  }
  for (let i = 0; i < n; i++) {
    uOut[i] = batch.u[i] ?? 0;
    sOut[i] = batch.s[i] ?? 0;
    hOut[i] = batch.h[i] ?? 0;
    yawOut[i] = batch.yawRad[i] ?? 0;
    speciesIdOut[i] = batch.speciesId[i] ?? 0;
  }
  if (batch.velS && batch.velS.length >= n) velSOut.set(batch.velS.subarray(0, n));
  if (batch.velU && batch.velU.length >= n) velUOut.set(batch.velU.subarray(0, n));
  if (batch.gaitPhase && batch.gaitPhase.length >= n) gaitOut.set(batch.gaitPhase.subarray(0, n));

  if (resolvedVersion === FAUNA_BRIDGE_VERSION_V2) {
    const slopeBase = faunaBridgeV2SlopeOffset(n);
    const slopeSOut = new Float32Array(buffer, slopeBase, n);
    const slopeUOut = new Float32Array(buffer, slopeBase + n * 4, n);
    const srcS = batch.groundSlopeS;
    const srcU = batch.groundSlopeU;
    if (srcS && srcU && srcS.length >= n && srcU.length >= n) {
      const species = batch.species;
      for (let i = 0; i < n; i++) {
        const sp = species[speciesIdOut[i] as number];
        if (!sp || !isTerrestrialFaunaBodyPlan(sp.bodyPlan)) {
          slopeSOut[i] = 0;
          slopeUOut[i] = 0;
          continue;
        }
        writeSanitizedGroundSlope(slopeSOut, slopeUOut, i, srcS[i] as number, srcU[i] as number);
      }
    }
  }

  return buffer;
}

/**
 * Reconstructs zero-copy SoA typed-array views over a transferred packed `ArrayBuffer`.
 * - `version` omitted or `1`: decodes legacy v1 (`42 B/creature`) buffers with flat fallback.
 * - `version === 2`: validates v2 byte length and exposes sanitized terrestrial-only `(groundSlopeS, groundSlopeU)` views.
 * - Any other version fails closed (`null`).
 */
export function unpackFaunaBatchBuffer(
  rk: RingKey,
  count: number,
  buffer: ArrayBuffer,
  species: readonly FaunaSpeciesRenderSpec[],
  version?: unknown,
): FaunaRenderBatch | null {
  if (!isValidFaunaRingKey(rk)) return null;
  if (!Number.isInteger(count) || count < 0 || count > MAX_FAUNA_BATCH_COUNT) return null;
  if (!(buffer instanceof ArrayBuffer)) return null;
  if (!Array.isArray(species)) return null;

  let resolvedVersion: FaunaBridgeVersion;
  if (version === undefined || version === FAUNA_BRIDGE_VERSION_V1) {
    resolvedVersion = FAUNA_BRIDGE_VERSION_V1;
  } else if (version === FAUNA_BRIDGE_VERSION_V2) {
    resolvedVersion = FAUNA_BRIDGE_VERSION_V2;
  } else {
    return null;
  }

  if (buffer.byteLength < faunaBridgeMinByteLength(count, resolvedVersion)) return null;

  const speciesId = new Uint16Array(buffer, count * 40, count);
  const base: FaunaRenderBatch = {
    ringKey: rk,
    count,
    ts0: new Float64Array(buffer, 0, count),
    u: new Float64Array(buffer, count * 8, count),
    s: new Float32Array(buffer, count * 16, count),
    h: new Float32Array(buffer, count * 20, count),
    yawRad: new Float32Array(buffer, count * 24, count),
    velS: new Float32Array(buffer, count * 28, count),
    velU: new Float32Array(buffer, count * 32, count),
    gaitPhase: new Float32Array(buffer, count * 36, count),
    speciesId,
    species,
  };

  if (resolvedVersion === FAUNA_BRIDGE_VERSION_V1) {
    return base;
  }

  const slopeBase = faunaBridgeV2SlopeOffset(count);
  const groundSlopeS = new Float32Array(buffer, slopeBase, count);
  const groundSlopeU = new Float32Array(buffer, slopeBase + count * 4, count);
  for (let i = 0; i < count; i++) {
    const sp = species[speciesId[i] as number];
    if (!sp || !isTerrestrialFaunaBodyPlan(sp.bodyPlan)) {
      groundSlopeS[i] = 0;
      groundSlopeU[i] = 0;
      continue;
    }
    writeSanitizedGroundSlope(
      groundSlopeS,
      groundSlopeU,
      i,
      groundSlopeS[i] as number,
      groundSlopeU[i] as number,
    );
  }

  return {
    ...base,
    groundSlopeS,
    groundSlopeU,
  };
}

/**
 * Reusable zero-allocation packer copying active creatures (`0..count-1`) into standalone
 * sliced arrays safe to post across `MessagePort`.
 */
export interface FaunaBatchPacker {
  pack(
    rk: RingKey,
    count: number,
    src: {
      readonly ts0: Float64Array;
      readonly s: Float32Array;
      readonly u: Float64Array;
      readonly h: Float32Array;
      readonly yawRad: Float32Array;
      readonly velS: Float32Array;
      readonly velU: Float32Array;
      readonly gaitPhase: Float32Array;
      readonly speciesId: Uint16Array;
      readonly groundSlopeS?: Float32Array;
      readonly groundSlopeU?: Float32Array;
    },
    species: readonly FaunaSpeciesRenderSpec[],
    spec?: RingSpec | null,
  ): FaunaRenderBatch;
}

export function createFaunaBatchPacker(maxCapacity: number): FaunaBatchPacker {
  const cap =
    typeof maxCapacity === 'number' && Number.isFinite(maxCapacity) && maxCapacity > 0
      ? Math.min(MAX_FAUNA_BATCH_COUNT, Math.floor(maxCapacity))
      : 0;
  const ts0 = new Float64Array(cap);
  const s = new Float32Array(cap);
  const u = new Float64Array(cap);
  const h = new Float32Array(cap);
  const yawRad = new Float32Array(cap);
  const velS = new Float32Array(cap);
  const velU = new Float32Array(cap);
  const gaitPhase = new Float32Array(cap);
  const speciesId = new Uint16Array(cap);
  const groundSlopeS = new Float32Array(cap);
  const groundSlopeU = new Float32Array(cap);
  const tmpPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  return {
    pack(rk, count, src, species, spec): FaunaRenderBatch {
      const safeSpecies = Array.isArray(species) ? species : [];
      const requested =
        typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      const validSrc =
        src !== null &&
        typeof src === 'object' &&
        ArrayBuffer.isView(src.ts0) &&
        ArrayBuffer.isView(src.s) &&
        ArrayBuffer.isView(src.u) &&
        ArrayBuffer.isView(src.h) &&
        ArrayBuffer.isView(src.yawRad) &&
        ArrayBuffer.isView(src.velS) &&
        ArrayBuffer.isView(src.velU) &&
        ArrayBuffer.isView(src.gaitPhase) &&
        ArrayBuffer.isView(src.speciesId);
      const n = validSrc
        ? Math.min(
            requested,
            cap,
            src.ts0.length,
            src.s.length,
            src.u.length,
            src.h.length,
            src.yawRad.length,
            src.velS.length,
            src.velU.length,
            src.gaitPhase.length,
            src.speciesId.length,
          )
        : 0;
      const hasSrcSlopes =
        validSrc &&
        ArrayBuffer.isView(src.groundSlopeS) &&
        ArrayBuffer.isView(src.groundSlopeU) &&
        src.groundSlopeS.length >= n &&
        src.groundSlopeU.length >= n;
      if (n > 0) {
        ts0.set(src.ts0.subarray(0, n));
        s.set(src.s.subarray(0, n));
        u.set(src.u.subarray(0, n));
        h.set(src.h.subarray(0, n));
        yawRad.set(src.yawRad.subarray(0, n));
        velS.set(src.velS.subarray(0, n));
        velU.set(src.velU.subarray(0, n));
        gaitPhase.set(src.gaitPhase.subarray(0, n));
        speciesId.set(src.speciesId.subarray(0, n));
        if (hasSrcSlopes && src.groundSlopeS && src.groundSlopeU) {
          for (let i = 0; i < n; i++) {
            const sp = safeSpecies[speciesId[i] as number];
            if (!sp || !isTerrestrialFaunaBodyPlan(sp.bodyPlan)) {
              groundSlopeS[i] = 0;
              groundSlopeU[i] = 0;
              continue;
            }
            writeSanitizedGroundSlope(
              groundSlopeS,
              groundSlopeU,
              i,
              src.groundSlopeS[i] as number,
              src.groundSlopeU[i] as number,
            );
          }
        }
        if (spec && optionBFaunaWindowPairCount(spec) > 0) {
          for (let i = 0; i < n; i++) {
            const sp = safeSpecies[speciesId[i] as number];
            if (!sp || !isLandBoundBodyPlan(sp.bodyPlan)) continue;
            tmpPos.ts0 = ts0[i] as number;
            tmpPos.s = s[i] as number;
            const sNorm = normalizeRingPosSNorm(spec, tmpPos);
            if (isOneillOptionBFaunaWindow(spec, sNorm)) {
              const landSNorm = clampSNormToOptionBLand(spec, sNorm);
              sNormToTileCoords(spec, landSNorm, ts0, s, i);
              if (hasSrcSlopes) {
                groundSlopeS[i] = 0;
                groundSlopeU[i] = 0;
              }
            }
          }
        }
      }
      const batch: FaunaRenderBatch = {
        ringKey: rk,
        count: n,
        ts0: ts0.subarray(0, n),
        s: s.subarray(0, n),
        u: u.subarray(0, n),
        h: h.subarray(0, n),
        yawRad: yawRad.subarray(0, n),
        velS: velS.subarray(0, n),
        velU: velU.subarray(0, n),
        gaitPhase: gaitPhase.subarray(0, n),
        speciesId: speciesId.subarray(0, n),
        species: safeSpecies,
      };
      if (hasSrcSlopes) {
        return {
          ...batch,
          groundSlopeS: groundSlopeS.subarray(0, n),
          groundSlopeU: groundSlopeU.subarray(0, n),
        };
      }
      return batch;
    },
  };
}
