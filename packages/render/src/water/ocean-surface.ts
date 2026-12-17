// Shared CPU helpers and WGSL include for unified ocean shading across WaterPass,
// TerrainPass, TerrainClipmap, and OverviewSkirtPass (#7162).
import type { RenderPass } from '@arcward/core';
import oceanSurfaceWgsl from './ocean-surface.wgsl?raw';

export const OCEAN_SURFACE_WGSL: string = oceanSurfaceWgsl;

/** Altitude AGL (m) where WaterPass begins smoothly fading out into unified TerrainPass ocean. */
export const WATER_ALT_FADE_START_M = 1200;
/** Altitude AGL (m) where WaterPass completes fade-out and skips tile draws completely. */
export const WATER_ALT_FADE_END_M = 2600;
/** Altitude AGL (m) where TerrainPass begins lifting its suppressed ocean floor from -10 m to 0 m (strictly after WaterPass = 0). */
export const TERRAIN_OCEAN_ALT_LIFT_START_M = 2600;
/** Altitude AGL (m) where TerrainPass ocean sits cleanly at exact h = 0 m. */
export const TERRAIN_OCEAN_ALT_LIFT_END_M = 3200;

function smoothstep01(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x) || edge1 <= edge0) return 0;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * WaterPass altitude alpha multiplier in `[0, 1]`: `1` up to `1,200 m` AGL, smoothly fading to
 * `0` across `1,200..2,600 m` AGL so high-altitude flight transitions cleanly to TerrainPass
 * without L6/L7 tile-grid truncation or overdraw.
 */
export function waterAltitudeFade(camAboveWaterM: number): number {
  const alt = Number.isFinite(camAboveWaterM) ? Math.max(0, camAboveWaterM) : 0;
  return 1 - smoothstep01(WATER_ALT_FADE_START_M, WATER_ALT_FADE_END_M, alt);
}

/**
 * TerrainPass altitude activation factor in `[0, 1]` for unified ocean shading: ramps in across
 * `900..2,000 m` AGL so TerrainPass renders the exact unified ocean underneath WaterPass even at
 * near horizontal distances during the `1,200..2,600 m` altitude crossfade.
 */
export function terrainOceanAltUnifiedWeight(camAboveWaterM: number): number {
  const alt = Number.isFinite(camAboveWaterM) ? Math.max(0, camAboveWaterM) : 0;
  return smoothstep01(900, 2000, alt);
}

/**
 * TerrainPass altitude seabed lift in `[0, 1]`: strictly `0` while WaterPass is visible
 * (`<= 2,600 m` AGL, keeping -10 m vertical separation with zero Z-fighting), then smoothly lifts
 * the suppressed ocean floor back to exact `h = 0 m` over `2,600..3,200 m` AGL.
 */
export function terrainOceanAltFloorLift(camAboveWaterM: number): number {
  const alt = Number.isFinite(camAboveWaterM) ? Math.max(0, camAboveWaterM) : 0;
  return smoothstep01(TERRAIN_OCEAN_ALT_LIFT_START_M, TERRAIN_OCEAN_ALT_LIFT_END_M, alt);
}

export interface OceanProbeProvider extends RenderPass {
  readonly probeView?: GPUTextureView | null;
  readonly probeSampler?: GPUSampler | null;
  readonly probeRebuildCount?: number;
}

export interface LiveOceanProbeBinding {
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler | null;
}

/**
 * Locates a baked octahedral reflection probe on `ReflectionsPass` (returns `null` when
 * `ReflectionsPass` is absent or before its first probe bake completes so callers fall back
 * cleanly instead of sampling an uninitialized black texture).
 */
export function findLiveOceanProbe(
  passes: readonly RenderPass[] | undefined,
): LiveOceanProbeBinding | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as OceanProbeProvider | undefined;
    if (p?.name !== 'reflections' || !p.probeView) continue;
    if (typeof p.probeRebuildCount === 'number' && p.probeRebuildCount <= 0) {
      return null;
    }
    return { view: p.probeView, sampler: p.probeSampler ?? null };
  }
  return null;
}

export interface FallbackOceanProbeResources {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler;
}

const FALLBACK_OCEAN_TEX_USAGE =
  typeof GPUTextureUsage !== 'undefined'
    ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    : 0x04 | 0x02;

/** Allocates a 1x1 fallback probe texture and linear/mipmap-linear sampler for passes without ReflectionsPass. */
export function createFallbackOceanProbe(device: GPUDevice): FallbackOceanProbeResources {
  const texture = device.createTexture({
    label: 'ocean-probe.fallback',
    size: { width: 1, height: 1 },
    format: 'rgba8unorm',
    usage: FALLBACK_OCEAN_TEX_USAGE,
  });
  if (typeof device.queue?.writeTexture === 'function') {
    device.queue.writeTexture(
      { texture },
      new Uint8Array([0, 0, 0, 255]),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );
  }
  const sampler = device.createSampler({
    label: 'ocean-probe.sampler',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
  });
  return { texture, view: texture.createView(), sampler };
}
