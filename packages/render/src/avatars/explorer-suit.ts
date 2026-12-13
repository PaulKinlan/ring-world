// 3D Articulated Explorer Suit GPU rig for `ExplorerAvatarsPass` (`packages/render/src/avatars/`).
import { FRAME_UNIFORMS_WGSL, MODEL_VERTEX_LAYOUT, RENDER_TARGETS } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { decodeRuntimeGlb } from '../models/glb-decoder.ts';
import { type Ktx2Bc5Level, parseKtx2Bc5 } from '../terrain/materials/ktx2.ts';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import { AVATAR_INSTANCE_FLOATS, AVATAR_UNIFORM_BYTES, AVATAR_UNIFORM_FLOATS } from './avatars.ts';
import suitBodyWgsl from './explorer-suit.wgsl?raw';
import {
  EXPLORER_SUIT_GLB_MESHOPT_B64,
  EXPLORER_SUIT_MR_KTX2_B64,
  EXPLORER_SUIT_NORMAL_KTX2_B64,
} from './suit-bytes.ts';
import {
  AVATAR_SUIT_STORAGE_BYTES,
  AVATAR_SUIT_STORAGE_FLOATS,
  decodeBase64Bytes,
  decodeBc5ToRgba8,
  type ExplorerPartitionResult,
  type ExplorerPartitionScratch,
  writeDirtyF32,
} from './suit-partition.ts';

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;
const GPU_TEX_COPY_DST = 0x2;
const GPU_TEX_BINDING = 0x4;

const SUIT_F32_ALIASES = [
  'alias avf16 = f32;',
  'alias avvec2 = vec2<f32>;',
  'alias avvec3 = vec3<f32>;',
  'alias avvec4 = vec4<f32>;',
].join('\n');

const SUIT_F16_ALIASES = [
  'enable f16;',
  'alias avf16 = f16;',
  'alias avvec2 = vec2<f16>;',
  'alias avvec3 = vec3<f16>;',
  'alias avvec4 = vec4<f16>;',
].join('\n');

/** Builds the composed WGSL source for the 3D Explorer Suit (`f32` or `shader-f16`). */
export function buildExplorerSuitShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SUIT_F16_ALIASES : SUIT_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    suitBodyWgsl,
  );
}

export interface ExplorerSuitRig {
  readonly bindGroupLayout0: GPUBindGroupLayout;
  readonly bindGroupLayout1: GPUBindGroupLayout;
  readonly uniformBuffer: GPUBuffer;
  readonly storageBuffer: GPUBuffer;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly indexFormat: GPUIndexFormat;
  readonly lods: readonly { readonly firstIndex: number; readonly indexCount: number }[];
  readonly prepassPipeline: GPURenderPipeline;
  readonly depthWritePipeline: GPURenderPipeline;
  readonly roDepthPipeline: GPURenderPipeline;
  readonly depthlessPipeline: GPURenderPipeline;
  readonly reliefBindGroup: GPUBindGroup;
  readonly normalTex: GPUTexture;
  readonly mrTex: GPUTexture;
  encodeColor(
    rp: GPURenderPassEncoder,
    frameUniforms: GPUBuffer,
    useReadOnlyDepth: boolean,
    hasDepth: boolean,
    part: ExplorerPartitionResult,
  ): void;
  encodePrepass(
    rp: GPURenderPassEncoder,
    ctx: HifiFrameContext,
    part: ExplorerPartitionResult,
  ): void;
  uploadIfDirty(
    device: GPUDevice,
    scratch: ExplorerPartitionScratch,
    suitInstances: number,
  ): number;
  destroy(): void;
}

async function uploadReliefTexture(
  device: GPUDevice,
  ktx2B64: string,
  label: string,
  isNormal: boolean,
  useBc5: boolean,
): Promise<GPUTexture> {
  const parsed = await parseKtx2Bc5(decodeBase64Bytes(ktx2B64));
  const texUsage =
    ((globalThis as { GPUTextureUsage?: { TEXTURE_BINDING?: number; COPY_DST?: number } })
      .GPUTextureUsage?.TEXTURE_BINDING ?? GPU_TEX_BINDING) |
    ((globalThis as { GPUTextureUsage?: { COPY_DST?: number } }).GPUTextureUsage?.COPY_DST ??
      GPU_TEX_COPY_DST);
  const format: GPUTextureFormat = useBc5 ? 'bc5-rg-unorm' : 'rgba8unorm';
  const tex = device.createTexture({
    label,
    size: [parsed.width, parsed.height, 1],
    mipLevelCount: parsed.levelCount,
    format,
    usage: texUsage,
  });
  for (const lvl of parsed.levels as readonly Ktx2Bc5Level[]) {
    if (useBc5) {
      device.queue.writeTexture(
        { texture: tex, mipLevel: lvl.level },
        lvl.data,
        { offset: 0, bytesPerRow: lvl.bytesPerRow, rowsPerImage: lvl.blocksHigh },
        { width: lvl.blocksWide * 4, height: lvl.blocksHigh * 4, depthOrArrayLayers: 1 },
      );
    } else {
      const rgba = decodeBc5ToRgba8(lvl.data, lvl.width, lvl.height, isNormal);
      device.queue.writeTexture(
        { texture: tex, mipLevel: lvl.level },
        rgba,
        { offset: 0, bytesPerRow: lvl.width * 4, rowsPerImage: lvl.height },
        { width: lvl.width, height: lvl.height, depthOrArrayLayers: 1 },
      );
    }
  }
  return tex;
}

function compileSuitPipe(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

/** Initializes the 3D Explorer Suit GPU buffers, textures, and pipelines (`f16` with `f32` fallback). */
export async function createExplorerSuitRig(
  device: GPUDevice,
  useF16: boolean,
): Promise<ExplorerSuitRig> {
  const glbBytes = decodeBase64Bytes(EXPLORER_SUIT_GLB_MESHOPT_B64);
  const { model, interleavedVertexBytes } = decodeRuntimeGlb(glbBytes.buffer);
  if (!interleavedVertexBytes) {
    throw new Error('explorer-suit: decoded GLB missing interleaved vertex buffer');
  }
  const useBc5 =
    typeof device.features?.has === 'function' && device.features.has('texture-compression-bc');

  const g0 = device.createBindGroupLayout({
    label: 'explorer-suit-g0',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const g1 = device.createBindGroupLayout({
    label: 'explorer-suit-g1',
    entries: [
      { binding: 0, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [g0, g1] });

  const bufUsage = (extra: number) =>
    extra |
    ((globalThis as { GPUBufferUsage?: { COPY_DST?: number } }).GPUBufferUsage?.COPY_DST ??
      GPU_USAGE_COPY_DST);
  const uniformUsage = bufUsage(
    (globalThis as { GPUBufferUsage?: { UNIFORM?: number } }).GPUBufferUsage?.UNIFORM ??
      GPU_USAGE_UNIFORM,
  );
  const storageUsage = bufUsage(
    (globalThis as { GPUBufferUsage?: { STORAGE?: number } }).GPUBufferUsage?.STORAGE ??
      GPU_USAGE_STORAGE,
  );
  const vertexUsage = bufUsage(
    (globalThis as { GPUBufferUsage?: { VERTEX?: number } }).GPUBufferUsage?.VERTEX ??
      GPU_USAGE_VERTEX,
  );
  const indexUsage = bufUsage(
    (globalThis as { GPUBufferUsage?: { INDEX?: number } }).GPUBufferUsage?.INDEX ??
      GPU_USAGE_INDEX,
  );

  const vertexBuffer = device.createBuffer({
    label: 'explorer-suit-verts',
    size: Math.max(4, interleavedVertexBytes.byteLength),
    usage: vertexUsage,
  });
  device.queue.writeBuffer(
    vertexBuffer,
    0,
    interleavedVertexBytes.buffer,
    interleavedVertexBytes.byteOffset,
    interleavedVertexBytes.byteLength,
  );

  const vertCount = Math.floor(model.positions.length / 3);
  const useU16 = vertCount <= 65_535;
  const idxData = useU16 ? new Uint16Array(model.indices) : model.indices;
  const idxAlignedSize = Math.max(4, (idxData.byteLength + 3) & ~3);
  const indexBuffer = device.createBuffer({
    label: 'explorer-suit-idx',
    size: idxAlignedSize,
    usage: indexUsage,
  });
  const idxUpload = new Uint8Array(idxAlignedSize);
  idxUpload.set(new Uint8Array(idxData.buffer, idxData.byteOffset, idxData.byteLength), 0);
  device.queue.writeBuffer(indexBuffer, 0, idxUpload);

  const uniformBuffer = device.createBuffer({
    label: 'explorer-suit-uniforms',
    size: AVATAR_UNIFORM_BYTES,
    usage: uniformUsage,
  });
  const storageBuffer = device.createBuffer({
    label: 'explorer-suit-storage',
    size: AVATAR_SUIT_STORAGE_BYTES,
    usage: storageUsage,
  });

  const [normalTex, mrTex] = await Promise.all([
    uploadReliefTexture(
      device,
      EXPLORER_SUIT_NORMAL_KTX2_B64,
      'explorer-suit-normal',
      true,
      useBc5,
    ),
    uploadReliefTexture(device, EXPLORER_SUIT_MR_KTX2_B64, 'explorer-suit-mr', false, useBc5),
  ]);
  const sampler = device.createSampler({
    label: 'explorer-suit-sampler',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
  });
  const reliefBindGroup = device.createBindGroup({
    label: 'explorer-suit-relief-bg',
    layout: g1,
    entries: [
      { binding: 0, resource: normalTex.createView() },
      { binding: 1, resource: mrTex.createView() },
      { binding: 2, resource: sampler },
    ],
  });

  const shaderMod = device.createShaderModule({
    label: useF16 ? 'explorer-suit.f16' : 'explorer-suit',
    code: buildExplorerSuitShaderWgsl(useF16),
  });
  const vertexBufferLayout: GPUVertexBufferLayout = {
    arrayStride: MODEL_VERTEX_LAYOUT.strideBytes,
    attributes: MODEL_VERTEX_LAYOUT.attributes.map((a, idx) => ({
      shaderLocation: idx,
      offset: a.offset,
      format: a.format as GPUVertexFormat,
    })),
  };
  const baseDesc: GPURenderPipelineDescriptor = {
    label: 'explorer-suit',
    layout: pipeLayout,
    vertex: { module: shaderMod, entryPoint: 'vsSuit', buffers: [vertexBufferLayout] },
    fragment: {
      module: shaderMod,
      entryPoint: 'fsSuit',
      targets: [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ],
    },
    primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
  };
  const [depthlessPipeline, depthWritePipeline, roDepthPipeline, prepassPipeline] =
    await Promise.all([
      compileSuitPipe(device, { ...baseDesc, label: 'explorer-suit-depthless' }),
      compileSuitPipe(device, {
        ...baseDesc,
        label: 'explorer-suit-depth',
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
      }),
      compileSuitPipe(device, {
        ...baseDesc,
        label: 'explorer-suit-ro-depth',
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      }),
      compileSuitPipe(device, {
        ...baseDesc,
        label: 'explorer-suit-prepass',
        fragment: {
          module: shaderMod,
          entryPoint: 'fsSuitPrepass',
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater-equal',
        },
      }),
    ]);

  let uniformsUploaded = false;
  let lastStorageFloats = -1;
  const lastUniforms = new Float32Array(AVATAR_UNIFORM_FLOATS);
  const lastStorage = new Float32Array(AVATAR_SUIT_STORAGE_FLOATS);
  let boundFrame: GPUBuffer | null = null;
  let bindGroup0: GPUBindGroup | null = null;

  const ensureBg0 = (frameUniforms: GPUBuffer): GPUBindGroup => {
    if (!bindGroup0 || boundFrame !== frameUniforms) {
      bindGroup0 = device.createBindGroup({
        label: 'explorer-suit-g0-bg',
        layout: g0,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: { buffer: storageBuffer } },
        ],
      });
      boundFrame = frameUniforms;
    }
    return bindGroup0;
  };

  const drawLods = (rp: GPURenderPassEncoder, part: ExplorerPartitionResult): void => {
    rp.setVertexBuffer(0, vertexBuffer);
    rp.setIndexBuffer(indexBuffer, useU16 ? 'uint16' : 'uint32');
    for (let lvl = 0; lvl < 3; lvl++) {
      const cnt = part.lodCounts[lvl] ?? 0;
      if (cnt <= 0) continue;
      const range = model.lods[lvl] ?? model.lods[0];
      if (!range || range.indexCount <= 0) continue;
      rp.drawIndexed(range.indexCount, cnt, range.firstIndex, 0, part.lodStarts[lvl] ?? 0);
    }
  };

  return {
    bindGroupLayout0: g0,
    bindGroupLayout1: g1,
    uniformBuffer,
    storageBuffer,
    vertexBuffer,
    indexBuffer,
    indexFormat: useU16 ? 'uint16' : 'uint32',
    lods: model.lods,
    prepassPipeline,
    depthWritePipeline,
    roDepthPipeline,
    depthlessPipeline,
    reliefBindGroup,
    normalTex,
    mrTex,
    uploadIfDirty(dev, scratch, suitInstances) {
      const uBytes = writeDirtyF32(
        dev,
        uniformBuffer,
        scratch.suitUniforms,
        lastUniforms,
        AVATAR_UNIFORM_FLOATS,
        !uniformsUploaded,
      );
      uniformsUploaded = true;
      const sFloats = suitInstances * AVATAR_INSTANCE_FLOATS;
      const sBytes = writeDirtyF32(
        dev,
        storageBuffer,
        scratch.suitStorage,
        lastStorage,
        sFloats,
        sFloats !== lastStorageFloats,
      );
      lastStorageFloats = sFloats;
      return uBytes + sBytes;
    },
    encodeColor(rp, frameUniforms, useReadOnlyDepth, hasDepth, part) {
      if (part.suitInstances <= 0) return;
      const pipe = !hasDepth
        ? depthlessPipeline
        : useReadOnlyDepth
          ? roDepthPipeline
          : depthWritePipeline;
      rp.setPipeline(pipe);
      rp.setBindGroup(0, ensureBg0(frameUniforms));
      rp.setBindGroup(1, reliefBindGroup);
      drawLods(rp, part);
    },
    encodePrepass(rp, ctx, part) {
      if (part.suitInstances <= 0 || !ctx.frameUniforms) return;
      const targets = ctx.targets;
      applySharedColorViewport(
        rp,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(prepassPipeline);
      rp.setBindGroup(0, ensureBg0(ctx.frameUniforms));
      rp.setBindGroup(1, reliefBindGroup);
      drawLods(rp, part);
    },
    destroy() {
      try {
        uniformBuffer.destroy();
        storageBuffer.destroy();
        vertexBuffer.destroy();
        indexBuffer.destroy();
        normalTex.destroy();
        mrTex.destroy();
      } catch {
        // Ignore teardown errors on already-destroyed devices.
      }
    },
  };
}
