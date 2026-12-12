// Reversed-Z conservative min Hi-Z occlusion culling helpers for GroundCoverPass (#5376, #5374).
// Keeps `pass.ts` below its frozen LOC cap while composing `HIZ_OCCLUSION_WGSL` into scatter.wgsl.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { AMBIENT_BIND_GROUP, ambientSampleWgsl } from '../ambient/resources.ts';
import { HIZ_OCCLUSION_WGSL } from '../hiz/index.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import rockWgsl from './rock.wgsl?raw';
import scatterWgsl from './scatter.wgsl?raw';

const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_BUF_MAP_READ = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1;

export const GROUNDCOVER_F32_ALIASES_WGSL = [
  'alias gcf16 = f32;',
  'alias gcvec2 = vec2<f32>;',
  'alias gcvec3 = vec3<f32>;',
  'alias gcvec4 = vec4<f32>;',
].join('\n');

export const GROUNDCOVER_F16_ALIASES_WGSL = [
  'enable f16;',
  'alias gcf16 = f16;',
  'alias gcvec2 = vec2<f16>;',
  'alias gcvec3 = vec3<f16>;',
  'alias gcvec4 = vec4<f16>;',
].join('\n');

const SCATTER_WG_DECLS = [
  'var<workgroup> wgClumpCount: atomic<u32>;',
  'var<workgroup> wgClumpBase: u32;',
].join('\n');

const SCATTER_BARRIER_COMPACT = [
  '  if (lid == 0u) {',
  '    atomicStore(&wgClumpCount, 0u);',
  '  }',
  '  workgroupBarrier();',
  '',
  '  var localClump = 0u;',
  '  if (hasClump) {',
  '    localClump = atomicAdd(&wgClumpCount, 1u);',
  '  }',
  '  workgroupBarrier();',
  '',
  '  if (lid == 0u) {',
  '    let cc = atomicLoad(&wgClumpCount);',
  '    if (cc > 0u) {',
  '      wgClumpBase = atomicAdd(&indirect.instanceCount, cc);',
  '    }',
  '  }',
  '  workgroupBarrier();',
  '',
  '  if (hasClump) {',
  '    let outIdx = wgClumpBase + localClump;',
  '    if (outIdx < maxClumps) {',
  '      outClumps[outIdx] = clumpInst;',
  '    }',
  '  }',
].join('\n');

const SCATTER_SUBGROUP_COMPACT = [
  '  let hasVal = select(0u, 1u, hasClump);',
  '  let sgCount = subgroupAdd(hasVal);',
  '  let sgRank = subgroupExclusiveAdd(hasVal);',
  '  var sgBase: u32 = 0u;',
  '  if (subgroupElect() && sgCount > 0u) {',
  '    sgBase = atomicAdd(&indirect.instanceCount, sgCount);',
  '  }',
  '  let outIdx = subgroupBroadcastFirst(sgBase) + sgRank;',
  '  if (hasClump && outIdx < maxClumps) {',
  '    outClumps[outIdx] = clumpInst;',
  '  }',
].join('\n');

/**
 * Composes scatter.wgsl with optional `shader-f16` aliases, optional zero-barrier WebGPU
 * `subgroups` clump compaction (`#4798`), FrameUniforms, SeasonLook, and `HIZ_OCCLUSION_WGSL`.
 */
export function buildGroundCoverScatterShaderWgsl(useF16 = false, useSubgroups = false): string {
  let body = scatterWgsl;
  if (useSubgroups) {
    if (!body.includes(SCATTER_WG_DECLS) || !body.includes(SCATTER_BARRIER_COMPACT)) {
      throw new Error('scatter.wgsl subgroup compaction anchor not found');
    }
    body = body
      .replace(`${SCATTER_WG_DECLS}\n`, '')
      .replace(SCATTER_BARRIER_COMPACT, SCATTER_SUBGROUP_COMPACT);
  }
  const aliases = useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL;
  const header = useSubgroups ? `enable subgroups;\n${aliases}` : aliases;
  return composeWgsl(header, FRAME_UNIFORMS_WGSL, SEASON_LOOK_WGSL, HIZ_OCCLUSION_WGSL, body);
}

export const GROUNDCOVER_SCATTER_SHADER_WGSL = buildGroundCoverScatterShaderWgsl(false, false);
export const GROUNDCOVER_SCATTER_SHADER_F16_WGSL = buildGroundCoverScatterShaderWgsl(true, false);
export const GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL = buildGroundCoverScatterShaderWgsl(
  false,
  true,
);
export const GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL = buildGroundCoverScatterShaderWgsl(
  true,
  true,
);

/** Composes rock.wgsl with optional shader-f16, FrameUniforms, octahedral normals, ambientAt, and shadowAt hooks (`vsRock` + `fsRock`). */
export function buildGroundCoverRockShaderWgsl(useF16 = false): string {
  const prepassIdx = rockWgsl.indexOf('fn vsRockPrepass');
  const litRock =
    prepassIdx >= 0
      ? rockWgsl.slice(0, rockWgsl.lastIndexOf('@vertex', prepassIdx)).trimEnd()
      : rockWgsl;
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    OCTAHEDRAL_WGSL,
    ambientSampleWgsl(AMBIENT_BIND_GROUP),
    shadowAtWgsl(1, useF16),
    litRock,
  );
}

/** Slim prepass-only WGSL for procedural rocks (`vsRockPrepass` + `fsRockPrepass`). */
export function buildGroundCoverRockPrepassShaderWgsl(useF16 = false): string {
  const litStart = rockWgsl.indexOf('// @rock-lit-begin');
  const litEnd = rockWgsl.indexOf('// @rock-lit-end');
  if (litStart < 0 || litEnd < litStart) {
    throw new Error('rock.wgsl @rock-lit markers not found');
  }
  const rockPrepassOnly =
    rockWgsl.slice(0, litStart) + rockWgsl.slice(litEnd + '// @rock-lit-end'.length);
  return composeWgsl(
    useF16 ? GROUNDCOVER_F16_ALIASES_WGSL : GROUNDCOVER_F32_ALIASES_WGSL,
    FRAME_UNIFORMS_WGSL,
    OCTAHEDRAL_WGSL,
    rockPrepassOnly,
  );
}

export const GROUNDCOVER_ROCK_SHADER_WGSL = buildGroundCoverRockShaderWgsl(false);
export const GROUNDCOVER_ROCK_SHADER_F16_WGSL = buildGroundCoverRockShaderWgsl(true);
export const GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL = buildGroundCoverRockPrepassShaderWgsl(false);
export const GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL = buildGroundCoverRockPrepassShaderWgsl(true);

/** Creates a 1x1 `r32float` `0.0` (far/sky) fallback Hi-Z texture so unbound callers stay zero-cost. */
export function createFallbackHiZTexture(device: GPUDevice): {
  texture: GPUTexture;
  view: GPUTextureView;
} {
  const texture = device.createTexture({
    label: 'groundcover.hiz-fallback',
    size: [1, 1],
    format: 'r32float',
    usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
  });
  device.queue.writeTexture(
    { texture },
    new Float32Array([0]),
    { bytesPerRow: 4 },
    { width: 1, height: 1 },
  );
  return { texture, view: texture.createView() };
}

/** Ring-curved camera-relative root point matching `scatter.wgsl` (`ringCamRelPos`). */
export function computeGroundCoverCamRelCenter(
  toRootS: number,
  toRootU: number,
  groundH: number,
  dh: number,
  ringRadiusM: number,
): [number, number, number] {
  const r = Math.max(1000, ringRadiusM);
  const theta = toRootS / r;
  const s1 = 1 - theta * theta * (1 / 6);
  const halfTheta = 0.5 * theta;
  const s2 = 1 - halfTheta * halfTheta * (1 / 6);
  const sinHalf = halfTheta * s2;
  return [
    toRootS * s1 - groundH * (theta * s1),
    toRootU,
    dh + toRootS * (s2 * sinHalf) - 2 * groundH * (sinHalf * sinHalf),
  ];
}

/**
 * Strictly conservative camera-relative AABB `[minX, minY, minZ, maxX, maxY, maxZ]`
 * enclosing a groundcover clump/reed/litter tuft including radial spread, terrain slope lift,
 * and full-amplitude wind tip sway.
 */
export function computeGroundCoverClumpAabb(
  toRootS: number,
  toRootU: number,
  groundH: number,
  dh: number,
  cellHeightM: number,
  slopeTan: number,
  ringRadiusM: number,
): [number, number, number, number, number, number] {
  const [cx, cy, cz] = computeGroundCoverCamRelCenter(toRootS, toRootU, groundH, dh, ringRadiusM);
  const sClamp = Math.min(4, Math.max(0, slopeTan));
  const padXY = 0.45 + 0.75 * Math.max(0, cellHeightM) + sClamp * 0.35;
  const padDown = 0.35 + sClamp * 0.35;
  const padUp = Math.max(0, cellHeightM) * 1.25 + 0.35;
  return [cx - padXY, cy - padXY, cz - padDown, cx + padXY, cy + padXY, cz + padUp];
}

/** Strictly conservative camera-relative AABB enclosing a sculpted rock instance (`radiusM`). */
export function computeGroundCoverRockAabb(
  toRootS: number,
  toRootU: number,
  groundH: number,
  dh: number,
  radiusM: number,
  ringRadiusM: number,
): [number, number, number, number, number, number] {
  const [cx, cy, cz] = computeGroundCoverCamRelCenter(toRootS, toRootU, groundH, dh, ringRadiusM);
  const r = Math.max(0, radiusM) * 1.6 + 0.25;
  return [cx - r, cy - r, cz - r, cx + r, cy + r, cz + r];
}

/** Packs `GroundCoverParams.hizConfig` (`x: mode (0 off, 1 viewProj, 2 prevViewProj), y: mip0W, z: mip0H, w: mipCount`). */
export function packGroundCoverHiZConfig(
  outF32: Float32Array,
  offsetFloats: number,
  enabled: boolean,
  usePrevViewProj: boolean,
  mip0Width: number,
  mip0Height: number,
  mipCount: number,
): void {
  const active =
    enabled &&
    Number.isFinite(mipCount) &&
    mipCount >= 1 &&
    Number.isFinite(mip0Width) &&
    mip0Width >= 1 &&
    Number.isFinite(mip0Height) &&
    mip0Height >= 1;
  outF32[offsetFloats] = active ? (usePrevViewProj ? 2 : 1) : 0;
  outF32[offsetFloats + 1] = active ? Math.floor(mip0Width) : 1;
  outF32[offsetFloats + 2] = active ? Math.floor(mip0Height) : 1;
  outF32[offsetFloats + 3] = active ? Math.min(32, Math.floor(mipCount)) : 0;
}

/** Reads compacted surviving clump & rock `instanceCount` values from GPU indirect draw buffers. */
export async function readGroundCoverInstanceCounts(
  device: GPUDevice,
  clumpIndirectBuffer: GPUBuffer,
  rockIndirectBuffer: GPUBuffer | null,
): Promise<{ clumps: number; rocks: number }> {
  const size = rockIndirectBuffer ? 8 : 4;
  const staging = device.createBuffer({
    label: 'groundcover.read-counts',
    size,
    usage: GPU_BUF_COPY_DST | GPU_BUF_MAP_READ,
  });
  let mapped = false;
  try {
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(clumpIndirectBuffer, 4, staging, 0, 4);
    if (rockIndirectBuffer) {
      enc.copyBufferToBuffer(rockIndirectBuffer, 4, staging, 4, 4);
    }
    device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPU_MAP_READ);
    mapped = true;
    const u32 = new Uint32Array(staging.getMappedRange());
    return {
      clumps: u32[0] ?? 0,
      rocks: rockIndirectBuffer ? (u32[1] ?? 0) : 0,
    };
  } finally {
    if (mapped) {
      try {
        staging.unmap();
      } catch {
        // Device lost during teardown.
      }
    }
    staging.destroy();
  }
}
