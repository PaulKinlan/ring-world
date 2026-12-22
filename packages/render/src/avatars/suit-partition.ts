// Zero-alloc 120 m Explorer LOD partitioner, base64/BC5-RGBA8 relief decoders,
// and dirty F32 buffer helper for `ExplorerAvatarsPass` (`packages/render/src/avatars/`).
import {
  AVATAR_3D_MAX_DIST_M,
  AVATAR_INSTANCE_FLOATS,
  AVATAR_MAX_COUNT,
  AVATAR_MAX_INSTANCES,
  AVATAR_PULSE_HZ,
  AVATAR_UNIFORM_FLOATS,
  type AvatarRenderInput,
} from './avatars.ts';
import { GestureEase } from './gesture.ts';

export { AVATAR_3D_MAX_DIST_M } from './avatars.ts';

const AVATAR_3D_FADE_START_M = 112;
export const AVATAR_LOD_MAX_DISTANCES_M = [60, 95, 120] as const;
export const AVATAR_SUIT_STORAGE_FLOATS = AVATAR_MAX_COUNT * AVATAR_INSTANCE_FLOATS;
export const AVATAR_SUIT_STORAGE_BYTES = AVATAR_SUIT_STORAGE_FLOATS * 4;

/** Uploads `floats` from `src` to `buf` only when values differ from `cache`. */
export function writeDirtyF32(
  device: GPUDevice,
  buf: GPUBuffer,
  src: Float32Array,
  cache: Float32Array,
  floats: number,
  forceAll: boolean,
): number {
  if (floats <= 0) return 0;
  let dirty = forceAll;
  if (!dirty) {
    for (let i = 0; i < floats; i++) {
      if (src[i] !== cache[i]) {
        dirty = true;
        break;
      }
    }
  }
  if (!dirty) return 0;
  const bytes = floats * 4;
  device.queue.writeBuffer(buf, 0, src.buffer, src.byteOffset, bytes);
  cache.set(src.subarray(0, floats), 0);
  return bytes;
}

/** Decodes base64 text into a tight `Uint8Array<ArrayBuffer>` in browser or Node. */
export function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer === 'function') {
    const buf = Buffer.from(b64, 'base64');
    const out = new Uint8Array(buf.byteLength);
    out.set(buf);
    return out;
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeBc4Block(src: Uint8Array, off: number, out16: Uint8Array): void {
  const e0 = src[off] ?? 0;
  const e1 = src[off + 1] ?? 0;
  let bits = 0n;
  for (let i = 0; i < 6; i++) {
    bits |= BigInt(src[off + 2 + i] ?? 0) << BigInt(i * 8);
  }
  for (let p = 0; p < 16; p++) {
    const code = Number((bits >> BigInt(p * 3)) & 7n);
    let val = 0;
    if (code === 0) val = e0;
    else if (code === 1) val = e1;
    else if (e0 > e1) val = Math.round(((8 - code) * e0 + (code - 1) * e1) / 7);
    else if (code === 6) val = 0;
    else if (code === 7) val = 255;
    else val = Math.round(((6 - code) * e0 + (code - 1) * e1) / 5);
    out16[p] = val;
  }
}

/** Pure-TS `bc5-rg-unorm` -> `rgba8unorm` block decoder for adapters without BC5 compression. */
export function decodeBc5ToRgba8(
  bc5Bytes: Uint8Array,
  width: number,
  height: number,
  isNormal: boolean,
): Uint8Array<ArrayBuffer> {
  const rgba = new Uint8Array(width * height * 4);
  const blocksW = Math.max(1, Math.ceil(width / 4));
  const blocksH = Math.max(1, Math.ceil(height / 4));
  const rBlock = new Uint8Array(16);
  const gBlock = new Uint8Array(16);

  for (let by = 0; by < blocksH; by++) {
    for (let bx = 0; bx < blocksW; bx++) {
      const bOff = (by * blocksW + bx) * 16;
      decodeBc4Block(bc5Bytes, bOff, rBlock);
      decodeBc4Block(bc5Bytes, bOff + 8, gBlock);
      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= height) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= width) continue;
          const idx = py * 4 + px;
          const r = rBlock[idx] ?? 128;
          const g = gBlock[idx] ?? 128;
          let b = 0;
          if (isNormal) {
            const nx = (r / 255) * 2 - 1;
            const ny = (g / 255) * 2 - 1;
            b = Math.round((Math.sqrt(Math.max(0.0025, 1 - nx * nx - ny * ny)) * 0.5 + 0.5) * 255);
          }
          const dst = (y * width + x) * 4;
          rgba[dst] = r;
          rgba[dst + 1] = g;
          rgba[dst + 2] = b;
          rgba[dst + 3] = 255;
        }
      }
    }
  }
  return rgba;
}

export interface ExplorerPartitionScratch {
  readonly lodBuckets: [Float32Array, Float32Array, Float32Array];
  readonly lodCounts: [number, number, number];
  readonly suitUniforms: Float32Array;
  readonly suitStorage: Float32Array;
  readonly billboardStorage: Float32Array;
  readonly gestures: GestureEase;
}

export interface ExplorerPartitionResult {
  readonly suitInstances: number;
  readonly lodStarts: readonly [number, number, number];
  readonly lodCounts: readonly [number, number, number];
  readonly billboardInstances: number;
}

export function createExplorerPartitionScratch(): ExplorerPartitionScratch {
  return {
    lodBuckets: [
      new Float32Array(AVATAR_SUIT_STORAGE_FLOATS),
      new Float32Array(AVATAR_SUIT_STORAGE_FLOATS),
      new Float32Array(AVATAR_SUIT_STORAGE_FLOATS),
    ],
    lodCounts: [0, 0, 0],
    suitUniforms: new Float32Array(AVATAR_UNIFORM_FLOATS),
    suitStorage: new Float32Array(AVATAR_SUIT_STORAGE_FLOATS),
    billboardStorage: new Float32Array(AVATAR_MAX_INSTANCES * AVATAR_INSTANCE_FLOATS),
    gestures: new GestureEase(),
  };
}

/**
 * Splits packed avatar instances into `<= 120 m` 3D Explorer LOD buckets (`0..60 / 60..95 / 95..120 m`)
 * and `> 120 m` + non-explorer (`flycycle`, `ship`, `agent-emblem`) billboard instances without allocating.
 */
export function partitionExplorerInstances(
  srcStorage: Float32Array,
  srcInstances: number,
  avatars: readonly AvatarRenderInput[],
  viewH: number,
  ringRadiusM: number,
  timeS: number,
  reducedMotion: boolean,
  hideAgents: boolean,
  scratch: ExplorerPartitionScratch,
): ExplorerPartitionResult {
  const buckets = scratch.lodBuckets;
  const counts = scratch.lodCounts;
  counts[0] = 0;
  counts[1] = 0;
  counts[2] = 0;
  let bbCount = 0;
  scratch.gestures.begin(timeS);

  for (let i = 0; i < srcInstances; i++) {
    const sOff = i * AVATAR_INSTANCE_FLOATS;
    const mode = srcStorage[sOff + 8] ?? 0;
    const ds = srcStorage[sOff + 0] ?? 0;
    const du = srcStorage[sOff + 1] ?? 0;
    const h = srcStorage[sOff + 2] ?? 0;
    const distM = Math.hypot(ds, du, h - viewH);

    if (mode < 0.5 && distM <= AVATAR_3D_MAX_DIST_M) {
      const lod =
        distM <= AVATAR_LOD_MAX_DISTANCES_M[0] ? 0 : distM <= AVATAR_LOD_MAX_DISTANCES_M[1] ? 1 : 2;
      const c = counts[lod] ?? 0;
      if (c < AVATAR_MAX_COUNT) {
        const dOff = c * AVATAR_INSTANCE_FLOATS;
        const dst = buckets[lod] as Float32Array;
        const avatarIdx = Math.round(srcStorage[sOff + 11] ?? 0);
        const avatar = avatars[avatarIdx];
        const rawVelH = avatar?.velH ?? 0;
        const velH = Number.isFinite(rawVelH) ? rawVelH : 0;
        const fade3d =
          distM <= AVATAR_3D_FADE_START_M
            ? 1
            : Math.max(
                0,
                Math.min(
                  1,
                  (AVATAR_3D_MAX_DIST_M - distM) / (AVATAR_3D_MAX_DIST_M - AVATAR_3D_FADE_START_M),
                ),
              );
        dst[dOff + 0] = ds;
        dst[dOff + 1] = du;
        dst[dOff + 2] = h;
        dst[dOff + 3] = srcStorage[sOff + 3] ?? 1.85;
        dst[dOff + 4] = srcStorage[sOff + 4] ?? 0;
        dst[dOff + 5] = srcStorage[sOff + 5] ?? 0;
        dst[dOff + 6] = srcStorage[sOff + 6] ?? 0;
        dst[dOff + 7] = srcStorage[sOff + 7] ?? 0.5;
        dst[dOff + 8] = velH;
        dst[dOff + 9] = scratch.gestures.next(
          avatar?.id ?? '',
          (srcStorage[sOff + 9] ?? 0) > 0.5,
          avatar?.gesture,
          reducedMotion,
        );
        dst[dOff + 10] = fade3d;
        dst[dOff + 11] = srcStorage[sOff + 11] ?? 0;
        counts[lod] = c + 1;

        if (fade3d < 0.99 && bbCount < AVATAR_MAX_INSTANCES) {
          const bOff = bbCount * AVATAR_INSTANCE_FLOATS;
          scratch.billboardStorage.set(
            srcStorage.subarray(sOff, sOff + AVATAR_INSTANCE_FLOATS),
            bOff,
          );
          scratch.billboardStorage[bOff + 10] = (srcStorage[sOff + 10] ?? 1) * (1 - fade3d);
          bbCount++;
        }
        continue;
      }
    }

    if (bbCount < AVATAR_MAX_INSTANCES) {
      const bOff = bbCount * AVATAR_INSTANCE_FLOATS;
      scratch.billboardStorage.set(srcStorage.subarray(sOff, sOff + AVATAR_INSTANCE_FLOATS), bOff);
      bbCount++;
    }
  }

  let suitInstances = 0;
  const starts: [number, number, number] = [0, 0, 0];
  for (let lvl = 0; lvl < 3; lvl++) {
    starts[lvl] = suitInstances;
    const c = counts[lvl] ?? 0;
    if (c > 0) {
      const len = c * AVATAR_INSTANCE_FLOATS;
      scratch.suitStorage.set(
        (buckets[lvl] as Float32Array).subarray(0, len),
        suitInstances * AVATAR_INSTANCE_FLOATS,
      );
      suitInstances += c;
    }
  }

  const su = scratch.suitUniforms;
  su[0] = suitInstances;
  su[1] = reducedMotion ? 0 : Number.isFinite(timeS) ? timeS : 0;
  su[2] = reducedMotion ? 1 : 0;
  su[3] = reducedMotion ? 0 : AVATAR_PULSE_HZ;
  su[4] = ringRadiusM;
  su[5] = viewH;
  su[6] = hideAgents ? 1 : 0;
  su[7] = 1;
  su[8] = 1;
  su[9] = 0;
  su[10] = 0;
  su[11] = 0;

  return {
    suitInstances,
    lodStarts: starts,
    lodCounts: [counts[0] ?? 0, counts[1] ?? 0, counts[2] ?? 0],
    billboardInstances: bbCount,
  };
}
