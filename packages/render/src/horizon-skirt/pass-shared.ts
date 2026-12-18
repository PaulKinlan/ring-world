// Shared GPU flags, shader builders, and terrain-occlusion probe helpers for OverviewSkirtPass.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { lightWgsl } from '@arcward/light';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { OCEAN_SURFACE_WGSL } from '../water/ocean-surface.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { SKIRT_INNER_MIN_M } from './geometry.ts';
import skirtBodyWgsl from './skirt.wgsl?raw';

export const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_TEX_COPY_DST =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

export interface OverviewSkirtOptions {
  /** Override base downward skirt bias in metres (default `SKIRT_BIAS_BASE_M = 18`). */
  readonly biasBaseM?: number;
  /** Override radial bias slope in metres per metre (default `SKIRT_BIAS_SLOPE = 0.008`). */
  readonly biasSlope?: number;
  /** Tracks `prefers-reduced-motion` preference (horizon skirt is statically anchored). */
  readonly reducedMotion?: boolean;
}

/** Composes the horizon skirt shader with optional hardware `shader-f16` sky/reflection math. */
export function buildOverviewSkirtShaderWgsl(enableF16: boolean): string {
  const base = `${FRAME_UNIFORMS_WGSL}\n${lightWgsl}\n${OCTAHEDRAL_WGSL}\n${OCEAN_SURFACE_WGSL}\n${skirtBodyWgsl}`;
  if (!enableF16) return base;
  return `enable f16;\n${base
    .replace('alias skf16 = f32;', 'alias skf16 = f16;')
    .replace('alias skvec3 = vec3<f32>;', 'alias skvec3 = vec3<f16>;')}`;
}

export const OVERVIEW_SKIRT_SHADER_WGSL = buildOverviewSkirtShaderWgsl(false);
export const OVERVIEW_SKIRT_SHADER_F16_WGSL = buildOverviewSkirtShaderWgsl(true);

export function hasHifiSkyPass(
  passes: readonly RenderPass[] | undefined,
  targets: unknown,
): boolean {
  if (passes) {
    for (let i = 0; i < passes.length; i++) {
      if (passes[i]?.name === 'hifi-sky') return true;
    }
    return false;
  }
  return targets !== undefined && targets !== null;
}

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore lost-device destroy errors during teardown.
  }
}

/** Forward-cone probe rings (m) for zero-allocation resident terrain occlusion sampling. */
const TERRAIN_PROBE_RADII_M = [500, 1500, 4000, 8000, 14000] as const;
/** Forward-cone yaw offsets (rad) so frustum-culled rear tiles never collapse coverage probes. */
const TERRAIN_PROBE_YAW_OFFSETS = [0, -0.45, 0.45] as const;
const TERRAIN_COMPLETE_MIN_INNER_M = 4000;
const TERRAIN_COMPLETE_MIN_RELEASE_M = 24000;
const TERRAIN_STREAMING_MIN_RELEASE_M = 4000;

interface TerrainCoveragePass {
  readonly name?: string;
  readonly stats?: {
    readonly selectedTiles?: number;
    readonly drawnTiles?: number;
    readonly residentTiles?: number;
  };
  sampleResidentHeight?(ts0: number, sOffsetM: number, uM: number): number | null;
}

export interface MutableTerrainOcclusion {
  active: boolean;
  innerMinM: number;
  nearFloorH: number;
  nearReleaseM: number;
}

function findTerrainPass(passes: readonly RenderPass[] | undefined): TerrainCoveragePass | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as TerrainCoveragePass | undefined;
    if (p && p.name === 'terrain') return p;
  }
  return null;
}

/**
 * Inspects `TerrainPass` on `ctx.passes` (zero allocations) to compute a safe inner skirt radius
 * and near-field floor ceiling so coarse multi-km overview texels never float above valleys,
 * lakes, or foreground trees while `TerrainPass` is resident.
 */
export function sampleTerrainOcclusionInto(
  ctx: FrameContext,
  ring: RingSpec,
  out: MutableTerrainOcclusion,
): void {
  out.active = false;
  out.innerMinM = 0;
  out.nearFloorH = 0;
  out.nearReleaseM = 0;

  const terrain = findTerrainPass((ctx as HifiFrameContext).passes);
  if (!terrain) return;
  const stats = terrain.stats;
  const drawn = stats?.drawnTiles ?? 0;
  const selected = stats?.selectedTiles ?? 0;
  const resident = stats?.residentTiles ?? 0;
  if (!(drawn > 0) && !(resident > 0)) return;

  const view = ctx.view;
  const halfW = ring.widthM * 0.48;
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const probeFn =
    typeof terrain.sampleResidentHeight === 'function' ? terrain.sampleResidentHeight : null;

  let minSampledH = Number.POSITIVE_INFINITY;
  let sampleCount = 0;
  let farthestCompleteRingM = 0;

  if (probeFn) {
    const under = probeFn.call(terrain, view.ts0, view.s, view.u);
    if (typeof under === 'number' && Number.isFinite(under)) {
      minSampledH = under;
      sampleCount = 1;
    }
    let allPrevRingsComplete = sampleCount > 0;
    for (let ri = 0; ri < TERRAIN_PROBE_RADII_M.length; ri++) {
      const radiusM = TERRAIN_PROBE_RADII_M[ri] as number;
      let inBounds = 0;
      let hits = 0;
      for (let ai = 0; ai < TERRAIN_PROBE_YAW_OFFSETS.length; ai++) {
        const ang = yaw + (TERRAIN_PROBE_YAW_OFFSETS[ai] as number);
        const ds = Math.cos(ang) * radiusM;
        const du = Math.sin(ang) * radiusM;
        const probeU = view.u + du;
        if (Math.abs(probeU) >= halfW) continue;
        inBounds++;
        const h = probeFn.call(terrain, view.ts0, view.s + ds, probeU);
        if (typeof h === 'number' && Number.isFinite(h)) {
          hits++;
          sampleCount++;
          if (h < minSampledH) minSampledH = h;
        }
      }
      if (allPrevRingsComplete && inBounds > 0 && hits === inBounds) {
        farthestCompleteRingM = radiusM;
      } else if (inBounds > 0 && hits < inBounds) {
        allPrevRingsComplete = false;
      }
    }
  }

  const terrainComplete = selected > 0 && drawn >= selected;
  const refFloorH = sampleCount > 0 ? minSampledH : Math.min(0, view.h - 200);

  out.active = true;
  if (terrainComplete) {
    out.innerMinM = Math.max(TERRAIN_COMPLETE_MIN_INNER_M, farthestCompleteRingM);
    out.nearFloorH = Math.min(refFloorH - 150, Math.min(0, refFloorH) - 250);
    out.nearReleaseM = Math.max(TERRAIN_COMPLETE_MIN_RELEASE_M, farthestCompleteRingM * 1.5);
  } else {
    out.innerMinM = Math.max(SKIRT_INNER_MIN_M, farthestCompleteRingM * 0.85);
    out.nearFloorH = Math.min(refFloorH - 120, Math.min(0, refFloorH) - 150);
    out.nearReleaseM = Math.max(TERRAIN_STREAMING_MIN_RELEASE_M, farthestCompleteRingM * 1.25);
  }
}
