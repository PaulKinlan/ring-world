// Deterministic synthetic water scenarios and procedural sky-and-arch octahedral probe
// used by `workbench/water.html`, `pass.browser.test.ts`, and `tools/bench/gpu-checks/render-water.ts`.
import {
  quantiseWaterFlow,
  type RingKey,
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileEdgeM,
  WATER_KIND_IDS,
} from '@arcward/core';
import { octDecode } from '../wgsl/octahedral.ts';

export type SyntheticWaterScenario = 'river-bend' | 'mirror-lake' | 'stormy-sea' | 'glow-marsh';

interface SampleResult {
  bedM: number;
  surfaceM: number;
  flowS: number;
  flowU: number;
  kind: number;
  material: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Deterministic water + carved terrain sample at ring-local metres `(s, u)`. */
export function sampleSyntheticWater(
  s: number,
  u: number,
  scenario: SyntheticWaterScenario,
): SampleResult {
  if (scenario === 'river-bend') {
    const centerU = Math.sin(s * 0.022) * 20;
    const dCenterDs = Math.cos(s * 0.022) * 20 * 0.022;
    const dist = Math.abs(u - centerU);
    const halfWidth = 11.5 + Math.sin(s * 0.05) * 2.2;
    // Smooth downhill slope plus a steeper riffle around s = 48..76 m to exercise rapids foam.
    const riffle = smoothstep(42, 78, s) * 2.8;
    const riffleSlope = s > 42 && s < 78 ? Math.sin(((s - 42) / 36) * Math.PI) * 0.12 : 0;
    const surfaceM = 14.0 - s * 0.028 - riffle;
    const norm = dist / halfWidth;
    const bankNoise = Math.sin(s * 0.08 + u * 0.07) * 1.4 + Math.cos(s * 0.035 - u * 0.09) * 2.1;
    if (norm < 1.0) {
      const profile = 1 - norm * norm;
      const bedDepth = 0.25 + profile * (2.6 - riffleSlope * 8.0);
      const tLen = Math.hypot(1, dCenterDs);
      const speed = (1.15 + profile * 1.45) * (1.0 + riffleSlope * 11.0);
      const isRiffle = riffleSlope > 0.05;
      return {
        bedM: surfaceM - Math.max(0.18, bedDepth),
        surfaceM,
        flowS: (1 / tLen) * speed,
        flowU: (dCenterDs / tLen) * speed,
        kind: WATER_KIND_IDS.river,
        material: norm > 0.72 || isRiffle ? 3 : 2, // sand/gravel/rock riverbed
      };
    }
    const rise = smoothstep(1.0, 2.8, norm) * 7.5 + (norm - 1.0) * 1.1;
    const bedM = surfaceM + 0.35 + rise + Math.max(0, bankNoise) * smoothstep(1.0, 1.8, norm);
    return {
      bedM,
      surfaceM: Number.NaN,
      flowS: 0,
      flowU: 0,
      kind: WATER_KIND_IDS.none,
      material: norm < 1.25 ? 2 : bedM > surfaceM + 7 ? 4 : 1,
    };
  }

  if (scenario === 'mirror-lake') {
    const surfaceM = 8.0;
    const rx = (s - 64) / 68;
    const ry = u / 52;
    const angle = Math.atan2(ry, rx);
    const radius =
      Math.hypot(rx, ry) + Math.sin(angle * 3 + 0.4) * 0.09 + Math.cos(angle * 5) * 0.04;
    if (radius < 1.0) {
      const depth = (1 - radius * radius) * 6.5;
      return {
        bedM: surfaceM - Math.max(0.08, depth),
        surfaceM,
        flowS: 0,
        flowU: 0,
        kind: WATER_KIND_IDS.lake,
        material: radius > 0.8 ? 2 : 3,
      };
    }
    const hill =
      smoothstep(1.0, 2.2, radius) * 26.0 +
      Math.sin(s * 0.04) * Math.cos(u * 0.045) * 6.0 * smoothstep(1.0, 1.5, radius);
    return {
      bedM: surfaceM + 0.2 + hill,
      surfaceM: Number.NaN,
      flowS: 0,
      flowU: 0,
      kind: WATER_KIND_IDS.none,
      material: radius < 1.12 ? 2 : hill > 18 ? 4 : 1,
    };
  }

  if (scenario === 'glow-marsh') {
    const surfaceM = 4.0;
    const wave =
      Math.sin(s * 0.055 + Math.cos(u * 0.05) * 1.6) + Math.cos(u * 0.075 - s * 0.03) * 0.75;
    if (wave > -0.35) {
      const depth = smoothstep(-0.35, 1.4, wave) * 2.2 + 0.12;
      return {
        bedM: surfaceM - depth,
        surfaceM,
        flowS: 0.45,
        flowU: Math.cos(s * 0.055) * 0.25,
        kind: WATER_KIND_IDS.stream,
        material: 3,
      };
    }
    const hummock = smoothstep(-0.35, -1.6, wave) * 2.4 + 0.15;
    return {
      bedM: surfaceM + hummock,
      surfaceM: Number.NaN,
      flowS: 0,
      flowU: 0,
      kind: WATER_KIND_IDS.none,
      material: 1,
    };
  }

  // stormy-sea: shoreline around u = -18 m sloping smoothly into deep open ocean toward +u.
  // TODO(#413): reset surfaceM to 0.0 once TerrainPass skips its max(r, waterLevel) vertex clamp
  // while WaterPass is active (keeping bedM > 0 avoids clipping Gerstner troughs in standalone view).
  const surfaceM = 28.0;
  const shoreU = -18 + Math.sin(s * 0.03) * 7 + Math.cos(s * 0.075) * 2.5;
  const seaward = u - shoreU;
  if (seaward > 0) {
    const depth = Math.min(24.0, seaward * 0.18 + smoothstep(8, 70, seaward) * 18.0);
    return {
      bedM: surfaceM - depth,
      surfaceM,
      flowS: 0.35,
      flowU: -0.2,
      kind: WATER_KIND_IDS.sea,
      material: 2,
    };
  }
  const dune = -seaward * 0.22 + Math.sin(s * 0.06 + u * 0.08) * 1.2 * smoothstep(0, -18, seaward);
  return {
    bedM: surfaceM + Math.max(0.05, dune),
    surfaceM: Number.NaN,
    flowS: 0,
    flowU: 0,
    kind: WATER_KIND_IDS.none,
    material: seaward > -14 ? 2 : 1,
  };
}

/** Generates a full `TileData` (with carved `heights`, `material`, and water arrays). */
export function generateSyntheticWaterTile(
  _ring: RingSpec,
  ringKey: RingKey,
  key: TileKey,
  scenario: SyntheticWaterScenario,
): TileData {
  const edgeM = tileEdgeM(key.level);
  const stepM = edgeM / 64;
  const baseS = key.ts * edgeM;
  const baseU = key.tu * edgeM;

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const nMat = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
  const material = new Uint8Array(nMat);
  const waterSurface = new Float32Array(nMat);
  const waterFlow = new Int8Array(nMat * 2);
  const waterKind = new Uint8Array(nMat);

  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const u = baseU + (row - 1) * stepM;
    const hOff = row * TILE_HEIGHT_SAMPLES;
    const interiorY = row >= 1 && row <= TILE_MATERIAL_SAMPLES;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const s = baseS + (col - 1) * stepM;
      const sample = sampleSyntheticWater(s, u, scenario);
      heights[hOff + col] = sample.bedM;
      if (sample.bedM < minH) minH = sample.bedM;
      if (sample.bedM > maxH) maxH = sample.bedM;
      if (interiorY && col >= 1 && col <= TILE_MATERIAL_SAMPLES) {
        const m = (row - 1) * TILE_MATERIAL_SAMPLES + (col - 1);
        material[m] = sample.material;
        waterSurface[m] = sample.surfaceM;
        waterFlow[m * 2] = quantiseWaterFlow(sample.flowS);
        waterFlow[m * 2 + 1] = quantiseWaterFlow(sample.flowU);
        waterKind[m] = sample.kind;
      }
    }
  }

  return { key, ringKey, heights, material, minH, maxH, waterSurface, waterFlow, waterKind };
}

/**
 * Generates a small 5-mip octahedral sky-and-arch probe (`rgba8unorm-srgb`-equivalent encoded
 * into linear `rgba8unorm` scaled by `1/2` — stored in `rgba16float` with true HDR radiance)
 * so the standalone workbench & tests reflect a realistic blue sky dome and bright curving arch
 * even before `ReflectionsPass` (#160) binds its live probe.
 */
export function createFallbackSkyArchProbe(
  device: GPUDevice,
  night = false,
): { texture: GPUTexture; view: GPUTextureView } {
  const baseSize = 128;
  const mipCount = 5;
  const texture = device.createTexture({
    label: 'water.fallbackProbe',
    size: { width: baseSize, height: baseSize },
    mipLevelCount: mipCount,
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (let mip = 0; mip < mipCount; mip++) {
    const size = Math.max(1, baseSize >> mip);
    const blur = mip / (mipCount - 1);
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        const [dx, dy, dz] = octDecode(u, v);
        const elev = clamp(dz, 0, 1);
        let r = night ? 0.008 + (1 - elev) * 0.018 : 0.06 + (1 - elev) ** 2.2 * 0.34;
        let g = night ? 0.016 + (1 - elev) * 0.032 : 0.2 + (1 - elev) ** 1.85 * 0.36;
        let b = night ? 0.038 + (1 - elev) * 0.052 : 0.56 + (1 - elev) ** 1.5 * 0.22;
        // Luminous curving ring arch ribbon brighter than the surrounding sky dome (|dy| small).
        if (dz > -0.02) {
          const halfBand = 0.055 + (1 - elev) * 0.075 + blur * 0.12;
          const archMask = 1 - smoothstep(halfBand * 0.5, halfBand, Math.abs(dy));
          const stripe = 0.5 + 0.5 * Math.sin(dx * 22.0);
          const archGain = (night ? 0.28 : 1.0) * (1 - blur * 0.35);
          const ar = (0.78 + stripe * 0.18) * archGain;
          const ag = (0.86 + stripe * 0.12) * archGain;
          const ab = (0.88 + (1 - stripe) * 0.11) * archGain;
          r = r * (1 - archMask) + ar;
          g = g * (1 - archMask) + ag;
          b = b * (1 - archMask) + ab;
        }
        const o = (y * size + x) * 4;
        data[o] = Math.min(255, Math.round(clamp(r, 0, 1) * 255));
        data[o + 1] = Math.min(255, Math.round(clamp(g, 0, 1) * 255));
        data[o + 2] = Math.min(255, Math.round(clamp(b, 0, 1) * 255));
        data[o + 3] = 255;
      }
    }
    device.queue.writeTexture(
      { texture, mipLevel: mip },
      data,
      { bytesPerRow: size * 4 },
      { width: size, height: size },
    );
  }
  return { texture, view: texture.createView() };
}
