// Progressive WebGPU `subgroups` capability guards and global A/B testing toggle (Refs #4798).
// Kept separate from `frame/bloom-seed.ts` (`PR #4803`) so compute-reduction passes can opt into
// hardware SIMD reductions with graceful fallback and isolated paired benchmarking.
import { deviceSubgroupInfo } from './device.ts';

let computeSubgroupsEnabled = true;

/** Enables or disables progressive WebGPU `subgroups` compute reductions globally (default `true`). */
export function setComputeSubgroupsEnabled(enabled: boolean): void {
  computeSubgroupsEnabled = enabled === true;
}

/** Reports whether progressive WebGPU `subgroups` compute reductions are currently enabled. */
export function isComputeSubgroupsEnabled(): boolean {
  return computeSubgroupsEnabled;
}

/**
 * True when `device` negotiated the WebGPU `'subgroups'` feature and the compute-subgroup toggle
 * is enabled. Safe for subgroup-size-agnostic kernels (e.g. `subgroupOr`, `subgroupAdd`,
 * `subgroupExclusiveAdd`, `subgroupElect`, `subgroupBroadcastFirst`).
 */
export function deviceHasSubgroups(device: GPUDevice | null | undefined): boolean {
  if (!computeSubgroupsEnabled) return false;
  if (!device || typeof device.features?.has !== 'function') return false;
  return device.features.has('subgroups');
}

/**
 * True when `device` supports `'subgroups'` with `subgroupMinSize >= 32` (Apple Metal 3 SIMD32,
 * NVIDIA warp32, AMD wave32/64), guaranteeing a 32-invocation workgroup or 32-aligned tile strip
 * executes inside a single hardware subgroup without cross-subgroup workgroup barriers.
 */
export function deviceSupportsSubgroup32(device: GPUDevice | null | undefined): boolean {
  if (!deviceHasSubgroups(device)) return false;
  const info = deviceSubgroupInfo(device);
  return info !== null && info.minSize >= 32;
}
