// Conservative Hi-Z occlusion culling helpers & fallback resources for TreePass (#5376, #5374).
// Mirrors `cull.wgsl`'s ring-curved tree AABB bounds (crown + wind sway + #5432 root skirt)
// and packs `CullConfig` (192 bytes) without allocating per frame.
import type { TreeBandDistances } from './bands.ts';

export const TREE_CULL_CONFIG_BYTES = 192; // 12 x vec4 (includes hizControl + hizTuning)
export const TREE_HIZ_DEFAULT_BIAS = 1e-4;
export const TREE_HIZ_FLAG_ENABLED = 1;
export const TREE_HIZ_FLAG_PREV_VIEW_PROJ = 2;

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 4;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_MAP_READ = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x0001;
const BUCKET_COUNT = 320;
const MESH_BUCKET_COUNT = 256;

export interface TreeHiZSource {
  readonly textureView: GPUTextureView;
  readonly mipCount: number;
  readonly mip0Width: number;
  readonly mip0Height: number;
  /** Use `frame.prevViewProj` instead of `frame.viewProj` (e.g. testing against last frame's Hi-Z). */
  readonly usePrevViewProj?: boolean;
  /** Reversed-Z conservative occlusion bias slack (default `1e-4`). */
  readonly biasEpsilon?: number;
}

export interface TreeCamRelAabb {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface TreeCullConfigInputs {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
  readonly aspect: number;
  readonly nearM: number;
  readonly variantCount: number;
  readonly chunkCount: number;
  readonly maxVisibleMesh: number;
  readonly maxVisibleImpostor: number;
  readonly frustumCull: boolean;
  readonly bands: TreeBandDistances;
  readonly hizEnabled: boolean;
  readonly hizSource: TreeHiZSource | null;
  readonly windStrength: number;
}

function writeNormalizedPlane(
  out: Float32Array,
  offset: number,
  nx: number,
  ny: number,
  nz: number,
  d: number,
): void {
  const len = Math.hypot(nx, ny, nz);
  const inv = len > 1e-8 ? 1 / len : 1;
  out[offset] = nx * inv;
  out[offset + 1] = ny * inv;
  out[offset + 2] = nz * inv;
  out[offset + 3] = d * inv;
}

/**
 * Pure TypeScript reference for `cull.wgsl`'s conservative camera-relative tree AABB:
 * strictly encloses 3D mesh crowns, wind sway slack, `#5432` subterranean root-collar skirts,
 * and Band-2 impostor billboards along the curved O'Neill ring cylinder.
 */
export function computeTreeCamRelAabb(params: {
  readonly ds: number;
  readonly du: number;
  readonly h: number;
  readonly camH: number;
  readonly ringRadiusM: number;
  readonly heightM: number;
  readonly radiusM: number;
  readonly boundRadiusM: number;
  readonly windSwayPadM?: number;
}): TreeCamRelAabb {
  const R = Math.max(1000, params.ringRadiusM);
  const theta = params.ds / R;
  const s1 = Math.abs(theta) < 1e-6 ? 1 - (theta * theta) / 6 : Math.sin(theta) / theta;
  const sinTheta = theta * s1;
  const cosTheta = Math.cos(theta);
  const twoSinHalfSq = 1 - cosTheta;
  const arcX = params.ds * s1;
  const arcZ = params.ds * (theta === 0 ? 0 : (1 - cosTheta) / theta);

  const heightM = Math.max(0.1, params.heightM);
  const swayPadM = Math.max(0, params.windSwayPadM ?? 0);
  const boundR = Math.max(params.radiusM, params.boundRadiusM);
  const rootSkirtM = Math.max(1.0, heightM * 0.15);
  const topPadM = Math.max(0.5, heightM * 0.05);
  const radMin = Math.min(-rootSkirtM, 0.5 * heightM - boundR);
  const radMax = Math.max(heightM + topPadM, 0.5 * heightM + boundR) + swayPadM * 0.25;
  const centerH = params.h + 0.5 * (radMin + radMax);
  const cx = arcX - centerH * sinTheta;
  const cy = params.du;
  const cz = centerH - params.camH + arcZ - centerH * twoSinHalfSq;

  const halfTan = boundR + swayPadM + 0.5;
  const halfRadial = 0.5 * (radMax - radMin);
  const absCos = Math.abs(cosTheta);
  const absSin = Math.abs(sinTheta);
  const extX = halfTan * absCos + halfRadial * absSin;
  const extY = halfTan;
  const extZ = halfTan * absSin + halfRadial * absCos;

  return {
    min: [cx - extX, cy - extY, cz - extZ],
    max: [cx + extX, cy + extY, cz + extZ],
  };
}

/** Packs Hi-Z control + bias uniforms into words 40..47 of `CullConfig` (192 B). */
export function packTreeCullHiZConfig(
  u32: Uint32Array,
  f32: Float32Array,
  enabled: boolean,
  source: TreeHiZSource | null,
  windStrength: number,
): void {
  const valid =
    enabled &&
    source !== null &&
    Number.isFinite(source.mipCount) &&
    source.mipCount >= 1 &&
    Number.isFinite(source.mip0Width) &&
    source.mip0Width >= 1 &&
    Number.isFinite(source.mip0Height) &&
    source.mip0Height >= 1;
  const flags = valid
    ? TREE_HIZ_FLAG_ENABLED | (source.usePrevViewProj ? TREE_HIZ_FLAG_PREV_VIEW_PROJ : 0)
    : 0;
  u32[40] = flags >>> 0;
  u32[41] = valid ? Math.floor(source.mipCount) >>> 0 : 0;
  u32[42] = valid ? Math.floor(source.mip0Width) >>> 0 : 1;
  u32[43] = valid ? Math.floor(source.mip0Height) >>> 0 : 1;
  const rawBias = source?.biasEpsilon;
  f32[44] =
    rawBias !== undefined && Number.isFinite(rawBias)
      ? Math.max(0, rawBias)
      : TREE_HIZ_DEFAULT_BIAS;
  f32[45] = Number.isFinite(windStrength) ? Math.max(0, windStrength) : 0;
  f32[46] = 0;
  f32[47] = 0;
}

/** Writes all 48 words (192 bytes) of `TreePass`'s `CullConfig` uniform buffer without allocating. */
export function writeTreeCullConfig(
  f32: Float32Array,
  u32: Uint32Array,
  input: TreeCullConfigInputs,
): void {
  const cy = Math.cos(input.yaw);
  const sy = Math.sin(input.yaw);
  const cp = Math.cos(input.pitch);
  const sp = Math.sin(input.pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;
  const f = 1 / Math.tan(Math.max(0.1, input.fovRad) * 0.5);
  const fa = f / Math.max(0.1, input.aspect);

  writeNormalizedPlane(f32, 0, fx, fy, fz, -input.nearM);
  writeNormalizedPlane(f32, 4, fx + fa * rx, fy + fa * ry, fz, 0);
  writeNormalizedPlane(f32, 8, fx - fa * rx, fy - fa * ry, fz, 0);
  writeNormalizedPlane(f32, 12, fx + f * ux, fy + f * uy, fz + f * uz, 0);
  writeNormalizedPlane(f32, 16, fx - f * ux, fy - f * uy, fz - f * uz, 0);

  const b = input.bands;
  f32[20] = b.fullFadeStartM;
  f32[21] = b.fullEndM;
  f32[22] = b.simpleFadeStartM;
  f32[23] = b.simpleEndM;
  f32[24] = b.impostorDenseFadeStartM;
  f32[25] = b.impostorDenseEndM;
  f32[26] = b.impostorMidFadeStartM;
  f32[27] = b.impostorMidEndM;
  f32[28] = b.impostorFadeStartM;
  f32[29] = b.impostorEndM;
  f32[30] = b.impostorUltraFadeStartM;
  f32[31] = b.impostorUltraEndM;

  u32[32] = input.variantCount >>> 0;
  u32[33] = input.chunkCount >>> 0;
  u32[34] = input.maxVisibleMesh >>> 0;
  u32[35] = input.maxVisibleImpostor >>> 0;
  u32[36] = input.frustumCull ? 1 : 0;
  u32[37] = 0;
  u32[38] = 0;
  u32[39] = 0;

  packTreeCullHiZConfig(u32, f32, input.hizEnabled, input.hizSource, input.windStrength);
}

/** Allocates a 1x1 `r32float` reversed-Z sky fallback texture (`0.0`) so unbound Hi-Z never culls. */
export function createFallbackHiZTexture(device: GPUDevice): {
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
} {
  const texture = device.createTexture({
    label: 'trees hiz fallback',
    size: [1, 1, 1],
    format: 'r32float',
    usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
  });
  device.queue.writeTexture({ texture }, new Float32Array([0]), { bytesPerRow: 4 }, [1, 1, 1]);
  return { texture, view: texture.createView() };
}

/** Shared compute bind group layout for `cull.wgsl` (`0..10` buffers + `11` unfilterable `r32float` Hi-Z). */
export function createTreeCullBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'trees cull',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 5, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 6, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 7, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 8, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 9, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 10, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      {
        binding: 11,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
      },
    ],
  });
}

/** Builds `cull.wgsl`'s `@group(0)` bind group with the active Hi-Z pyramid (or fallback 1x1 sky). */
export function createTreeCullBindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  res: {
    readonly frameUniforms: GPUBuffer;
    readonly cullConfig: GPUBuffer;
    readonly variantTable: GPUBuffer;
    readonly cullTiles: GPUBuffer;
    readonly chunks: GPUBuffer;
    readonly packedPool: GPUBuffer;
    readonly counters: GPUBuffer;
    readonly indirectArgs: GPUBuffer;
    readonly visibleInstances: GPUBuffer;
    readonly treeParams: GPUBuffer;
    readonly visibleAux: GPUBuffer;
    readonly hizView: GPUTextureView;
  },
): GPUBindGroup {
  return device.createBindGroup({
    label: 'trees cull',
    layout,
    entries: [
      { binding: 0, resource: { buffer: res.frameUniforms } },
      { binding: 1, resource: { buffer: res.cullConfig } },
      { binding: 2, resource: { buffer: res.variantTable } },
      { binding: 3, resource: { buffer: res.cullTiles } },
      { binding: 4, resource: { buffer: res.chunks } },
      { binding: 5, resource: { buffer: res.packedPool } },
      { binding: 6, resource: { buffer: res.counters } },
      { binding: 7, resource: { buffer: res.indirectArgs } },
      { binding: 8, resource: { buffer: res.visibleInstances } },
      { binding: 9, resource: { buffer: res.treeParams } },
      { binding: 10, resource: { buffer: res.visibleAux } },
      { binding: 11, resource: res.hizView },
    ],
  });
}

/** Diagnostic/test helper reading granted mesh, impostor, and total visible tree counts from GPU counters. */
export async function readVisibleTreeCountsFromCounters(
  device: GPUDevice,
  countersBuffer: GPUBuffer,
): Promise<{ readonly mesh: number; readonly impostor: number; readonly total: number }> {
  const byteSize = BUCKET_COUNT * 4;
  const staging = device.createBuffer({
    label: 'trees visible counts readback',
    size: byteSize,
    usage: GPU_BUF_MAP_READ | GPU_BUF_COPY_DST,
  });
  try {
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(countersBuffer, 0, staging, 0, byteSize);
    device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPU_MAP_READ);
    const words = new Uint32Array(staging.getMappedRange()).slice();
    staging.unmap();
    let mesh = 0;
    let impostor = 0;
    for (let i = 0; i < MESH_BUCKET_COUNT; i++) mesh += words[i] ?? 0;
    for (let i = MESH_BUCKET_COUNT; i < BUCKET_COUNT; i++) impostor += words[i] ?? 0;
    return { mesh, impostor, total: mesh + impostor };
  } finally {
    staging.destroy();
  }
}
