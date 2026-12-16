// Bind-group lifecycle, indirect draw recording, and GPU handle teardown for `TreePass`.
import { BAND_BIT_FULL, BAND_BIT_IMPOSTOR, BAND_BIT_SIMPLE } from './bands.ts';
import { createTreeMeshBindGroup } from './frond-cards.ts';
import { createTreeCullBindGroup, type TreeHiZSource } from './hiz-cull.ts';
import type { ImpostorAtlas } from './impostors.ts';
import { MAX_TREE_VARIANTS } from './meshes.ts';
import { TREE_AMBIENT_BIND_GROUP } from './pass-shaders.ts';
import {
  IMPOSTOR_INDEXED_ARG_BASE_BYTES,
  IMPOSTOR_INDEXED_ARG_STRIDE_BYTES,
  MESH_ARG_STRIDE_BYTES,
  MESH_BUCKET_COUNT,
  type TreeGpuHandles,
  variantActive,
} from './pass-shared.ts';

interface TreeRenderPassDescriptors {
  readonly dynOffset: [number];
  readonly color: GPURenderPassColorAttachment;
  readonly depth: GPURenderPassDepthStencilAttachment;
  readonly depthReadOnly: GPURenderPassDepthStencilAttachment;
  readonly passDesc: GPURenderPassDescriptor;
  readonly passDescReadOnly: GPURenderPassDescriptor;
  readonly computeDesc: GPUComputePassDescriptor;
}

/** Preallocates reusable render/compute pass descriptors so `encode()` allocates nothing per frame. */
export function createTreeRenderPassDescriptors(): TreeRenderPassDescriptors {
  const color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  return {
    dynOffset: [0],
    color,
    depth,
    depthReadOnly,
    passDesc: { label: 'trees', colorAttachments: [color], depthStencilAttachment: depth },
    passDescReadOnly: {
      label: 'trees',
      colorAttachments: [color],
      depthStencilAttachment: depthReadOnly,
    },
    computeDesc: { label: 'trees cull' },
  };
}

/** Clears transient frame texture views on `TreeRenderPassDescriptors` after encoding or destroy. */
export function clearTreeRenderPassViews(descs: TreeRenderPassDescriptors): void {
  const none = undefined as unknown as GPUTextureView;
  descs.color.view = none;
  descs.depth.view = none;
  descs.depthReadOnly.view = none;
}

export interface TreePreparedMasks {
  bandMask: number;
  variantCount: number;
  fullMaskLo: number;
  fullMaskHi: number;
  simpleMaskLo: number;
  simpleMaskHi: number;
  impostorMaskLo: number;
  impostorMaskHi: number;
}

/** Rebuilds per-frame cull, mesh, and impostor bind groups when uniforms, pool, atlas, Hi-Z, or fronds change. */
export function ensureTreeBindGroups(
  device: GPUDevice,
  gpu: TreeGpuHandles,
  frameUniforms: GPUBuffer,
  impostors: ImpostorAtlas,
  hizCullEnabled: boolean,
  hizSource: TreeHiZSource | null,
): void {
  const uniformsChanged = gpu.boundUniforms !== frameUniforms;
  const poolChanged = gpu.boundPoolGen !== gpu.poolGen;
  const atlasChanged = gpu.boundAtlasGen !== impostors.generation;
  const hizView =
    (hizCullEnabled && hizSource ? hizSource.textureView : null) ?? gpu.fallbackHiZView;
  const hizChanged = gpu.boundHiZView !== hizView;
  const frondCards = gpu.frondCards;
  const frondChanged = gpu.boundFrondGen !== (frondCards?.generation ?? -1);
  if (
    !uniformsChanged &&
    !poolChanged &&
    !atlasChanged &&
    !hizChanged &&
    !frondChanged &&
    gpu.cullBindGroup &&
    gpu.meshBindGroup
  ) {
    return;
  }

  if (
    (uniformsChanged || poolChanged || hizChanged || !gpu.cullBindGroup) &&
    hizView &&
    gpu.cullBgl &&
    gpu.cullConfigBuffer &&
    gpu.variantTableBuffer &&
    gpu.cullTilesBuffer &&
    gpu.chunksBuffer &&
    gpu.packedPoolBuffer &&
    gpu.countersBuffer &&
    gpu.indirectArgsBuffer &&
    gpu.visibleInstancesBuffer &&
    gpu.treeParamsBuffer &&
    gpu.visibleAuxBuffer
  ) {
    gpu.cullBindGroup = createTreeCullBindGroup(device, gpu.cullBgl, {
      frameUniforms,
      cullConfig: gpu.cullConfigBuffer,
      variantTable: gpu.variantTableBuffer,
      cullTiles: gpu.cullTilesBuffer,
      chunks: gpu.chunksBuffer,
      packedPool: gpu.packedPoolBuffer,
      counters: gpu.countersBuffer,
      indirectArgs: gpu.indirectArgsBuffer,
      visibleInstances: gpu.visibleInstancesBuffer,
      treeParams: gpu.treeParamsBuffer,
      visibleAux: gpu.visibleAuxBuffer,
      hizView,
    });
    gpu.boundHiZView = hizView;
  }

  if (
    (uniformsChanged || frondChanged || !gpu.meshBindGroup) &&
    gpu.meshBgl &&
    gpu.treeParamsBuffer &&
    gpu.speciesPaletteBuffer &&
    gpu.countersBuffer &&
    gpu.visibleInstancesBuffer &&
    gpu.visibleAuxBuffer &&
    frondCards &&
    gpu.speciesFrondMetaBuffer
  ) {
    gpu.meshBindGroup = createTreeMeshBindGroup(device, gpu.meshBgl, {
      frameUniforms,
      treeParams: gpu.treeParamsBuffer,
      speciesPalette: gpu.speciesPaletteBuffer,
      counters: gpu.countersBuffer,
      visibleInstances: gpu.visibleInstancesBuffer,
      visibleAux: gpu.visibleAuxBuffer,
      frondCards,
      frondMetaBuffer: gpu.speciesFrondMetaBuffer,
    });
    gpu.boundFrondGen = frondCards.generation;
  }

  if (
    (uniformsChanged || atlasChanged || !gpu.impostorBindGroup) &&
    gpu.impostorBgl &&
    gpu.treeParamsBuffer &&
    gpu.speciesPaletteBuffer &&
    gpu.countersBuffer &&
    gpu.visibleInstancesBuffer &&
    gpu.sampler &&
    gpu.visibleAuxBuffer
  ) {
    gpu.impostorBindGroup = device.createBindGroup({
      label: 'trees impostor',
      layout: gpu.impostorBgl,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: gpu.treeParamsBuffer } },
        { binding: 2, resource: { buffer: gpu.countersBuffer } },
        { binding: 3, resource: { buffer: gpu.visibleInstancesBuffer } },
        { binding: 4, resource: impostors.albedoView },
        { binding: 5, resource: impostors.normalDepthView },
        { binding: 6, resource: gpu.sampler },
        { binding: 7, resource: { buffer: gpu.visibleAuxBuffer } },
        { binding: 8, resource: { buffer: gpu.speciesPaletteBuffer } },
      ],
    });
  }

  gpu.boundUniforms = frameUniforms;
  gpu.boundPoolGen = gpu.poolGen;
  gpu.boundAtlasGen = impostors.generation;
}

/** Encodes front-to-back instanced LOD draws (full mesh, simplified mesh, and indexed impostor quads). */
export function recordTreeDraws(
  rpass: GPURenderPassEncoder,
  gpu: TreeGpuHandles,
  masks: Readonly<TreePreparedMasks>,
  bucketStrideBytes: number,
  dynOffset: [number],
  opaquePipeline: GPURenderPipeline,
  fadePipeline: GPURenderPipeline,
  impostorPipeline: GPURenderPipeline,
  isPrepass = false,
  drawOpaque = true,
  drawDiscard = true,
): void {
  const meshes = gpu.meshes;
  const impostors = gpu.impostors;
  const indirect = gpu.indirectArgsBuffer;
  if (!meshes || !impostors || !indirect || !gpu.bucketBindGroup) return;
  const {
    bandMask: frameBandMask,
    variantCount,
    fullMaskLo,
    fullMaskHi,
    simpleMaskLo,
    simpleMaskHi,
    impostorMaskLo,
    impostorMaskHi,
  } = masks;
  const slots = meshes.atlas.slots;
  let shadowBg: GPUBindGroup | null = null;
  let ambientBg: GPUBindGroup | null = null;
  if (!isPrepass) {
    const shadows = gpu.shadows;
    const ambient = gpu.ambient;
    if (!shadows || !ambient) return;
    shadows.flush();
    shadowBg = shadows.bindGroup;
    ambientBg = ambient.bindGroup;
  }

  if (
    (drawOpaque || drawDiscard) &&
    (frameBandMask & (BAND_BIT_FULL | BAND_BIT_SIMPLE)) !== 0 &&
    gpu.meshBindGroup
  ) {
    rpass.setBindGroup(0, gpu.meshBindGroup);
    if (shadowBg && ambientBg) {
      rpass.setBindGroup(2, shadowBg);
      rpass.setBindGroup(TREE_AMBIENT_BIND_GROUP, ambientBg);
    }
    rpass.setVertexBuffer(0, meshes.vertexBuffer);
    rpass.setIndexBuffer(meshes.indexBuffer, 'uint32');

    if (drawOpaque) {
      const frondCutoutFull =
        opaquePipeline !== fadePipeline && (gpu.frondCards?.state().loadedLayers ?? 0) > 0;
      if ((frameBandMask & BAND_BIT_FULL) !== 0) {
        rpass.setPipeline(frondCutoutFull ? fadePipeline : opaquePipeline);
        for (let v = 0; v < variantCount; v++) {
          if (!variantActive(v, fullMaskLo, fullMaskHi)) continue;
          const alloc = slots[v];
          if (!alloc?.ready || alloc.lod0IndexCount === 0) continue;
          dynOffset[0] = v * bucketStrideBytes;
          rpass.setBindGroup(1, gpu.bucketBindGroup, dynOffset);
          rpass.drawIndexedIndirect(indirect, v * MESH_ARG_STRIDE_BYTES);
        }
      }
      if ((frameBandMask & BAND_BIT_SIMPLE) !== 0) {
        // Opaque Band 1 (LOD1) always stays on the discard-free opaquePipeline (`0` frond taps).
        rpass.setPipeline(opaquePipeline);
        for (let v = 0; v < variantCount; v++) {
          if (!variantActive(v, simpleMaskLo, simpleMaskHi)) continue;
          const alloc = slots[v];
          if (!alloc?.ready || alloc.lod1IndexCount === 0) continue;
          const bucket = MAX_TREE_VARIANTS + v;
          dynOffset[0] = bucket * bucketStrideBytes;
          rpass.setBindGroup(1, gpu.bucketBindGroup, dynOffset);
          rpass.drawIndexedIndirect(indirect, bucket * MESH_ARG_STRIDE_BYTES);
        }
      }
    }

    if (drawDiscard) {
      // Narrow 20% cross-fade ramps rendered after opaque geometry with complementary IGN dither.
      if (!drawOpaque || fadePipeline !== opaquePipeline) {
        rpass.setPipeline(fadePipeline);
      }
      if ((frameBandMask & BAND_BIT_FULL) !== 0) {
        for (let v = 0; v < variantCount; v++) {
          if (!variantActive(v, fullMaskLo, fullMaskHi)) continue;
          const alloc = slots[v];
          if (!alloc?.ready || alloc.lod0IndexCount === 0) continue;
          const bucket = MAX_TREE_VARIANTS * 2 + v;
          dynOffset[0] = bucket * bucketStrideBytes;
          rpass.setBindGroup(1, gpu.bucketBindGroup, dynOffset);
          rpass.drawIndexedIndirect(indirect, bucket * MESH_ARG_STRIDE_BYTES);
        }
      }
      if ((frameBandMask & BAND_BIT_SIMPLE) !== 0) {
        for (let v = 0; v < variantCount; v++) {
          if (!variantActive(v, simpleMaskLo, simpleMaskHi)) continue;
          const alloc = slots[v];
          if (!alloc?.ready || alloc.lod1IndexCount === 0) continue;
          const bucket = MAX_TREE_VARIANTS * 3 + v;
          dynOffset[0] = bucket * bucketStrideBytes;
          rpass.setBindGroup(1, gpu.bucketBindGroup, dynOffset);
          rpass.drawIndexedIndirect(indirect, bucket * MESH_ARG_STRIDE_BYTES);
        }
      }
    }
  }

  if (
    drawDiscard &&
    (frameBandMask & BAND_BIT_IMPOSTOR) !== 0 &&
    impostors.queue.readyCount > 0 &&
    gpu.impostorBindGroup &&
    gpu.impostorIndexBuffer
  ) {
    rpass.setPipeline(impostorPipeline);
    rpass.setBindGroup(0, gpu.impostorBindGroup);
    if (shadowBg && ambientBg) {
      rpass.setBindGroup(2, shadowBg);
      rpass.setBindGroup(TREE_AMBIENT_BIND_GROUP, ambientBg);
    }
    // Indexed 4-corner quads run the heavy per-instance impostor vertex shader 4 times per
    // billboard instead of 6, drawing the same two triangles as the old 6-vertex list.
    rpass.setIndexBuffer(gpu.impostorIndexBuffer, 'uint16');
    for (let v = 0; v < variantCount; v++) {
      if (!variantActive(v, impostorMaskLo, impostorMaskHi)) continue;
      if (!impostors.queue.isReady(v)) continue;
      const bucket = MESH_BUCKET_COUNT + v;
      dynOffset[0] = bucket * bucketStrideBytes;
      rpass.setBindGroup(1, gpu.bucketBindGroup, dynOffset);
      rpass.drawIndexedIndirect(
        indirect,
        IMPOSTOR_INDEXED_ARG_BASE_BYTES + v * IMPOSTOR_INDEXED_ARG_STRIDE_BYTES,
      );
    }
  }
}

/** Releases all GPU buffers, textures, bind groups, and pipelines held on `gpu`. */
export function destroyTreeGpuResources(gpu: TreeGpuHandles): void {
  gpu.usingF16 = false;
  gpu.cullUsingF16 = false;
  gpu.unregisterShadowCaster?.();
  gpu.unregisterShadowCaster = null;
  gpu.shadowCaster?.destroy();
  gpu.shadowCaster = null;
  gpu.meshes?.destroy();
  gpu.meshes = null;
  gpu.impostors?.destroy();
  gpu.impostors = null;
  gpu.retirePoolPrev?.destroy();
  gpu.retirePoolPrev = null;
  gpu.retirePoolNow?.destroy();
  gpu.retirePoolNow = null;
  gpu.packedPoolBuffer?.destroy();
  gpu.packedPoolBuffer = null;
  gpu.cullConfigBuffer?.destroy();
  gpu.cullConfigBuffer = null;
  gpu.variantTableBuffer?.destroy();
  gpu.variantTableBuffer = null;
  gpu.cullTilesBuffer?.destroy();
  gpu.cullTilesBuffer = null;
  gpu.chunksBuffer?.destroy();
  gpu.chunksBuffer = null;
  gpu.countersBuffer?.destroy();
  gpu.countersBuffer = null;
  gpu.indirectArgsBuffer?.destroy();
  gpu.indirectArgsBuffer = null;
  gpu.impostorIndexBuffer?.destroy();
  gpu.impostorIndexBuffer = null;
  gpu.visibleInstancesBuffer?.destroy();
  gpu.visibleInstancesBuffer = null;
  gpu.visibleAuxBuffer?.destroy();
  gpu.visibleAuxBuffer = null;
  gpu.speciesPaletteBuffer?.destroy();
  gpu.speciesPaletteBuffer = null;
  gpu.speciesFrondMetaBuffer?.destroy();
  gpu.speciesFrondMetaBuffer = null;
  gpu.frondStreamAc?.abort();
  gpu.frondStreamAc = null;
  gpu.frondCards?.destroy();
  gpu.frondCards = null;
  gpu.boundFrondGen = -1;
  gpu.treeParamsBuffer?.destroy();
  gpu.treeParamsBuffer = null;
  gpu.bucketUniformBuffer?.destroy();
  gpu.bucketUniformBuffer = null;
  gpu.fallbackHiZTex?.destroy();
  gpu.fallbackHiZTex = null;
  gpu.fallbackHiZView = null;
  gpu.boundHiZView = null;
  gpu.sampler = null;
  gpu.cullBgl = null;
  gpu.meshBgl = null;
  gpu.impostorBgl = null;
  gpu.bucketBgl = null;
  gpu.cullBindGroup = null;
  gpu.meshBindGroup = null;
  gpu.shadows?.release();
  gpu.shadows = null;
  gpu.ambient?.release();
  gpu.ambient = null;
  gpu.impostorBindGroup = null;
  gpu.bucketBindGroup = null;
  gpu.clearPipeline = null;
  gpu.countPipeline = null;
  gpu.prefixPipeline = null;
  gpu.scatterPipeline = null;
  gpu.meshOpaquePipeline = null;
  gpu.meshFadePipeline = null;
  gpu.impostorPipeline = null;
  gpu.meshOpaqueEqualPipeline = null;
  gpu.impostorEqualPipeline = null;
  gpu.meshOpaquePrepassPipeline = null;
  gpu.meshFadePrepassPipeline = null;
  gpu.impostorPrepassPipeline = null;
  gpu.impostorPrepassFarPipeline = null;
  gpu.boundUniforms = null;
  gpu.boundPoolGen = -1;
  gpu.boundAtlasGen = -1;
}
