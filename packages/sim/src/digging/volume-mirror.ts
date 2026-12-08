// Temporary local mirror of `@arcward/worldgen`'s sparse editable volume contract
// (`docs/tasks/m2-digging-volume.md`, issue #515 / PR #509) so `sim-digging` (#529) can
// build and test in parallel while #515 finishes.
//
// Delete this file and swap imports in `packages/sim/src/digging/**` to `@arcward/worldgen`
// as soon as #515 merges to `main`.
import {
  type CapsuleHit,
  deltaPosS,
  floorMod,
  type Ground,
  type MaterialId,
  normalisePos,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import {
  groundFor,
  heightAt,
  materialAt,
  type RaycastHit,
  type RingContext,
  raycastGround,
} from '@arcward/worldgen';

export const VOLUME_CHUNK_VOXELS = 16;
export const VOLUME_VOXEL_M = 1;
export const VOLUME_BAND_M = 2;
export const VOLUME_MATERIAL_INHERIT = 0xff;
export const VOLUME_CHUNK_FORMAT_VERSION = 1;

const CHUNK_CELLS = VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
const HEADER_BYTES = 20;
const CHUNK_EXTENT_M = VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M;
const CHUNKS_PER_TILE0 = TILE_BASE_M / CHUNK_EXTENT_M; // 4

export interface VolumeChunkKey {
  readonly cs: number;
  readonly cu: number;
  readonly ch: number;
}

export interface VolumeSample {
  densityM: number;
  material: MaterialId;
}

export type VolumeBrushOp =
  | {
      readonly kind: 'dig';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly strength?: number;
    }
  | {
      readonly kind: 'fill';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly material: MaterialId;
      readonly strength?: number;
    }
  | {
      readonly kind: 'flatten';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly targetHM: number;
      readonly strength?: number;
    }
  | {
      readonly kind: 'smooth';
      readonly centre: RingPos;
      readonly radiusM: number;
      readonly strength?: number;
    };

export interface VolumeEditResult {
  readonly touched: readonly VolumeChunkKey[];
  readonly hitFoundation: boolean;
  readonly clampedVoxels: number;
}

export interface VolumeStore {
  readonly editedChunkCount: number;
  readonly byteLength: number;
  hasChunk(key: VolumeChunkKey): boolean;
  listEditedChunks(): VolumeChunkKey[];
  applyBrush(op: VolumeBrushOp): VolumeEditResult;
  deleteChunk(key: VolumeChunkKey): boolean;
  clear(): void;
  packChunk(key: VolumeChunkKey): ArrayBuffer;
  unpackChunk(buf: ArrayBuffer): VolumeChunkKey;
}

export function chunkKeyString(key: VolumeChunkKey): string {
  return `${key.cs},${key.cu},${key.ch}`;
}

export function quantiseSdf(densityM: number): number {
  if (!Number.isFinite(densityM)) return 0;
  const clamped = Math.max(-VOLUME_BAND_M, Math.min(VOLUME_BAND_M, densityM));
  const q = Math.round((clamped / VOLUME_BAND_M) * 127);
  return q === 0 ? 0 : Math.max(-127, Math.min(127, q));
}

export function dequantiseSdf(q: number): number {
  return (Math.max(-127, Math.min(127, q)) / 127) * VOLUME_BAND_M;
}

function chunksAround(ctx: RingContext): number {
  return ctx.tilesAround0 * CHUNKS_PER_TILE0;
}

export function chunkKeyAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
): VolumeChunkKey {
  const carry = Math.floor(s / TILE_BASE_M);
  const sRem = s - carry * TILE_BASE_M;
  const subS = Math.floor(sRem / CHUNK_EXTENT_M);
  const rawCs = (ts0 + carry) * CHUNKS_PER_TILE0 + subS;
  return {
    cs: floorMod(rawCs, chunksAround(ctx)),
    cu: Math.floor(u / CHUNK_EXTENT_M),
    ch: Math.floor(h / CHUNK_EXTENT_M),
  };
}

/** Deterministic sculpted foundation elevation matching design 10's envelope (always <= groundH). */
export function foundationHeightAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  const groundH = heightAt(ctx, ts0, s, u);
  if (ctx.foundationBandM > 0 && groundH <= ctx.foundationBandM) return groundH;
  const depthM =
    groundH <= ctx.waterLevelM
      ? 8
      : Math.min(1500, 60 + Math.max(0, groundH - ctx.waterLevelM) * 0.45);
  return groundH - depthM;
}

function solidSurfaceMaterial(ctx: RingContext, ts0: number, s: number, u: number): MaterialId {
  const mat = materialAt(ctx, ts0, s, u);
  return mat === ctx.materialIds.water ? ctx.materialIds.sand : mat;
}

export function subsurfaceMaterialAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  h: number,
  groundH?: number,
  foundationH?: number,
): MaterialId {
  const gH = groundH ?? heightAt(ctx, ts0, s, u);
  const fH = foundationH ?? foundationHeightAt(ctx, ts0, s, u);
  if (h <= fH + 0.5) return ctx.materialIds.foundation;
  if (h >= gH - 2) return solidSurfaceMaterial(ctx, ts0, s, u);
  return ctx.materialIds.rock;
}

function voxelCoordsToRing(ctx: RingContext, cs: number, ls: number): { ts0: number; s: number } {
  const totalS = cs * CHUNK_EXTENT_M + ls * VOLUME_VOXEL_M;
  const carry = Math.floor(totalS / TILE_BASE_M);
  const ts0 = floorMod(carry, ctx.tilesAround0);
  const s = totalS - carry * TILE_BASE_M;
  return { ts0, s };
}

interface StoredChunk {
  key: VolumeChunkKey;
  sdf: Int8Array;
  material: Uint8Array | null;
}

interface ColumnCache {
  groundH: Float64Array;
  foundationH: Float64Array;
}

function buildColumnCache(ctx: RingContext, cs: number, cu: number): ColumnCache {
  const n = VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
  const groundH = new Float64Array(n);
  const foundationH = new Float64Array(n);
  for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
    const u = cu * CHUNK_EXTENT_M + lu * VOLUME_VOXEL_M;
    for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
      const { ts0, s } = voxelCoordsToRing(ctx, cs, ls);
      const idx = lu * VOLUME_CHUNK_VOXELS + ls;
      const gH = heightAt(ctx, ts0, s, u);
      groundH[idx] = gH;
      foundationH[idx] = foundationHeightAt(ctx, ts0, s, u);
    }
  }
  return { groundH, foundationH };
}

function initChunkSdf(ch: number, cols: ColumnCache): Int8Array {
  const sdf = new Int8Array(CHUNK_CELLS);
  const baseH = ch * CHUNK_EXTENT_M;
  for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
    const h = baseH + lh * VOLUME_VOXEL_M;
    const hOff = lh * VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
    for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
      const uOff = lu * VOLUME_CHUNK_VOXELS;
      for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
        const gH = cols.groundH[uOff + ls] as number;
        sdf[hOff + uOff + ls] = quantiseSdf(gH - h);
      }
    }
  }
  return sdf;
}

function chunkMatchesBase(ch: number, chunk: StoredChunk, cols: ColumnCache): boolean {
  if (chunk.material) {
    for (let i = 0; i < CHUNK_CELLS; i++) {
      if (chunk.material[i] !== VOLUME_MATERIAL_INHERIT) return false;
    }
  }
  const baseH = ch * CHUNK_EXTENT_M;
  for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
    const h = baseH + lh * VOLUME_VOXEL_M;
    const hOff = lh * VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
    for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
      const uOff = lu * VOLUME_CHUNK_VOXELS;
      for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
        const gH = cols.groundH[uOff + ls] as number;
        if (chunk.sdf[hOff + uOff + ls] !== quantiseSdf(gH - h)) return false;
      }
    }
  }
  return true;
}

interface InternalVolumeStore extends VolumeStore {
  readonly _chunks: Map<string, StoredChunk>;
  readonly _columns: Map<string, Set<number>>;
  readonly _getColumnCache: (cs: number, cu: number) => ColumnCache;
}

function columnKey(cs: number, cu: number): string {
  return `${cs},${cu}`;
}

export function createVolumeStore(ctx: RingContext): VolumeStore {
  const chunks = new Map<string, StoredChunk>();
  const columns = new Map<string, Set<number>>();
  const colCaches = new Map<string, ColumnCache>();
  const nCs = chunksAround(ctx);
  let totalBytes = 0;

  function getColumnCache(cs: number, cu: number): ColumnCache {
    const ck = columnKey(cs, cu);
    let c = colCaches.get(ck);
    if (!c) {
      if (colCaches.size >= 64) {
        const oldest = colCaches.keys().next().value;
        if (oldest !== undefined) colCaches.delete(oldest);
      }
      c = buildColumnCache(ctx, cs, cu);
      colCaches.set(ck, c);
    }
    return c;
  }

  function addColumnIndex(key: VolumeChunkKey): void {
    const ck = columnKey(key.cs, key.cu);
    let set = columns.get(ck);
    if (!set) {
      set = new Set();
      columns.set(ck, set);
    }
    set.add(key.ch);
  }

  function removeColumnIndex(key: VolumeChunkKey): void {
    const ck = columnKey(key.cs, key.cu);
    const set = columns.get(ck);
    if (!set) return;
    set.delete(key.ch);
    if (set.size === 0) columns.delete(ck);
  }

  function removeChunk(kStr: string): boolean {
    const existing = chunks.get(kStr);
    if (!existing) return false;
    totalBytes -= existing.sdf.byteLength + (existing.material ? existing.material.byteLength : 0);
    chunks.delete(kStr);
    removeColumnIndex(existing.key);
    return true;
  }

  function putChunk(chunk: StoredChunk): void {
    const kStr = chunkKeyString(chunk.key);
    removeChunk(kStr);
    chunks.set(kStr, chunk);
    totalBytes += chunk.sdf.byteLength + (chunk.material ? chunk.material.byteLength : 0);
    addColumnIndex(chunk.key);
  }

  const store: InternalVolumeStore = {
    _chunks: chunks,
    _columns: columns,
    _getColumnCache: getColumnCache,
    get editedChunkCount(): number {
      return chunks.size;
    },
    get byteLength(): number {
      return totalBytes;
    },
    hasChunk(key: VolumeChunkKey): boolean {
      const norm: VolumeChunkKey = { cs: floorMod(key.cs, nCs), cu: key.cu, ch: key.ch };
      return chunks.has(chunkKeyString(norm));
    },
    listEditedChunks(): VolumeChunkKey[] {
      const list: VolumeChunkKey[] = [];
      for (const c of chunks.values()) list.push({ ...c.key });
      list.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
      return list;
    },
    deleteChunk(key: VolumeChunkKey): boolean {
      const norm: VolumeChunkKey = { cs: floorMod(key.cs, nCs), cu: key.cu, ch: key.ch };
      return removeChunk(chunkKeyString(norm));
    },
    clear(): void {
      chunks.clear();
      columns.clear();
      totalBytes = 0;
    },
    applyBrush(op: VolumeBrushOp): VolumeEditResult {
      const { centre, radiusM } = op;
      if (
        !Number.isFinite(centre.ts0) ||
        !Number.isFinite(centre.s) ||
        !Number.isFinite(centre.u) ||
        !Number.isFinite(centre.h) ||
        !Number.isFinite(radiusM) ||
        radiusM <= 0
      ) {
        return { touched: [], hitFoundation: false, clampedVoxels: 0 };
      }
      if (op.kind === 'flatten' && !Number.isFinite(op.targetHM)) {
        return { touched: [], hitFoundation: false, clampedVoxels: 0 };
      }
      const strength = Math.max(0, Math.min(1, op.strength ?? 1));
      if (strength <= 0) {
        return { touched: [], hitFoundation: false, clampedVoxels: 0 };
      }

      const normCentre = normalisePos(centre, ctx.spec.circumferenceM);
      const reach = radiusM + VOLUME_BAND_M;
      const cKey = chunkKeyAt(ctx, normCentre.ts0, normCentre.s, normCentre.u, normCentre.h);
      const span = Math.ceil(reach / CHUNK_EXTENT_M) + 1;

      const fillMat =
        op.kind === 'fill'
          ? op.material === ctx.materialIds.foundation
            ? ctx.materialIds.rock
            : op.material
          : VOLUME_MATERIAL_INHERIT;

      const touched: VolumeChunkKey[] = [];
      let hitFoundation = false;
      let clampedVoxels = 0;

      const vPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
      const chunkMidPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
      const maxChunkCenterDs = reach + CHUNK_EXTENT_M * 0.5 + 1;

      for (let dcs = -span; dcs <= span; dcs++) {
        const cs = floorMod(cKey.cs + dcs, nCs);
        const midS = voxelCoordsToRing(ctx, cs, VOLUME_CHUNK_VOXELS >> 1);
        chunkMidPos.ts0 = midS.ts0;
        chunkMidPos.s = midS.s;
        if (
          Math.abs(deltaPosS(normCentre, chunkMidPos, ctx.spec.circumferenceM)) > maxChunkCenterDs
        ) {
          continue;
        }
        for (let dcu = -span; dcu <= span; dcu++) {
          const cu = cKey.cu + dcu;
          const uMin = cu * CHUNK_EXTENT_M;
          const uMax = uMin + CHUNK_EXTENT_M;
          if (normCentre.u + reach < uMin || normCentre.u - reach > uMax) continue;

          for (let dch = -span; dch <= span; dch++) {
            const ch = cKey.ch + dch;
            const hMin = ch * CHUNK_EXTENT_M;
            const hMax = hMin + CHUNK_EXTENT_M;
            if (normCentre.h + reach < hMin || normCentre.h - reach > hMax) continue;

            const key: VolumeChunkKey = { cs, cu, ch };
            const kStr = chunkKeyString(key);
            const cols = getColumnCache(cs, cu);
            const existing = chunks.get(kStr);
            const sdf = existing ? existing.sdf : initChunkSdf(ch, cols);
            let mat = existing ? existing.material : null;
            let modified = false;

            const prevSdf = op.kind === 'smooth' ? new Int8Array(sdf) : null;

            for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
              const vh = hMin + lh * VOLUME_VOXEL_M;
              const dh = vh - normCentre.h;
              if (Math.abs(dh) > reach) continue;
              const hOff = lh * VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;

              for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
                const vu = uMin + lu * VOLUME_VOXEL_M;
                const du = vu - normCentre.u;
                if (du * du + dh * dh > reach * reach) continue;
                const uOff = lu * VOLUME_CHUNK_VOXELS;

                for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
                  const rs = voxelCoordsToRing(ctx, cs, ls);
                  vPos.ts0 = rs.ts0;
                  vPos.s = rs.s;
                  vPos.u = vu;
                  vPos.h = vh;
                  const ds = deltaPosS(normCentre, vPos, ctx.spec.circumferenceM);
                  const dist = Math.sqrt(ds * ds + du * du + dh * dh);
                  if (dist > reach) continue;

                  const idx = hOff + uOff + ls;
                  const curD = dequantiseSdf(sdf[idx] as number);
                  const fH = cols.foundationH[uOff + ls] as number;
                  const foundMinD = fH - vh;
                  let nextD = curD;

                  if (op.kind === 'dig') {
                    const targetD = dist - radiusM;
                    if (targetD < curD) {
                      nextD = curD + (targetD - curD) * strength;
                    }
                  } else if (op.kind === 'fill') {
                    const targetD = radiusM - dist;
                    if (targetD > curD) {
                      nextD = curD + (targetD - curD) * strength;
                    }
                  } else if (op.kind === 'flatten') {
                    if (dist <= radiusM) {
                      const falloff = 1 - dist / radiusM;
                      const targetD = op.targetHM - vh;
                      nextD = curD + (targetD - curD) * strength * falloff;
                    }
                  } else {
                    if (dist <= radiusM && prevSdf) {
                      const falloff = 1 - dist / radiusM;
                      let acc = dequantiseSdf(prevSdf[idx] as number) * 2;
                      let w = 2;
                      if (ls > 0) {
                        acc += dequantiseSdf(prevSdf[idx - 1] as number);
                        w++;
                      }
                      if (ls + 1 < VOLUME_CHUNK_VOXELS) {
                        acc += dequantiseSdf(prevSdf[idx + 1] as number);
                        w++;
                      }
                      if (lu > 0) {
                        acc += dequantiseSdf(prevSdf[idx - VOLUME_CHUNK_VOXELS] as number);
                        w++;
                      }
                      if (lu + 1 < VOLUME_CHUNK_VOXELS) {
                        acc += dequantiseSdf(prevSdf[idx + VOLUME_CHUNK_VOXELS] as number);
                        w++;
                      }
                      if (lh > 0) {
                        acc += dequantiseSdf(prevSdf[idx - 256] as number);
                        w++;
                      }
                      if (lh + 1 < VOLUME_CHUNK_VOXELS) {
                        acc += dequantiseSdf(prevSdf[idx + 256] as number);
                        w++;
                      }
                      const avg = acc / w;
                      nextD = curD + (avg - curD) * strength * falloff;
                    }
                  }

                  const minQ = quantiseSdf(foundMinD);
                  let nextQ = quantiseSdf(nextD);
                  if (vh <= fH + VOLUME_BAND_M && nextQ < minQ) {
                    nextQ = minQ;
                    hitFoundation = true;
                    clampedVoxels++;
                  }

                  if (nextQ !== sdf[idx]) {
                    sdf[idx] = nextQ;
                    modified = true;
                  }

                  if (op.kind === 'fill' && dist <= radiusM && nextQ >= 0) {
                    if (fillMat !== VOLUME_MATERIAL_INHERIT) {
                      if (!mat) {
                        mat = new Uint8Array(CHUNK_CELLS);
                        mat.fill(VOLUME_MATERIAL_INHERIT);
                        if (existing) {
                          existing.material = mat;
                          totalBytes += mat.byteLength;
                        }
                      }
                      if (mat[idx] !== fillMat) {
                        mat[idx] = fillMat;
                        modified = true;
                      }
                    }
                  }
                }
              }
            }

            if (modified) {
              const candidate: StoredChunk = existing ?? { key, sdf, material: mat };
              if (chunkMatchesBase(ch, candidate, cols)) {
                if (existing) removeChunk(kStr);
              } else if (!existing) {
                putChunk(candidate);
              }
              touched.push(key);
            }
          }
        }
      }

      touched.sort((a, b) => a.cs - b.cs || a.cu - b.cu || a.ch - b.ch);
      return { touched, hitFoundation, clampedVoxels };
    },
    packChunk(key: VolumeChunkKey): ArrayBuffer {
      const norm: VolumeChunkKey = { cs: floorMod(key.cs, nCs), cu: key.cu, ch: key.ch };
      const existing = chunks.get(chunkKeyString(norm));
      if (!existing) {
        throw new RangeError(`volume chunk not found: ${chunkKeyString(norm)}`);
      }
      const hasMat = existing.material !== null;
      const out = new ArrayBuffer(HEADER_BYTES + CHUNK_CELLS + (hasMat ? CHUNK_CELLS : 0));
      const view = new DataView(out);
      view.setUint8(0, VOLUME_CHUNK_FORMAT_VERSION);
      view.setUint8(1, hasMat ? 1 : 0);
      view.setUint16(2, 0, true);
      view.setFloat64(4, norm.cs, true);
      view.setInt32(12, norm.cu, true);
      view.setInt32(16, norm.ch, true);
      new Int8Array(out, HEADER_BYTES, CHUNK_CELLS).set(existing.sdf);
      if (hasMat && existing.material) {
        new Uint8Array(out, HEADER_BYTES + CHUNK_CELLS, CHUNK_CELLS).set(existing.material);
      }
      return out;
    },
    unpackChunk(buf: ArrayBuffer): VolumeChunkKey {
      if (!(buf instanceof ArrayBuffer) || buf.byteLength < HEADER_BYTES) {
        throw new RangeError('invalid volume chunk buffer: truncated header');
      }
      const view = new DataView(buf);
      const version = view.getUint8(0);
      if (version !== VOLUME_CHUNK_FORMAT_VERSION) {
        throw new RangeError(`unsupported volume chunk version: ${version}`);
      }
      const flags = view.getUint8(1);
      if ((flags & ~1) !== 0) {
        throw new RangeError(`unsupported volume chunk flags: ${flags}`);
      }
      const hasMat = (flags & 1) !== 0;
      const expectedBytes = HEADER_BYTES + CHUNK_CELLS + (hasMat ? CHUNK_CELLS : 0);
      if (buf.byteLength !== expectedBytes) {
        throw new RangeError(
          `invalid volume chunk byteLength: expected ${expectedBytes}, got ${buf.byteLength}`,
        );
      }
      const rawCs = view.getFloat64(4, true);
      const cu = view.getInt32(12, true);
      const ch = view.getInt32(16, true);
      if (!Number.isSafeInteger(rawCs) || rawCs < 0) {
        throw new RangeError(`invalid volume chunk cs: ${rawCs}`);
      }
      const key: VolumeChunkKey = { cs: floorMod(rawCs, nCs), cu, ch };
      const sdf = new Int8Array(CHUNK_CELLS);
      sdf.set(new Int8Array(buf, HEADER_BYTES, CHUNK_CELLS));
      const mat = hasMat ? new Uint8Array(CHUNK_CELLS) : null;
      if (mat) {
        mat.set(new Uint8Array(buf, HEADER_BYTES + CHUNK_CELLS, CHUNK_CELLS));
      }

      // Re-clamp decoded SDF against the unbreakable sculpted foundation.
      const cols = buildColumnCache(ctx, key.cs, key.cu);
      const hMin = key.ch * CHUNK_EXTENT_M;
      for (let lh = 0; lh < VOLUME_CHUNK_VOXELS; lh++) {
        const vh = hMin + lh * VOLUME_VOXEL_M;
        const hOff = lh * VOLUME_CHUNK_VOXELS * VOLUME_CHUNK_VOXELS;
        for (let lu = 0; lu < VOLUME_CHUNK_VOXELS; lu++) {
          const uOff = lu * VOLUME_CHUNK_VOXELS;
          for (let ls = 0; ls < VOLUME_CHUNK_VOXELS; ls++) {
            const idx = hOff + uOff + ls;
            const fH = cols.foundationH[uOff + ls] as number;
            const minQ = quantiseSdf(fH - vh);
            if (vh <= fH + VOLUME_BAND_M && (sdf[idx] as number) < minQ) {
              sdf[idx] = minQ;
            }
          }
        }
      }

      const candidate: StoredChunk = { key, sdf, material: mat };
      if (chunkMatchesBase(key.ch, candidate, cols)) {
        removeChunk(chunkKeyString(key));
      } else {
        putChunk(candidate);
      }
      return key;
    },
  };

  return store;
}

function readCorner(
  ctx: RingContext,
  istore: InternalVolumeStore,
  rawVs: number,
  vu: number,
  vh: number,
  nCs: number,
): { d: number; edited: number; mat: MaterialId } {
  const cs = floorMod(Math.floor(rawVs / VOLUME_CHUNK_VOXELS), nCs);
  const ls = floorMod(rawVs, VOLUME_CHUNK_VOXELS);
  const cu = Math.floor(vu / VOLUME_CHUNK_VOXELS);
  const lu = floorMod(vu, VOLUME_CHUNK_VOXELS);
  const ch = Math.floor(vh / VOLUME_CHUNK_VOXELS);
  const lh = floorMod(vh, VOLUME_CHUNK_VOXELS);
  const chunk = istore._chunks.get(`${cs},${cu},${ch}`);
  if (!chunk) {
    const { ts0, s } = voxelCoordsToRing(ctx, cs, ls);
    const gH = heightAt(ctx, ts0, s, vu * VOLUME_VOXEL_M);
    const baseQ = quantiseSdf(gH - vh * VOLUME_VOXEL_M);
    return { d: dequantiseSdf(baseQ), edited: 0, mat: VOLUME_MATERIAL_INHERIT };
  }
  const cols = istore._getColumnCache(cs, cu);
  const gH = cols.groundH[lu * VOLUME_CHUNK_VOXELS + ls] as number;
  const baseQ = quantiseSdf(gH - vh * VOLUME_VOXEL_M);
  const idx = (lh * VOLUME_CHUNK_VOXELS + lu) * VOLUME_CHUNK_VOXELS + ls;
  const q = chunk.sdf[idx] as number;
  const mat = chunk.material ? (chunk.material[idx] as number) : VOLUME_MATERIAL_INHERIT;
  const edited = q !== baseQ || mat !== VOLUME_MATERIAL_INHERIT ? 1 : 0;
  return { d: dequantiseSdf(q), edited, mat };
}

function cellTouchesAnyChunk(
  istore: InternalVolumeStore,
  vs0: number,
  vu0: number,
  vh0: number,
  nCs: number,
): boolean {
  const cs0 = floorMod(Math.floor(vs0 / VOLUME_CHUNK_VOXELS), nCs);
  const cs1 = floorMod(Math.floor((vs0 + 1) / VOLUME_CHUNK_VOXELS), nCs);
  const cu0 = Math.floor(vu0 / VOLUME_CHUNK_VOXELS);
  const cu1 = Math.floor((vu0 + 1) / VOLUME_CHUNK_VOXELS);
  const ch0 = Math.floor(vh0 / VOLUME_CHUNK_VOXELS);
  const ch1 = Math.floor((vh0 + 1) / VOLUME_CHUNK_VOXELS);
  for (let i = 0; i < (cs0 === cs1 ? 1 : 2); i++) {
    const cs = i === 0 ? cs0 : cs1;
    for (let cu = cu0; cu <= cu1; cu++) {
      for (let ch = ch0; ch <= ch1; ch++) {
        if (istore._chunks.has(`${cs},${cu},${ch}`)) return true;
      }
    }
  }
  return false;
}

export function sampleVolumeInto(
  ctx: RingContext,
  store: VolumeStore,
  ts0: number,
  s: number,
  u: number,
  h: number,
  out: VolumeSample,
): VolumeSample {
  const gH = heightAt(ctx, ts0, s, u);
  const baseD = gH - h;
  if (store.editedChunkCount === 0) {
    out.densityM = baseD;
    out.material = subsurfaceMaterialAt(ctx, ts0, s, u, h, gH);
    return out;
  }

  const istore = store as InternalVolumeStore;
  const nCs = chunksAround(ctx);
  const carry = Math.floor(s / TILE_BASE_M);
  const sRem = s - carry * TILE_BASE_M;
  const exactVs = (ts0 + carry) * TILE_BASE_M + sRem;
  const vs0 = Math.floor(exactVs / VOLUME_VOXEL_M);
  const vu0 = Math.floor(u / VOLUME_VOXEL_M);
  const vh0 = Math.floor(h / VOLUME_VOXEL_M);

  if (!cellTouchesAnyChunk(istore, vs0, vu0, vh0, nCs)) {
    out.densityM = baseD;
    out.material = subsurfaceMaterialAt(ctx, ts0, s, u, h, gH);
    return out;
  }

  const fs = exactVs / VOLUME_VOXEL_M - vs0;
  const fu = u / VOLUME_VOXEL_M - vu0;
  const fh = h / VOLUME_VOXEL_M - vh0;

  const c000 = readCorner(ctx, istore, vs0, vu0, vh0, nCs);
  const c100 = readCorner(ctx, istore, vs0 + 1, vu0, vh0, nCs);
  const c010 = readCorner(ctx, istore, vs0, vu0 + 1, vh0, nCs);
  const c110 = readCorner(ctx, istore, vs0 + 1, vu0 + 1, vh0, nCs);
  const c001 = readCorner(ctx, istore, vs0, vu0, vh0 + 1, nCs);
  const c101 = readCorner(ctx, istore, vs0 + 1, vu0, vh0 + 1, nCs);
  const c011 = readCorner(ctx, istore, vs0, vu0 + 1, vh0 + 1, nCs);
  const c111 = readCorner(ctx, istore, vs0 + 1, vu0 + 1, vh0 + 1, nCs);

  const anyEdited =
    c000.edited |
    c100.edited |
    c010.edited |
    c110.edited |
    c001.edited |
    c101.edited |
    c011.edited |
    c111.edited;

  if (anyEdited === 0) {
    out.densityM = baseD;
    out.material = subsurfaceMaterialAt(ctx, ts0, s, u, h, gH);
    return out;
  }

  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
  const d00 = lerp(c000.d, c100.d, fs);
  const d10 = lerp(c010.d, c110.d, fs);
  const d01 = lerp(c001.d, c101.d, fs);
  const d11 = lerp(c011.d, c111.d, fs);
  const dTrilin = lerp(lerp(d00, d10, fu), lerp(d01, d11, fu), fh);

  const w00 = lerp(c000.edited, c100.edited, fs);
  const w10 = lerp(c010.edited, c110.edited, fs);
  const w01 = lerp(c001.edited, c101.edited, fs);
  const w11 = lerp(c011.edited, c111.edited, fs);
  const w = lerp(lerp(w00, w10, fu), lerp(w01, w11, fu), fh);

  let density = baseD + w * (dTrilin - baseD);
  const fH = foundationHeightAt(ctx, ts0, s, u);
  if (w > 0 && h <= fH && density < fH - h) {
    density = fH - h;
  }

  const nearestMat =
    fs < 0.5
      ? fu < 0.5
        ? fh < 0.5
          ? c000.mat
          : c001.mat
        : fh < 0.5
          ? c010.mat
          : c011.mat
      : fu < 0.5
        ? fh < 0.5
          ? c100.mat
          : c101.mat
        : fh < 0.5
          ? c110.mat
          : c111.mat;

  out.densityM = density;
  out.material =
    h <= fH + 0.5
      ? ctx.materialIds.foundation
      : nearestMat !== VOLUME_MATERIAL_INHERIT
        ? nearestMat
        : subsurfaceMaterialAt(ctx, ts0, s, u, h, gH, fH);
  return out;
}

function columnHasEdits(
  ctx: RingContext,
  istore: InternalVolumeStore,
  ts0: number,
  s: number,
  u: number,
  padChunks = 1,
): boolean {
  if (istore.editedChunkCount === 0) return false;
  const nCs = chunksAround(ctx);
  const key = chunkKeyAt(ctx, ts0, s, u, 0);
  for (let dcs = -padChunks; dcs <= padChunks; dcs++) {
    const cs = floorMod(key.cs + dcs, nCs);
    for (let dcu = -padChunks; dcu <= padChunks; dcu++) {
      if (istore._columns.has(`${cs},${key.cu + dcu}`)) return true;
    }
  }
  return false;
}

function volumeGradient(
  ctx: RingContext,
  store: VolumeStore,
  pos: RingPos,
  outNormal: [number, number, number],
): void {
  const eps = 0.15;
  const C = ctx.spec.circumferenceM;
  const tmp: VolumeSample = { densityM: 0, material: 0 };
  const pPlusS = normalisePos({ ts0: pos.ts0, s: pos.s + eps, u: pos.u, h: pos.h }, C);
  const pMinusS = normalisePos({ ts0: pos.ts0, s: pos.s - eps, u: pos.u, h: pos.h }, C);
  const dPlusS = sampleVolumeInto(
    ctx,
    store,
    pPlusS.ts0,
    pPlusS.s,
    pPlusS.u,
    pPlusS.h,
    tmp,
  ).densityM;
  const dMinusS = sampleVolumeInto(
    ctx,
    store,
    pMinusS.ts0,
    pMinusS.s,
    pMinusS.u,
    pMinusS.h,
    tmp,
  ).densityM;
  const dPlusU = sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u + eps, pos.h, tmp).densityM;
  const dMinusU = sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u - eps, pos.h, tmp).densityM;
  const dPlusH = sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u, pos.h + eps, tmp).densityM;
  const dMinusH = sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u, pos.h - eps, tmp).densityM;

  // Outward normal points along -grad(sdf) because solid > 0, air < 0.
  const ns = -(dPlusS - dMinusS);
  const nu = -(dPlusU - dMinusU);
  const nh = -(dPlusH - dMinusH);
  const len = Math.hypot(ns, nu, nh);
  if (len > 1e-8) {
    outNormal[0] = ns / len;
    outNormal[1] = nu / len;
    outNormal[2] = nh / len;
  } else {
    outNormal[0] = 0;
    outNormal[1] = 0;
    outNormal[2] = 1;
  }
}

export function groundWithVolume(ctx: RingContext, store: VolumeStore, base?: Ground): Ground {
  const fallback = base ?? groundFor(ctx);
  const istore = store as InternalVolumeStore;
  const C = ctx.spec.circumferenceM;
  const sampleScratch: VolumeSample = { densityM: 0, material: 0 };

  function capsulePenetration(
    pos: RingPos,
    radiusM: number,
    heightM: number,
    outNormal: [number, number, number],
  ): number {
    // Evaluate capsule spine at bottom hemisphere centre, mid-shaft, and top hemisphere centre.
    const hBot = pos.h + radiusM;
    const hTop = pos.h + Math.max(radiusM, heightM - radiusM);
    const hMid = 0.5 * (hBot + hTop);
    const probeHs = [hBot, hMid, hTop];
    let maxPen = Number.NEGATIVE_INFINITY;
    let worstH = hBot;
    for (let i = 0; i < probeHs.length; i++) {
      const ph = probeHs[i] as number;
      const d = sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u, ph, sampleScratch).densityM;
      const pen = d + radiusM;
      if (pen > maxPen) {
        maxPen = pen;
        worstH = ph;
      }
    }
    if (maxPen > 0) {
      volumeGradient(ctx, store, { ts0: pos.ts0, s: pos.s, u: pos.u, h: worstH }, outNormal);
    }
    return maxPen;
  }

  return {
    heightAt(ts0: number, s: number, u: number): number {
      const baseH = fallback.heightAt(ts0, s, u);
      if (!columnHasEdits(ctx, istore, ts0, s, u, 0)) return baseH;
      const fH = foundationHeightAt(ctx, ts0, s, u);
      // Scan downward from above baseH + 16 to find highest solid surface in edited column.
      const key = chunkKeyAt(ctx, ts0, s, u, baseH);
      const colSet = istore._columns.get(`${key.cs},${key.cu}`);
      let maxH = baseH + VOLUME_BAND_M;
      if (colSet) {
        for (const ch of colSet) {
          const top = (ch + 1) * CHUNK_EXTENT_M + VOLUME_BAND_M;
          if (top > maxH) maxH = top;
        }
      }
      let prevH = maxH;
      let prevD = sampleVolumeInto(ctx, store, ts0, s, u, prevH, sampleScratch).densityM;
      const stepM = 0.5;
      for (let h = maxH - stepM; h >= fH - 1; h -= stepM) {
        const d = sampleVolumeInto(ctx, store, ts0, s, u, h, sampleScratch).densityM;
        if (d >= 0 && prevD < 0) {
          let lo = h;
          let hi = prevH;
          for (let i = 0; i < 16; i++) {
            const mid = 0.5 * (lo + hi);
            if (sampleVolumeInto(ctx, store, ts0, s, u, mid, sampleScratch).densityM >= 0) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
          return 0.5 * (lo + hi);
        }
        prevH = h;
        prevD = d;
      }
      return fH;
    },
    sweepCapsule(from: RingPos, to: RingPos, radiusM: number, heightM: number): CapsuleHit {
      if (
        store.editedChunkCount === 0 ||
        (!columnHasEdits(ctx, istore, from.ts0, from.s, from.u, 1) &&
          !columnHasEdits(ctx, istore, to.ts0, to.s, to.u, 1))
      ) {
        return fallback.sweepCapsule(from, to, radiusM, heightM);
      }

      const ds = deltaPosS(from, to, C);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const dist = Math.hypot(ds, du, dh);
      const normal: [number, number, number] = [0, 0, 1];

      let startPos = from;
      const startPen = capsulePenetration(from, radiusM, heightM, normal);
      if (startPen > 1e-4) {
        const moveDot = ds * normal[0] + du * normal[1] + dh * normal[2];
        const pushed = normalisePos(
          {
            ts0: from.ts0,
            s: from.s + normal[0] * (startPen + 1e-4),
            u: from.u + normal[1] * (startPen + 1e-4),
            h: from.h + normal[2] * (startPen + 1e-4),
          },
          C,
        );
        if (moveDot < -1e-4 || dist <= 1e-9) {
          return { pos: pushed, hitNormal: [normal[0], normal[1], normal[2]] };
        }
        startPos = pushed;
      }

      if (dist <= 1e-9) {
        return { pos: normalisePos(to, C) };
      }

      const steps = Math.max(1, Math.min(64, Math.ceil(dist / Math.max(0.1, radiusM * 0.4))));
      let prevT = 0;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const probe = normalisePos(
          {
            ts0: startPos.ts0,
            s: startPos.s + ds * t,
            u: startPos.u + du * t,
            h: startPos.h + dh * t,
          },
          C,
        );
        const pen = capsulePenetration(probe, radiusM, heightM, normal);
        if (pen > 0) {
          let lo = prevT;
          let hi = t;
          for (let b = 0; b < 14; b++) {
            const mid = 0.5 * (lo + hi);
            const mp = normalisePos(
              {
                ts0: startPos.ts0,
                s: startPos.s + ds * mid,
                u: startPos.u + du * mid,
                h: startPos.h + dh * mid,
              },
              C,
            );
            if (capsulePenetration(mp, radiusM, heightM, normal) > 0) {
              hi = mid;
            } else {
              lo = mid;
            }
          }
          const hitPos = normalisePos(
            {
              ts0: startPos.ts0,
              s: startPos.s + ds * lo,
              u: startPos.u + du * lo,
              h: startPos.h + dh * lo,
            },
            C,
          );
          const contactProbe = normalisePos(
            {
              ts0: startPos.ts0,
              s: startPos.s + ds * hi,
              u: startPos.u + du * hi,
              h: startPos.h + dh * hi,
            },
            C,
          );
          capsulePenetration(contactProbe, radiusM, heightM, normal);
          return { pos: hitPos, hitNormal: [normal[0], normal[1], normal[2]] };
        }
        prevT = t;
      }

      return {
        pos: normalisePos(
          { ts0: startPos.ts0, s: startPos.s + ds, u: startPos.u + du, h: startPos.h + dh },
          C,
        ),
      };
    },
  };
}

export function raycastVolume(
  ctx: RingContext,
  store: VolumeStore,
  start: RingPos,
  dir: readonly [number, number, number],
  maxDistM: number,
): RaycastHit {
  if (store.editedChunkCount === 0) {
    return raycastGround(ctx, start, dir, maxDistM);
  }
  const C = ctx.spec.circumferenceM;
  const ds = dir[0];
  const du = dir[1];
  const dh = dir[2];
  const normStart = normalisePos(start, C);
  const sample: VolumeSample = { densityM: 0, material: 0 };

  // Check if the ray starts already inside solid volume.
  sampleVolumeInto(ctx, store, normStart.ts0, normStart.s, normStart.u, normStart.h, sample);
  if (sample.densityM >= 0) {
    return { hit: true, pos: normStart, distM: 0, material: sample.material };
  }

  let t = 0;
  let prevT = 0;
  const minStep = 0.1;
  const maxStep = 2.0;

  while (t < maxDistM) {
    const step = Math.max(minStep, Math.min(maxStep, Math.abs(sample.densityM) * 0.6));
    prevT = t;
    t = Math.min(maxDistM, t + step);
    const p = normalisePos(
      {
        ts0: normStart.ts0,
        s: normStart.s + ds * t,
        u: normStart.u + du * t,
        h: normStart.h + dh * t,
      },
      C,
    );
    sampleVolumeInto(ctx, store, p.ts0, p.s, p.u, p.h, sample);
    if (sample.densityM >= 0) {
      let lo = prevT;
      let hi = t;
      let hitPos = p;
      let hitMat = sample.material;
      for (let i = 0; i < 20; i++) {
        const mid = 0.5 * (lo + hi);
        const mp = normalisePos(
          {
            ts0: normStart.ts0,
            s: normStart.s + ds * mid,
            u: normStart.u + du * mid,
            h: normStart.h + dh * mid,
          },
          C,
        );
        sampleVolumeInto(ctx, store, mp.ts0, mp.s, mp.u, mp.h, sample);
        if (sample.densityM >= 0) {
          hi = mid;
          hitPos = mp;
          hitMat = sample.material;
        } else {
          lo = mid;
        }
      }
      return { hit: true, pos: hitPos, distM: hi, material: hitMat };
    }
  }

  const endPos = normalisePos(
    {
      ts0: normStart.ts0,
      s: normStart.s + ds * maxDistM,
      u: normStart.u + du * maxDistM,
      h: normStart.h + dh * maxDistM,
    },
    C,
  );
  return { hit: false, pos: endPos, distM: maxDistM, material: 0 };
}
