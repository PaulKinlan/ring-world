// Hoisted zero-alloc pure-TS frustum culling, LOD bucketing, prefix sums, and staging packer
// for `ModelPass` fallback when WebAssembly is unavailable (workerd / CSP, #6686).
import { MODEL_INSTANCE_FIELD, MODEL_INSTANCE_STRIDE, MODEL_LOD_COUNT } from '@arcward/core';

const STRIDE = MODEL_INSTANCE_STRIDE;
const LOD_COUNT = MODEL_LOD_COUNT;
const F_X = MODEL_INSTANCE_FIELD.x;
const F_Y = MODEL_INSTANCE_FIELD.y;
const F_Z = MODEL_INSTANCE_FIELD.z;
const F_YAW = MODEL_INSTANCE_FIELD.yaw;
const F_SCALE = MODEL_INSTANCE_FIELD.scale;
const F_MODEL = MODEL_INSTANCE_FIELD.modelIndex;
const F_TINT = MODEL_INSTANCE_FIELD.tintSeed;
const F_FADE = MODEL_INSTANCE_FIELD.fade;

const MAX_MODELS = 256;
const C_FADE_HIDDEN = 0;
const C_SOLID_HIDDEN = 1;
const C_SOLID_VISIBLE = 2;
const C_FADE_DOM_VISIBLE = 3;
const C_FADE_OTHER_VISIBLE = 4;
const CLASSES = 5;
const BUCKETS_PER_MODEL = LOD_COUNT * CLASSES;

const WORD_SKIP = 0x8000;
const WORD_HAS_OTHER = 0x4000;
const WORD_HAS_OTHER_VIS = 0x2000;
const WORD_VISIBLE = 0x1000;
const WORD_BUCKET_MASK = 0x0fff;

export interface ModelsCullPackTsScratch {
  domWord: Uint16Array;
  otherBucket: Uint16Array;
  weight: Float32Array;
  staging: Float32Array;
}

export function createModelsCullPackTsScratch(): ModelsCullPackTsScratch {
  return {
    domWord: new Uint16Array(0),
    otherBucket: new Uint16Array(0),
    weight: new Float32Array(0),
    staging: new Float32Array(0),
  };
}

/**
 * Pass 1 + prefix sums for pure-TS `ModelPass`: hoists camera focal/LOD constants outside the
 * `n`-instance loop, fast-paths known model radii, bitpacks `(flags | domBucket)` into a single
 * `Uint16Array`, and fills stride-scaled `bucketFill` (`* MODEL_INSTANCE_STRIDE`) for Pass 2.
 * Returns `maxModel` (`-1` when `total === 0`; `total` is at `bucketStart[(maxModel + 1) * 15]`).
 */
export function cullAndCountModelsTs(
  inst: Float32Array,
  n: number,
  scratch: ModelsCullPackTsScratch,
  counts: Uint32Array,
  bucketStart: Uint32Array,
  bucketFill: Uint32Array,
  radii: Float32Array,
  radiusKnown: Uint8Array,
  resolveMissingRadius: (mi: number) => number,
  thresholds: readonly number[],
  bandOctaves: number,
  fov: number,
  heightPx: number,
  fx: number,
  fy: number,
  fz: number,
  rx: number,
  ry: number,
  ux: number,
  uy: number,
  uz: number,
  tanX: number,
  tanY: number,
  invX: number,
  invY: number,
): number {
  if (scratch.domWord.length < n) {
    scratch.domWord = new Uint16Array(n);
    scratch.otherBucket = new Uint16Array(n);
    scratch.weight = new Float32Array(n);
    scratch.staging = new Float32Array(n * STRIDE * 2);
  }

  counts.fill(0);
  const domWord = scratch.domWord;
  const otherBucket = scratch.otherBucket;
  const weight = scratch.weight;

  const levels = Math.min(LOD_COUNT, thresholds.length + 1);
  const focal = 1 / Math.tan(0.5 * fov);
  const hasBand = bandOctaves > 0;
  const edge = hasBand ? 2 ** bandOctaves : 1;
  const invEdge = 1 / edge;
  const invTwoBand = hasBand ? 0.5 / bandOctaves : 0;
  const isThreeLevels = levels === 3;
  const t0 = thresholds[0] ?? 0;
  const t1 = thresholds[1] ?? 0;
  const t0Hi = t0 * edge;
  const t0Lo = t0 * invEdge;
  const t1Hi = t1 * edge;
  const t1Lo = t1 * invEdge;

  let maxModel = -1;

  for (let i = 0, o = 0; i < n; i++, o += STRIDE) {
    const m = inst[o + F_MODEL] as number;
    const fade = inst[o + F_FADE] as number;
    if (!(m >= 0 && m < MAX_MODELS) || !(fade > 0)) {
      domWord[i] = WORD_SKIP;
      continue;
    }
    const mi = m | 0;
    const radius = radiusKnown[mi] === 1 ? (radii[mi] as number) : resolveMissingRadius(mi);
    if (radius <= 0) {
      domWord[i] = WORD_SKIP;
      continue;
    }
    const x = inst[o + F_X] as number;
    const y = inst[o + F_Y] as number;
    const z = inst[o + F_Z] as number;
    const scale = inst[o + F_SCALE] as number;
    const r = radius * Math.max(scale, 0);
    if (!(r > 0) || !Number.isFinite(x + y + z)) {
      domWord[i] = WORD_SKIP;
      continue;
    }

    const dist = Math.sqrt(x * x + y * y + z * z);
    let lod = levels - 1;
    let other = -1;
    let otherWeight = 0;

    if (!(dist > r)) {
      lod = 0;
    } else {
      const projPx = (r / dist) * focal * heightPx;
      if (isThreeLevels) {
        if (projPx >= t0Hi) {
          lod = 0;
        } else if (hasBand && projPx > t0Lo) {
          const finer = (Math.log2(projPx / t0) + bandOctaves) * invTwoBand;
          if (finer >= 0.5) {
            lod = 0;
            other = 1;
            otherWeight = 1 - finer;
          } else {
            lod = 1;
            other = 0;
            otherWeight = finer;
          }
          if (otherWeight <= 0) other = -1;
        } else if (projPx >= t1Hi) {
          lod = 1;
        } else if (hasBand && projPx > t1Lo) {
          const finer = (Math.log2(projPx / t1) + bandOctaves) * invTwoBand;
          if (finer >= 0.5) {
            lod = 1;
            other = 2;
            otherWeight = 1 - finer;
          } else {
            lod = 2;
            other = 1;
            otherWeight = finer;
          }
          if (otherWeight <= 0) other = -1;
        }
      } else {
        for (let k = 0; k < levels - 1; k++) {
          const tk = thresholds[k] as number;
          if (projPx >= tk * edge) {
            lod = k;
            break;
          }
          if (hasBand && projPx > tk * invEdge) {
            const finer = (Math.log2(projPx / tk) + bandOctaves) * invTwoBand;
            if (finer >= 0.5) {
              lod = k;
              other = k + 1;
              otherWeight = 1 - finer;
            } else {
              lod = k + 1;
              other = k;
              otherWeight = finer;
            }
            if (otherWeight <= 0) other = -1;
            break;
          }
        }
      }
    }

    const d = x * fx + y * fy + z * fz;
    const cx = x * rx + y * ry;
    const cu = x * ux + y * uy + z * uz;
    const visible =
      d > -r && (Math.abs(cx) - tanX * d) * invX < r && (Math.abs(cu) - tanY * d) * invY < r;

    const hasOther = other >= 0;
    const fading = hasOther || fade < 1;
    const base = mi * BUCKETS_PER_MODEL;
    const domClass = fading
      ? visible
        ? C_FADE_DOM_VISIBLE
        : C_FADE_HIDDEN
      : visible
        ? C_SOLID_VISIBLE
        : C_SOLID_HIDDEN;
    const domB = base + lod * CLASSES + domClass;
    counts[domB] = (counts[domB] as number) + 1;

    let word = visible ? domB | WORD_VISIBLE : domB;
    if (hasOther) {
      word |= WORD_HAS_OTHER;
      weight[i] = otherWeight;
      if (visible) {
        const otherB = base + other * CLASSES + C_FADE_OTHER_VISIBLE;
        counts[otherB] = (counts[otherB] as number) + 1;
        otherBucket[i] = otherB;
        word |= WORD_HAS_OTHER_VIS;
      }
    }
    domWord[i] = word;
    if (mi > maxModel) maxModel = mi;
  }

  if (maxModel < 0) {
    bucketStart[0] = 0;
    return -1;
  }

  const buckets = (maxModel + 1) * BUCKETS_PER_MODEL;
  let total = 0;
  for (let b = 0; b < buckets; b++) {
    bucketStart[b] = total;
    bucketFill[b] = total * STRIDE;
    total += counts[b] as number;
  }
  bucketStart[buckets] = total;
  return maxModel;
}

/**
 * Pass 2 for pure-TS `ModelPass`: packs each visible & shadow-caster copy directly into its
 * pre-indexed `staging` slot using `MODEL_INSTANCE_STRIDE`-scaled `bucketFill` cursors.
 */
export function packModelsEntriesTs(
  inst: Float32Array,
  n: number,
  scratch: ModelsCullPackTsScratch,
  bucketFill: Uint32Array,
): number {
  const domWord = scratch.domWord;
  const otherBucket = scratch.otherBucket;
  const weight = scratch.weight;
  const out = scratch.staging;
  let visibleEntries = 0;

  for (let i = 0, o = 0; i < n; i++, o += STRIDE) {
    const word = domWord[i] as number;
    if ((word & WORD_SKIP) !== 0) continue;

    const x = inst[o + F_X] as number;
    const y = inst[o + F_Y] as number;
    const z = inst[o + F_Z] as number;
    const yaw = inst[o + F_YAW] as number;
    const scale = inst[o + F_SCALE] as number;
    const fade = inst[o + F_FADE] as number;
    const tintSeed = inst[o + F_TINT] as number;

    const f = fade >= 1 ? 1 : Math.max(fade, 0);
    const owRaw = (word & WORD_HAS_OTHER) !== 0 ? (weight[i] as number) : 0;
    const w = owRaw > 0 ? Math.min(owRaw, 0.5) : 0;

    const domB = word & WORD_BUCKET_MASK;
    const at = bucketFill[domB] as number;
    bucketFill[domB] = at + STRIDE;
    out[at] = x;
    out[at + 1] = y;
    out[at + 2] = z;
    out[at + 3] = yaw;
    out[at + 4] = scale;
    out[at + 5] = w;
    out[at + 6] = tintSeed;
    out[at + 7] = w + (1 - w) * f;
    if ((word & WORD_VISIBLE) !== 0) {
      visibleEntries++;
    }

    if ((word & WORD_HAS_OTHER_VIS) !== 0) {
      const ob = otherBucket[i] as number;
      const at2 = bucketFill[ob] as number;
      bucketFill[ob] = at2 + STRIDE;
      out[at2] = x;
      out[at2 + 1] = y;
      out[at2 + 2] = z;
      out[at2 + 3] = yaw;
      out[at2 + 4] = scale;
      out[at2 + 5] = 0;
      out[at2 + 6] = tintSeed;
      out[at2 + 7] = w * f;
      visibleEntries++;
    }
  }

  return visibleEntries;
}
