// Composed WGSL shader strings for WaterPass (lit/prepass surface + underwater overlay).
import { FRAME_UNIFORMS_WGSL, type RenderPass, type TileKey } from '@arcward/core';
import { REFLECTION_AT_WGSL } from '../reflections/pass.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import waterBodyWgsl from './water.wgsl?raw';

export const WATER_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  SEASON_LOOK_WGSL,
  OCTAHEDRAL_WGSL,
  REFLECTION_AT_WGSL,
  waterBodyWgsl,
);

export const WATER_SHADER_F16_WGSL = `enable f16;\n${WATER_SHADER_WGSL.replace(
  'alias wf16 = f32;\nalias wvec2 = vec2<f32>;\nalias wvec3 = vec3<f32>;\nalias wvec4 = vec4<f32>;',
  'alias wf16 = f16;\nalias wvec2 = vec2<f16>;\nalias wvec3 = vec3<f16>;\nalias wvec4 = vec4<f16>;',
)}`;

export const UNDERWATER_FOG_WGSL = /* wgsl */ `
struct UnderwaterParams {
  // xyz: absorptionPerM, w: submersionDepthM
  absorptionAndDepth: vec4<f32>,
  // xyz: deep underwater scatter tint (linear), w: nearM
  tintAndNear: vec4<f32>,
  // xyz: emissiveRGB, w: sunVis (0..1)
  emissiveAndSun: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uw: UnderwaterParams;
@group(0) @binding(1) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(pos.xy), vec2<i32>(0), max(vec2<i32>(0), dims - vec2<i32>(1)));
  let rawD = textureLoad(depthTex, px, 0);
  let distM = select(120.0, min(120.0, uw.tintAndNear.w / max(rawD, 1e-6)), rawD > 0.0);
  let meanAbs = max(0.08, (uw.absorptionAndDepth.x + uw.absorptionAndDepth.y + uw.absorptionAndDepth.z) * 0.42);
  let depthAtten = exp(-uw.absorptionAndDepth.w * 0.09);
  let fog = 1.0 - exp(-distM * meanAbs);
  let lightGain = (0.18 + 0.82 * uw.emissiveAndSun.w) * depthAtten;
  let col = uw.tintAndNear.xyz * lightGain + uw.emissiveAndSun.xyz * 0.85;
  let alpha = clamp(0.18 + fog * 0.80, 0.0, 0.96);
  return vec4<f32>(col, alpha);
}
`;

export const COARSE_WATER_GRID_STEP = 4;
export const FAR_COARSE_WATER_GRID_STEP = 8;
export const PREPASS_MID_WATER_GRID_STEP = 2;

const COARSE_WATER_MIN_LEVEL = 2;
const COARSE_WATER_DIST_SQ = 96 * 96;
const COARSE_WATER_SHORELINE_MIN_LEVEL = 5;
const COARSE_WATER_SHORELINE_DIST_SQ = 3500 * 3500;
const PREPASS_MID_WATER_DIST_SQ = 260 * 260;
const LOW_OPEN_COARSE_MIN_LEVEL = 1;
const LOW_OPEN_COARSE_DIST_SQ = 64 * 64;
const LOW_FAR_COARSE_MIN_LEVEL = 3;
const LOW_FAR_COARSE_DIST_SQ = 700 * 700;
const LOW_SHORELINE_MID_DIST_SQ = 128 * 128;
const LOW_SHORELINE_COARSE_MIN_LEVEL = 4;
const LOW_SHORELINE_COARSE_DIST_SQ = 900 * 900;
const LOW_SHORELINE_FAR_COARSE_DIST_SQ = 2200 * 2200;

export const WaterTileLod = {
  NearFine: 0,
  Mid: 1,
  Coarse: 2,
  FarCoarse: 3,
} as const;
export type WaterTileLod = (typeof WaterTileLod)[keyof typeof WaterTileLod];

export interface ReflectionsProvider extends RenderPass {
  readonly reflectionView?: GPUTextureView | null;
  readonly probeView?: GPUTextureView | null;
}

export function findReflectionsPass(
  passes: readonly RenderPass[] | undefined,
): ReflectionsProvider | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (p && p.name === 'reflections') return p as ReflectionsProvider;
  }
  return null;
}

export interface TerrainSlotBounds {
  readonly minH: number;
}

export interface TerrainTileSourceProvider {
  lookupSlot(key: TileKey): Readonly<TerrainSlotBounds> | null;
}

interface TerrainPassProvider extends RenderPass {
  readonly terrainTileSource?: TerrainTileSourceProvider | null;
  getTerrainTileSource?(): TerrainTileSourceProvider | null;
}

export function findTerrainTileSource(
  passes: readonly RenderPass[] | undefined,
): TerrainTileSourceProvider | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as TerrainPassProvider | undefined;
    if (p && p.name === 'terrain') {
      return p.terrainTileSource ?? p.getTerrainTileSource?.() ?? null;
    }
  }
  return null;
}

export function classifyWaterTileLod(
  isLow: boolean,
  inPrepassRange: boolean,
  tileLevel: number,
  nearDistSq: number,
  isAllWet: boolean,
  flatSurface: boolean,
  isShoreCoarseEligible: boolean,
  hasCoarseMesh: boolean,
  hasFarCoarseMesh: boolean,
): WaterTileLod {
  if (
    hasFarCoarseMesh &&
    (isLow
      ? (isAllWet &&
          (tileLevel >= LOW_FAR_COARSE_MIN_LEVEL || nearDistSq >= LOW_FAR_COARSE_DIST_SQ)) ||
        (flatSurface &&
          (tileLevel >= COARSE_WATER_SHORELINE_MIN_LEVEL ||
            nearDistSq >= LOW_SHORELINE_FAR_COARSE_DIST_SQ))
      : !inPrepassRange && (isAllWet || flatSurface))
  ) {
    return WaterTileLod.FarCoarse;
  }
  if (
    hasCoarseMesh &&
    (isLow
      ? (isAllWet &&
          (tileLevel >= LOW_OPEN_COARSE_MIN_LEVEL || nearDistSq >= LOW_OPEN_COARSE_DIST_SQ)) ||
        ((tileLevel >= LOW_SHORELINE_COARSE_MIN_LEVEL ||
          nearDistSq >= LOW_SHORELINE_COARSE_DIST_SQ) &&
          isShoreCoarseEligible)
      : (isAllWet && (tileLevel >= COARSE_WATER_MIN_LEVEL || nearDistSq >= COARSE_WATER_DIST_SQ)) ||
        ((tileLevel >= COARSE_WATER_SHORELINE_MIN_LEVEL ||
          nearDistSq >= COARSE_WATER_SHORELINE_DIST_SQ) &&
          isShoreCoarseEligible))
  ) {
    return WaterTileLod.Coarse;
  }
  if (
    isLow
      ? isAllWet || nearDistSq >= LOW_SHORELINE_MID_DIST_SQ
      : nearDistSq >= PREPASS_MID_WATER_DIST_SQ
  ) {
    return WaterTileLod.Mid;
  }
  return WaterTileLod.NearFine;
}

export function createWaterIndexBuffer(
  device: GPUDevice,
  label: string,
  indices: Uint16Array,
  usage = 0x0018,
): { buffer: GPUBuffer; count: number } {
  const byteLength = Math.ceil(indices.byteLength / 4) * 4;
  const buffer = device.createBuffer({ label, size: byteLength, usage });
  device.queue.writeBuffer(buffer, 0, indices);
  return { buffer, count: indices.length };
}

export function appendWaterInstanceSlice(
  out: Float32Array,
  dstIndex: number,
  src: Float32Array,
  count: number,
  floatsPerInstance: number,
): number {
  if (count <= 0) return dstIndex;
  out.set(src.subarray(0, count * floatsPerInstance), dstIndex * floatsPerInstance);
  return dstIndex + count;
}

export function drawWaterLitMesh(
  pass: GPURenderPassEncoder,
  indexBuffer: GPUBuffer,
  prepassMidIndexBuffer: GPUBuffer | null,
  coarseIndexBuffer: GPUBuffer | null,
  indexCount: number,
  prepassMidIndexCount: number,
  coarseIndexCount: number,
  nearCount: number,
  midCount: number,
  midLitCount: number,
  coarseCount: number,
  farCoarseIndexBuffer: GPUBuffer | null = null,
  farCoarseIndexCount = 0,
  farCoarseCount = 0,
): void {
  const fineCount = nearCount + midCount + midLitCount;
  if (prepassMidIndexBuffer && (midCount > 0 || midLitCount > 0)) {
    if (nearCount > 0) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      pass.drawIndexed(indexCount, nearCount, 0, 0, 0);
    }
    if (midCount > 0) {
      pass.setIndexBuffer(prepassMidIndexBuffer, 'uint16');
      pass.drawIndexed(prepassMidIndexCount, midCount, 0, 0, nearCount);
    }
    const totalCoarse = midLitCount + coarseCount;
    if (midLitCount > 0) {
      if (coarseIndexBuffer) {
        pass.setIndexBuffer(coarseIndexBuffer, 'uint16');
        pass.drawIndexed(coarseIndexCount, totalCoarse, 0, 0, nearCount + midCount);
      } else {
        pass.setIndexBuffer(prepassMidIndexBuffer, 'uint16');
        pass.drawIndexed(prepassMidIndexCount, midLitCount, 0, 0, nearCount + midCount);
        if (coarseCount > 0 && coarseIndexBuffer) {
          pass.setIndexBuffer(coarseIndexBuffer, 'uint16');
          pass.drawIndexed(coarseIndexCount, coarseCount, 0, 0, fineCount);
        }
      }
    } else if (coarseCount > 0 && coarseIndexBuffer) {
      pass.setIndexBuffer(coarseIndexBuffer, 'uint16');
      pass.drawIndexed(coarseIndexCount, coarseCount, 0, 0, fineCount);
    }
  } else {
    if (fineCount > 0) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      pass.drawIndexed(indexCount, fineCount, 0, 0, 0);
    }
    if (coarseCount > 0 && coarseIndexBuffer) {
      pass.setIndexBuffer(coarseIndexBuffer, 'uint16');
      pass.drawIndexed(coarseIndexCount, coarseCount, 0, 0, fineCount);
    }
  }
  if (farCoarseCount > 0 && farCoarseIndexBuffer) {
    pass.setIndexBuffer(farCoarseIndexBuffer, 'uint16');
    pass.drawIndexed(farCoarseIndexCount, farCoarseCount, 0, 0, fineCount + coarseCount);
  }
}

export interface WaterBindGroupSlot {
  group: GPUBindGroup | null;
  uniforms: GPUBuffer | null;
  bed: GPUTextureView | null;
  meta: GPUTextureView | null;
  sceneCopy: GPUTextureView | null;
  reflection: GPUTextureView | null;
  probe: GPUTextureView | null;
}

export function safeDestroy(resource: { destroy(): void } | null): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors so remaining handles still clear.
  }
}

export function emptyBindGroupSlot(): WaterBindGroupSlot {
  return {
    group: null,
    uniforms: null,
    bed: null,
    meta: null,
    sceneCopy: null,
    reflection: null,
    probe: null,
  };
}
