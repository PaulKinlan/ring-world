// Bind-group setup, reusable render descriptors, prepass/color draw recording, and teardown for `GroundCoverPass`.
import type { Quality } from '@arcward/core';
import { AMBIENT_BIND_GROUP } from '../ambient/resources.ts';
import { MAX_LOW_BOULDERS, MAX_LOW_PEBBLES } from './mesh.ts';
import {
  type GroundCoverGpuHandles,
  INDIRECT_ARGS_BYTES,
  ROCK_INSTANCE_BYTES,
} from './pass-shared.ts';
import type { GroundCoverTerrainSource } from './terrain-source.ts';

/** Preallocates reusable pass descriptors so `encode()` allocates nothing in steady state. */
export function createGroundCoverRenderPassDescriptors() {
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
    color,
    depth,
    depthReadOnly,
    passDesc: {
      label: 'groundcover',
      colorAttachments: [color],
      depthStencilAttachment: depth,
    } as GPURenderPassDescriptor,
    passDescEqual: {
      label: 'groundcover.equal',
      colorAttachments: [color],
      depthStencilAttachment: depthReadOnly,
    } as GPURenderPassDescriptor,
    computePassDesc: { label: 'groundcover cull' } as GPUComputePassDescriptor,
  };
}

/** Clears transient render target views stored on reusable descriptors. */
export function clearGroundCoverRenderPassViews(
  descs: ReturnType<typeof createGroundCoverRenderPassDescriptors>,
): void {
  const none = undefined as unknown as GPUTextureView;
  descs.color.view = none;
  descs.depth.view = none;
  descs.depthReadOnly.view = none;
}

/** Rebuilds render and compute bind groups when frame uniforms, terrain source, or Hi-Z view changes. */
export function ensureGroundCoverBindGroups(
  device: GPUDevice,
  gpu: GroundCoverGpuHandles,
  frameUniforms: GPUBuffer,
  source: GroundCoverTerrainSource,
  hizView: GPUTextureView | null,
): void {
  const resolvedHiZView = hizView ?? gpu.fallbackHiZView;
  if (
    !gpu.computeLayout ||
    !gpu.renderLayout ||
    !gpu.rockRenderLayout ||
    !gpu.paramsBuffer ||
    !gpu.clumpBuffer ||
    !gpu.rockBuffer ||
    !resolvedHiZView
  ) {
    return;
  }
  if (
    !gpu.renderBindGroup ||
    !gpu.rockRenderBindGroup ||
    !gpu.rockPebbleRenderBindGroup ||
    gpu.boundUniforms !== frameUniforms
  ) {
    gpu.renderBindGroup = device.createBindGroup({
      label: 'groundcover render',
      layout: gpu.renderLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: gpu.paramsBuffer } },
        { binding: 2, resource: { buffer: gpu.clumpBuffer } },
      ],
    });
    gpu.rockRenderBindGroup = device.createBindGroup({
      label: 'groundcover rock render',
      layout: gpu.rockRenderLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: gpu.rockBuffer } },
      ],
    });
    gpu.rockPebbleRenderBindGroup = device.createBindGroup({
      label: 'groundcover rock pebble render',
      layout: gpu.rockRenderLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        {
          binding: 1,
          resource: {
            buffer: gpu.rockBuffer,
            offset: MAX_LOW_BOULDERS * ROCK_INSTANCE_BYTES,
            size: MAX_LOW_PEBBLES * ROCK_INSTANCE_BYTES,
          },
        },
      ],
    });
  }
  if (
    gpu.computeBindGroup &&
    gpu.boundUniforms === frameUniforms &&
    gpu.boundSource === source &&
    gpu.boundGen === source.generation &&
    gpu.boundHiZView === resolvedHiZView
  ) {
    return;
  }
  if (!gpu.indirectBuffer || !gpu.rockIndirectBuffer || !gpu.sampler) return;
  gpu.computeBindGroup = device.createBindGroup({
    label: 'groundcover cull',
    layout: gpu.computeLayout,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: gpu.paramsBuffer } },
      { binding: 2, resource: source.heightView },
      { binding: 3, resource: source.slopeView },
      { binding: 4, resource: source.materialView },
      { binding: 5, resource: gpu.sampler },
      { binding: 6, resource: { buffer: gpu.clumpBuffer } },
      { binding: 7, resource: { buffer: gpu.indirectBuffer } },
      { binding: 8, resource: { buffer: gpu.rockBuffer } },
      { binding: 9, resource: { buffer: gpu.rockIndirectBuffer } },
      { binding: 10, resource: resolvedHiZView },
    ],
  });
  gpu.boundUniforms = frameUniforms;
  gpu.boundSource = source;
  gpu.boundGen = source.generation;
  gpu.boundHiZView = resolvedHiZView;
}

/** Encodes grass + rock opaque prepass draws into `pass`. */
export function recordGroundCoverPrepass(
  pass: GPURenderPassEncoder,
  gpu: GroundCoverGpuHandles,
  quality: Quality,
): void {
  if (
    !gpu.prepassPipeline ||
    !gpu.renderBindGroup ||
    !gpu.vertexBuffer ||
    !gpu.indexBuffer ||
    !gpu.indirectBuffer
  ) {
    return;
  }
  pass.setPipeline(gpu.prepassPipeline);
  pass.setBindGroup(0, gpu.renderBindGroup);
  pass.setVertexBuffer(0, gpu.vertexBuffer);
  pass.setIndexBuffer(gpu.indexBuffer, 'uint16');
  pass.drawIndexedIndirect(gpu.indirectBuffer, 0);

  if (
    gpu.rockPipelines &&
    gpu.rockRenderBindGroup &&
    gpu.rockVertexBuffer &&
    gpu.rockIndexBuffer &&
    gpu.rockIndirectBuffer
  ) {
    pass.setVertexBuffer(0, gpu.rockVertexBuffer);
    pass.setIndexBuffer(gpu.rockIndexBuffer, 'uint16');
    pass.setPipeline(gpu.rockPipelines.prepass);
    pass.setBindGroup(0, gpu.rockRenderBindGroup);
    pass.drawIndexedIndirect(gpu.rockIndirectBuffer, 0);
    if (quality !== 'high' && gpu.rockPebbleRenderBindGroup) {
      pass.setPipeline(gpu.rockPipelines.pebblePrepass);
      pass.setBindGroup(0, gpu.rockPebbleRenderBindGroup);
      pass.drawIndexedIndirect(gpu.rockIndirectBuffer, INDIRECT_ARGS_BYTES);
    }
  }
}

/** Encodes grass + rock color draws into `rpass` with shadow and ambient bind groups. */
export function recordGroundCoverDraws(
  rpass: GPURenderPassEncoder,
  gpu: GroundCoverGpuHandles,
  quality: Quality,
  grassPipe: GPURenderPipeline,
  rockPipe: GPURenderPipeline | null,
  pebblePipe: GPURenderPipeline | null,
  shadowBg: GPUBindGroup,
  ambientBg: GPUBindGroup,
  vertexBuffer: GPUBuffer,
  indexBuffer: GPUBuffer,
  indirectBuffer: GPUBuffer,
): void {
  if (!gpu.renderBindGroup) return;
  rpass.setPipeline(grassPipe);
  rpass.setBindGroup(0, gpu.renderBindGroup);
  rpass.setBindGroup(1, shadowBg);
  rpass.setBindGroup(AMBIENT_BIND_GROUP, ambientBg);
  rpass.setVertexBuffer(0, vertexBuffer);
  rpass.setIndexBuffer(indexBuffer, 'uint16');
  rpass.drawIndexedIndirect(indirectBuffer, 0);

  if (
    rockPipe &&
    gpu.rockRenderBindGroup &&
    gpu.rockVertexBuffer &&
    gpu.rockIndexBuffer &&
    gpu.rockIndirectBuffer
  ) {
    rpass.setBindGroup(1, shadowBg);
    rpass.setBindGroup(AMBIENT_BIND_GROUP, ambientBg);
    rpass.setVertexBuffer(0, gpu.rockVertexBuffer);
    rpass.setIndexBuffer(gpu.rockIndexBuffer, 'uint16');
    rpass.setPipeline(rockPipe);
    rpass.setBindGroup(0, gpu.rockRenderBindGroup);
    rpass.drawIndexedIndirect(gpu.rockIndirectBuffer, 0);
    if (quality !== 'high' && pebblePipe && gpu.rockPebbleRenderBindGroup) {
      rpass.setPipeline(pebblePipe);
      rpass.setBindGroup(0, gpu.rockPebbleRenderBindGroup);
      rpass.drawIndexedIndirect(gpu.rockIndirectBuffer, INDIRECT_ARGS_BYTES);
    }
  }
}

/** Destroys GPU buffers, textures, bind groups, and pipelines owned by `gpu`. */
export function destroyGroundCoverGpuHandles(gpu: GroundCoverGpuHandles): void {
  gpu.vertexBuffer?.destroy();
  gpu.vertexBuffer = null;
  gpu.indexBuffer?.destroy();
  gpu.indexBuffer = null;
  gpu.rockVertexBuffer?.destroy();
  gpu.rockVertexBuffer = null;
  gpu.rockIndexBuffer?.destroy();
  gpu.rockIndexBuffer = null;
  gpu.paramsBuffer?.destroy();
  gpu.paramsBuffer = null;
  gpu.clumpBuffer?.destroy();
  gpu.clumpBuffer = null;
  gpu.indirectBuffer?.destroy();
  gpu.indirectBuffer = null;
  gpu.rockBuffer?.destroy();
  gpu.rockBuffer = null;
  gpu.rockIndirectBuffer?.destroy();
  gpu.rockIndirectBuffer = null;
  gpu.computePipeline = null;
  gpu.renderPipeline = null;
  gpu.renderPipelineEqual = null;
  gpu.prepassPipeline = null;
  gpu.rockPipelines = null;
  gpu.usingF16 = false;
  gpu.usingSubgroupScatter = false;
  gpu.computeLayout = null;
  gpu.renderLayout = null;
  gpu.rockRenderLayout = null;
  gpu.computeBindGroup = null;
  gpu.renderBindGroup = null;
  gpu.rockRenderBindGroup = null;
  gpu.rockPebbleRenderBindGroup = null;
  gpu.shadows?.release();
  gpu.shadows = null;
  gpu.ambient?.release();
  gpu.ambient = null;
  gpu.sampler = null;
  gpu.fallbackHiZTex?.destroy();
  gpu.fallbackHiZTex = null;
  gpu.fallbackHiZView = null;
  gpu.boundUniforms = null;
  gpu.boundSource = null;
  gpu.boundGen = -1;
  gpu.boundHiZView = null;
}
