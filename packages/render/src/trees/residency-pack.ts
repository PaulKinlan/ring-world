// Compact 16-byte GPU plant instance packing (WASM fast path + pure-TS fallback) and unpacking.
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  type PlantTile,
  TREE_VARIANTS,
} from '@arcward/core';
import {
  INV_TWO_PI,
  isPlantSpanStrictlyInOneillLand,
  isPlantSpanStrictlyInOneillWindow,
  MAX_INSTANCES_PER_TILE,
  MAX_PACKED_TREE_SCALE,
  PACKED_TREE_INSTANCE_U32S,
  PLANT_TILE_EDGE_M,
  type PlantOneillWindowFilter,
  TWO_PI,
} from './residency-shared.ts';
import { packPlantTileWasm } from './wasm.ts';

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

function floatToU32Bits(v: number): number {
  _f32[0] = v;
  return _u32[0] ?? 0;
}

function u32BitsToFloat(bits: number): number {
  _u32[0] = bits;
  return _f32[0] ?? 0;
}

function clampU16(norm: number): number {
  if (!Number.isFinite(norm) || norm <= 0) return 0;
  if (norm >= 1) return 65535;
  return Math.round(norm * 65535);
}

export interface PackedTileMeta {
  count: number;
  minH: number;
  maxH: number;
  variantMaskLo: number;
  variantMaskHi: number;
}

/**
 * Packs a rank-sorted `PlantTile` into 16-byte GPU words in place (zero heap allocation):
 *   word 0: low16 = ds in [0, 256], high16 = du in [0, 256]
 *   word 1: f32 bit pattern of terrain height `h` (metres above datum)
 *   word 2: low16 = yaw in [0, 2pi), high16 = scale in [0, 16]
 *   word 3: bits 0..7 = variantSlot (0..63), bits 8..17 = tint (0..1023),
 *           bits 18..29 = rankIndex (0..4095), bits 30..31 = reserved (0)
 *
 * `variantSlotOf(species, variant)` maps each pair to a compact GPU slot `[0, 63]` or `-1` to skip.
 */
export function packPlantTile(
  tile: PlantTile,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  oneillWindowFilter: PlantOneillWindowFilter | null = null,
): PackedTileMeta {
  return packPlantTileCore(tile, out, variantSlotOf, true, oneillWindowFilter);
}

/** Pure TypeScript reference implementation / fallback (`workerd` / CSP-safe). */
export function packPlantTileTs(
  tile: PlantTile,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  oneillWindowFilter: PlantOneillWindowFilter | null = null,
): PackedTileMeta {
  return packPlantTileCore(tile, out, variantSlotOf, false, oneillWindowFilter);
}

function packPlantTileCore(
  tile: PlantTile,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  useWasm: boolean,
  oneillWindowFilter: PlantOneillWindowFilter | null,
): PackedTileMeta {
  const src = tile.instances;
  const maxBySrc = Math.floor(src.length / PLANT_INSTANCE_FLOATS);
  const maxByOut = Math.floor(out.length / PACKED_TREE_INSTANCE_U32S);
  const rawCount = Math.min(tile.count, maxBySrc, MAX_INSTANCES_PER_TILE);
  if (rawCount <= 0 || maxByOut <= 0) {
    return { count: 0, minH: 0, maxH: 0, variantMaskLo: 0, variantMaskHi: 0 };
  }

  let activeFilter: PlantOneillWindowFilter | null = null;
  if (
    oneillWindowFilter &&
    Number.isFinite(oneillWindowFilter.bandPairs) &&
    oneillWindowFilter.bandPairs > 0 &&
    Number.isFinite(oneillWindowFilter.circumferenceM) &&
    oneillWindowFilter.circumferenceM > 0
  ) {
    const tileS0 = tile.key.ts * PLANT_TILE_EDGE_M;
    const tileS1 = tileS0 + PLANT_TILE_EDGE_M;
    if (
      isPlantSpanStrictlyInOneillWindow(
        tileS0,
        tileS1,
        oneillWindowFilter.circumferenceM,
        oneillWindowFilter.bandPairs,
      )
    ) {
      return { count: 0, minH: 0, maxH: 0, variantMaskLo: 0, variantMaskHi: 0 };
    }
    if (
      !isPlantSpanStrictlyInOneillLand(
        tileS0,
        tileS1,
        oneillWindowFilter.circumferenceM,
        oneillWindowFilter.bandPairs,
      )
    ) {
      activeFilter = oneillWindowFilter;
    }
  }

  if (useWasm && activeFilter === null) {
    const wasmMeta = packPlantTileWasm(tile, rawCount, maxByOut, out, variantSlotOf);
    if (wasmMeta !== null) return wasmMeta;
  }

  return packPlantTileValidatedTs(tile, rawCount, maxByOut, out, variantSlotOf, activeFilter);
}

function packPlantTileValidatedTs(
  tile: PlantTile,
  rawCount: number,
  maxByOut: number,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  oneillWindowFilter: PlantOneillWindowFilter | null,
): PackedTileMeta {
  const src = tile.instances;
  const invEdge = 1 / PLANT_TILE_EDGE_M;
  const invScale = 1 / MAX_PACKED_TREE_SCALE;
  const tileS0 = tile.key.ts * PLANT_TILE_EDGE_M;
  const filterC = oneillWindowFilter?.circumferenceM ?? 0;
  const filterPairs = oneillWindowFilter?.bandPairs ?? 0;

  let written = 0;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  let maskLo = 0;
  let maskHi = 0;

  for (let i = 0; i < rawCount && written < maxByOut; i++) {
    const so = i * PLANT_INSTANCE_FLOATS;
    const species = Math.round(src[so + PLANT_FIELD.species] ?? -1);
    const variant = Math.round(src[so + PLANT_FIELD.variant] ?? -1);
    if (species < 0 || variant < 0 || variant >= TREE_VARIANTS) continue;
    const vSlot = variantSlotOf(species, variant);
    if (vSlot < 0 || vSlot >= 64) continue;

    const ds = src[so + PLANT_FIELD.ds] ?? 0;
    const du = src[so + PLANT_FIELD.du] ?? 0;
    const h = src[so + PLANT_FIELD.h] ?? 0;
    const rawYaw = src[so + PLANT_FIELD.yaw] ?? 0;
    const scale = src[so + PLANT_FIELD.scale] ?? 1;
    const rawTint = src[so + PLANT_FIELD.tint] ?? 0;
    if (
      !Number.isFinite(ds) ||
      !Number.isFinite(du) ||
      !Number.isFinite(h) ||
      !Number.isFinite(rawYaw) ||
      !Number.isFinite(scale) ||
      scale <= 0
    ) {
      continue;
    }
    if (filterPairs > 0) {
      const worldS = tileS0 + ds;
      const phase = floorMod((floorMod(worldS, filterC) / filterC) * filterPairs, 1);
      if (phase >= 0.5) continue;
    }
    const yaw = floorMod(rawYaw, TWO_PI);
    const tint = Number.isFinite(rawTint) ? rawTint : 0;

    const qDs = clampU16(ds * invEdge);
    const qDu = clampU16(du * invEdge);
    const qYaw = clampU16(yaw * INV_TWO_PI);
    const qScale = clampU16(scale * invScale);
    const qTint = tint <= 0 ? 0 : tint >= 1 ? 1023 : Math.round(tint * 1023);
    // Encode normalized rank into 0..4095 so distant prefix boundaries stay accurate even if some
    // source rows were filtered out.
    const rank12 = rawCount > 0 ? Math.min(4095, Math.floor((i * 4096) / rawCount)) : 0;

    const dst = written * PACKED_TREE_INSTANCE_U32S;
    out[dst] = (qDs | (qDu << 16)) >>> 0;
    out[dst + 1] = floatToU32Bits(h);
    out[dst + 2] = (qYaw | (qScale << 16)) >>> 0;
    out[dst + 3] = ((vSlot & 0xff) | ((qTint & 0x3ff) << 8) | ((rank12 & 0xfff) << 18)) >>> 0;

    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    if (vSlot < 32) maskLo = (maskLo | (1 << vSlot)) >>> 0;
    else maskHi = (maskHi | (1 << (vSlot - 32))) >>> 0;
    written++;
  }

  return {
    count: written,
    minH: written > 0 ? minH : 0,
    maxH: written > 0 ? maxH : 0,
    variantMaskLo: maskLo,
    variantMaskHi: maskHi,
  };
}

export interface UnpackedPlantInstance {
  ds: number;
  du: number;
  h: number;
  yaw: number;
  scale: number;
  variantSlot: number;
  tint: number;
  rankNorm: number;
}

/** Pure inverse of `packPlantTile` (matching the bit unpacking in `cull.wgsl`). */
export function unpackPlantInstance(packed: Uint32Array, index: number): UnpackedPlantInstance {
  const o = index * PACKED_TREE_INSTANCE_U32S;
  const w0 = packed[o] ?? 0;
  const w1 = packed[o + 1] ?? 0;
  const w2 = packed[o + 2] ?? 0;
  const w3 = packed[o + 3] ?? 0;
  return {
    ds: ((w0 & 0xffff) / 65535) * PLANT_TILE_EDGE_M,
    du: (((w0 >>> 16) & 0xffff) / 65535) * PLANT_TILE_EDGE_M,
    h: u32BitsToFloat(w1),
    yaw: ((w2 & 0xffff) / 65535) * TWO_PI,
    scale: (((w2 >>> 16) & 0xffff) / 65535) * MAX_PACKED_TREE_SCALE,
    variantSlot: w3 & 0xff,
    tint: ((w3 >>> 8) & 0x3ff) / 1023,
    rankNorm: ((w3 >>> 18) & 0xfff) / 4096,
  };
}
