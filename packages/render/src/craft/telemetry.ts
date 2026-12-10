// Pure mutable CraftTelemetry helpers shared by `Renderer`, `TerrainPass`, and `CraftPass`
// without pulling `CraftPass` or its WGSL shaders into the core renderer bundle (#4765).
import { type CraftTelemetry, type CraftTier, isCraftTier } from '@arcward/core';

export interface MutableCraftTelemetry {
  tier: CraftTier;
  mounted: boolean;
  speedMps: number;
  velS: number;
  velU: number;
  velH: number;
  altAglM: number;
  energy: number;
  boostActive: boolean;
  overWater: boolean;
  grounded: boolean;
  airDensity: number;
  effectiveG: number;
  rollRad: number;
  reducedMotion: boolean;
}

export function defaultCraftTelemetry(): MutableCraftTelemetry {
  return {
    tier: 'none',
    mounted: false,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
  };
}

export function copyCraftTelemetry(dst: MutableCraftTelemetry, src: CraftTelemetry): void {
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    dst.tier = 'none';
    dst.mounted = false;
    dst.speedMps = 0;
    dst.velS = 0;
    dst.velU = 0;
    dst.velH = 0;
    dst.altAglM = 0;
    dst.energy = 1;
    dst.boostActive = false;
    dst.overWater = false;
    dst.grounded = true;
    dst.airDensity = 1;
    dst.effectiveG = 1;
    dst.rollRad = 0;
    dst.reducedMotion = false;
    return;
  }
  dst.tier = isCraftTier(src.tier) ? src.tier : 'none';
  dst.mounted = Boolean(src.mounted);
  dst.speedMps = src.speedMps;
  dst.velS = src.velS;
  dst.velU = src.velU;
  dst.velH = src.velH;
  dst.altAglM = src.altAglM;
  dst.energy = src.energy;
  dst.boostActive = Boolean(src.boostActive);
  dst.overWater = Boolean(src.overWater);
  dst.grounded = Boolean(src.grounded);
  dst.airDensity = src.airDensity;
  dst.effectiveG = src.effectiveG;
  dst.rollRad = src.rollRad;
  dst.reducedMotion = Boolean(src.reducedMotion);
}
