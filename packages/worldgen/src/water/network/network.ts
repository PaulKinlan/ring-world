// One province's water network, assembled and cached (task worldgen-water-network).
import type { RingContext } from '../../context/ring-context.ts';
import { findFeatures } from './features.ts';
import { packNetwork } from './pack.ts';
import { DRY_RAIN_MM } from './province.ts';
import { buildTreePooled, finishTree, type WaterNetwork } from './tree.ts';

/** Build the network of one province. Pure: the same ring and id give the same network. */
export function generateWaterNetwork(ctx: RingContext, provinceId: number): WaterNetwork {
  if (!ctx?.spec) {
    throw new RangeError('water network: invalid ring context');
  }
  if (!Number.isInteger(provinceId) || provinceId < 0 || provinceId > 0xffff_ffff) {
    throw new RangeError(`water network: invalid provinceId (${provinceId})`);
  }
  const { build: b, crossings, cascadeCell, terminal } = buildTreePooled(ctx, provinceId);
  const finished = finishTree(b);
  const features = findFeatures(b, crossings, cascadeCell);
  return {
    provinceId,
    originS: b.originS,
    originU: b.originU,
    cellM: b.cellM,
    nx: b.nx,
    ny: b.ny,
    rainMm: Math.fround(b.node.rainMm),
    dry: b.node.rainMm < DRY_RAIN_MM,
    terminal,
    flags: b.flags,
    down: b.down,
    groundM: new Float32Array(b.ground),
    levelM: new Float32Array(b.level),
    dischargeM3s: new Float32Array(b.q),
    widthM: finished.widthM,
    depthM: finished.depthM,
    speedMps: finished.speedMps,
    lakeIndex: finished.lakeIndex,
    crossings,
    lakes: finished.lakes,
    features,
  };
}

const EMPTY_F32 = new Float32Array(0);

/**
 * Build the carving-only subset of a province's water network for `provinceCarve`.
 * Skips `findFeatures`, lake boundary polygon extraction, and the `groundM` Float32 copy
 * (none of which `prepareProvince` reads), while keeping every field used by carving bit-identical.
 */
export function generateWaterNetworkForCarve(ctx: RingContext, provinceId: number): WaterNetwork {
  if (!ctx?.spec) {
    throw new RangeError('water network: invalid ring context');
  }
  if (!Number.isInteger(provinceId) || provinceId < 0 || provinceId > 0xffff_ffff) {
    throw new RangeError(`water network: invalid provinceId (${provinceId})`);
  }
  const { build: b, crossings, terminal } = buildTreePooled(ctx, provinceId);
  const finished = finishTree(b, true);
  return {
    provinceId,
    originS: b.originS,
    originU: b.originU,
    cellM: b.cellM,
    nx: b.nx,
    ny: b.ny,
    rainMm: Math.fround(b.node.rainMm),
    dry: b.node.rainMm < DRY_RAIN_MM,
    terminal,
    flags: b.flags,
    down: b.down,
    groundM: EMPTY_F32,
    levelM: new Float32Array(b.level),
    dischargeM3s: new Float32Array(b.q),
    widthM: finished.widthM,
    depthM: finished.depthM,
    speedMps: finished.speedMps,
    lakeIndex: finished.lakeIndex,
    crossings,
    lakes: finished.lakes,
    features: [],
  };
}

/** Packed networks kept in memory, most recently used last. */
const MAX_CACHED = 32;
const cache = new Map<string, ArrayBuffer>();

/**
 * The packed network of a province, from the in-memory cache when present (keyed by ring
 * key and province id). The returned buffer is the cache's own: copy it before transferring.
 */
export function packedWaterNetwork(ctx: RingContext, provinceId: number): ArrayBuffer {
  if (!ctx?.spec) {
    throw new RangeError('water network: invalid ring context');
  }
  if (!Number.isInteger(provinceId) || provinceId < 0 || provinceId > 0xffff_ffff) {
    throw new RangeError(`water network: invalid provinceId (${provinceId})`);
  }
  const key = `${ctx.ringKey}#${provinceId}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const buf = packNetwork(generateWaterNetwork(ctx, provinceId));
  cache.set(key, buf);
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
  }
  return buf;
}

/** Empty the cache (tests). */
export function clearWaterNetworkCache(): void {
  cache.clear();
}
