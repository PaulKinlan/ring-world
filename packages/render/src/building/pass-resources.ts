// GPU resource allocation, per-frame buffer synchronization, draw emission, and specialization key scanning.
import type { RingSpec } from '@arcward/core';
import type { AmbientResources } from '../ambient/resources.ts';
import type { ShadowResources } from '../shadows/resources.ts';
import type { createBuildingPackScratch } from './batch.ts';
import { buildAllBuildingMeshes } from './meshes.ts';
import {
  BUILDING_PARAMS_BYTES,
  BUILDING_SHADER_F16_WGSL,
  BUILDING_SHADER_WGSL,
  COLOR_TARGETS,
  DEPTH_STENCIL_STATE,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  GPU_USAGE_COPY_DST,
  GPU_USAGE_INDEX,
  GPU_USAGE_STORAGE,
  GPU_USAGE_UNIFORM,
  GPU_USAGE_VERTEX,
  PRIMITIVE_STATE,
  safeDestroy,
  safeRelease,
  VERTEX_BUFFERS,
} from './pass-shared.ts';
import {
  BUILDING_INSTANCE_BYTES,
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PART_COUNT,
  type BuildingMeshRange,
  type BuildingRenderBatch,
  type BuildingStateSnapshotLike,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';

type BuildingPackScratch = ReturnType<typeof createBuildingPackScratch>;

export interface BuildingGpuBuffers {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly instanceBuffer: GPUBuffer;
  readonly paramsBuffer: GPUBuffer;
  readonly meshRanges: readonly BuildingMeshRange[];
}

export function createBuildingBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'building',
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
}

export function createBuildingBindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  frameUniforms: GPUBuffer,
  paramsBuffer: GPUBuffer,
  instanceBuffer: GPUBuffer,
): GPUBindGroup {
  return device.createBindGroup({
    label: 'building-frame-group',
    layout,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: paramsBuffer } },
      { binding: 2, resource: { buffer: instanceBuffer } },
    ],
  });
}

export function allocateBuildingGpuBuffers(device: GPUDevice): BuildingGpuBuffers {
  let vertexBuffer: GPUBuffer | null = null;
  let indexBuffer: GPUBuffer | null = null;
  let instanceBuffer: GPUBuffer | null = null;
  let paramsBuffer: GPUBuffer | null = null;
  try {
    const meshes = buildAllBuildingMeshes();
    const vBytes = Math.ceil(meshes.vertices.byteLength / 4) * 4;
    const iBytes = Math.ceil(meshes.indices.byteLength / 4) * 4;

    vertexBuffer = device.createBuffer({
      label: 'building-vertices',
      size: vBytes,
      usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
    });
    device.queue.writeBuffer(
      vertexBuffer,
      0,
      meshes.vertices.buffer,
      meshes.vertices.byteOffset,
      meshes.vertices.byteLength,
    );

    indexBuffer = device.createBuffer({
      label: 'building-indices',
      size: iBytes,
      usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
    });
    device.queue.writeBuffer(
      indexBuffer,
      0,
      meshes.indices.buffer,
      meshes.indices.byteOffset,
      meshes.indices.byteLength,
    );

    instanceBuffer = device.createBuffer({
      label: 'building-instances',
      size: MAX_VISIBLE_BUILDINGS * BUILDING_INSTANCE_BYTES,
      usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
    });

    paramsBuffer = device.createBuffer({
      label: 'building-params',
      size: BUILDING_PARAMS_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });

    return {
      vertexBuffer,
      indexBuffer,
      instanceBuffer,
      paramsBuffer,
      meshRanges: meshes.ranges,
    };
  } catch (err) {
    safeDestroy(vertexBuffer);
    safeDestroy(indexBuffer);
    safeDestroy(instanceBuffer);
    safeDestroy(paramsBuffer);
    throw err;
  }
}

export function syncBuildingFrameBuffers(
  device: GPUDevice,
  scratch: BuildingPackScratch,
  instanceWords: Uint32Array,
  uploadedInstanceWords: Uint32Array,
  uploadedWordCount: number,
  visible: number,
  instanceBuffer: GPUBuffer,
  paramsData: Float32Array,
  paramsBuffer: GPUBuffer,
  drawDistanceM: number,
  reducedMotion: boolean,
  outSync: Int32Array,
): void {
  const wordCount = visible * BUILDING_INSTANCE_FLOATS;
  let instanceDirty = uploadedWordCount !== wordCount;
  if (!instanceDirty) {
    for (let i = 0; i < wordCount; i++) {
      if (instanceWords[i] !== uploadedInstanceWords[i]) {
        instanceDirty = true;
        break;
      }
    }
  }
  let nextUploadedWordCount = uploadedWordCount;
  let uploadedBytes = 0;
  if (instanceDirty) {
    const byteLength = wordCount * 4;
    device.queue.writeBuffer(
      instanceBuffer,
      0,
      scratch.instanceData.buffer,
      scratch.instanceData.byteOffset,
      byteLength,
    );
    uploadedInstanceWords.set(instanceWords.subarray(0, wordCount));
    nextUploadedWordCount = wordCount;
    uploadedBytes += byteLength;
  }

  // `paramsData` is a Float32Array: compare against f32-rounded values, or a draw distance
  // like 240 m (fadeStart 211.2 m, not exact in f32) would miss the cache every frame.
  const drawDist = Math.fround(drawDistanceM);
  const fadeStart = Math.fround(drawDistanceM * 0.88);
  const motionScale = reducedMotion ? 0 : 1;
  if (paramsData[0] !== drawDist || paramsData[1] !== fadeStart || paramsData[2] !== motionScale) {
    paramsData[0] = drawDist;
    paramsData[1] = fadeStart;
    paramsData[2] = motionScale;
    paramsData[3] = 0;
    device.queue.writeBuffer(paramsBuffer, 0, paramsData);
    uploadedBytes += BUILDING_PARAMS_BYTES;
  }

  outSync[0] = nextUploadedWordCount;
  outSync[1] = uploadedBytes;
}

export function encodeBuildingDraws(
  pass: GPURenderPassEncoder,
  meshRanges: readonly BuildingMeshRange[],
  scratch: BuildingPackScratch,
  solidVisible: number,
  activePipeline: GPURenderPipeline,
  ghostVisible: number,
  ghostPipeline: GPURenderPipeline | null,
  fallbackPipeline: GPURenderPipeline,
): number {
  let drawCalls = 0;
  if (solidVisible > 0) {
    pass.setPipeline(activePipeline);
    for (let p = 0; p < BUILDING_PART_COUNT; p++) {
      const count = scratch.partCounts[p] ?? 0;
      if (count <= 0) continue;
      const offset = scratch.partOffsets[p] ?? 0;
      const range = meshRanges[p];
      if (!range) continue;
      pass.drawIndexed(range.indexCount, count, range.firstIndex, range.baseVertex, offset);
      drawCalls++;
    }
  }

  if (ghostVisible > 0) {
    pass.setPipeline(ghostPipeline ?? fallbackPipeline);
    for (let p = 0; p < BUILDING_PART_COUNT; p++) {
      const count = scratch.ghostCounts[p] ?? 0;
      if (count <= 0) continue;
      const offset = scratch.ghostOffsets[p] ?? 0;
      const range = meshRanges[p];
      if (!range) continue;
      pass.drawIndexed(range.indexCount, count, range.firstIndex, range.baseVertex, offset);
      drawCalls++;
    }
  }
  return drawCalls;
}

export function computeBuildingSpecKey(
  batch: BuildingRenderBatch,
  ambient: AmbientResources,
  ring: RingSpec,
  drawDistanceM: number,
  scratch: BuildingPackScratch,
  visible: number,
): number {
  const hasAmbient = ambient.gtaoStrength > 0;
  const hasBeacon = (scratch.partCounts[4] ?? 0) > 0 || (scratch.partCounts[14] ?? 0) > 0;
  const largeRing = ring.radiusM >= 1e6 && drawDistanceM <= 1000;

  const needsPitchCheck = batch.pitchRad !== undefined;
  const needsScaleCheck =
    batch.scaleX !== undefined || batch.scaleY !== undefined || batch.scaleZ !== undefined;
  const needsWeatherCheck = batch.patina !== undefined || batch.weathering !== undefined;

  let hasPitch = false;
  let uniformScale = true;
  let hasWeathering = !needsWeatherCheck;

  if (needsPitchCheck || needsScaleCheck || needsWeatherCheck) {
    const data = scratch.instanceData;
    for (let i = 0; i < visible; i++) {
      const base = i * BUILDING_INSTANCE_FLOATS;
      if (!hasWeathering && (data[base + 13] ?? 0) > 1e-4) {
        hasWeathering = true;
      }
      if (needsPitchCheck && !hasPitch && Math.abs(data[base + 7] ?? 0) > 1e-6) {
        hasPitch = true;
      }
      if (needsScaleCheck && uniformScale) {
        const sx = data[base + 4] ?? 1;
        const sy = data[base + 5] ?? 1;
        const sz = data[base + 6] ?? 1;
        if (Math.abs(sx - sy) > 1e-5 || Math.abs(sx - sz) > 1e-5) {
          uniformScale = false;
        }
      }
      if (hasWeathering && (!needsPitchCheck || hasPitch) && (!needsScaleCheck || !uniformScale)) {
        break;
      }
    }
  }

  return (
    (hasAmbient ? 1 : 0) |
    (hasWeathering ? 2 : 0) |
    (hasBeacon ? 4 : 0) |
    (hasPitch ? 8 : 0) |
    (uniformScale ? 16 : 0) |
    (largeRing ? 32 : 0)
  );
}

async function compileMainPipeline(
  device: GPUDevice,
  pipeLayout: GPUPipelineLayout,
  useF16: boolean,
): Promise<{ mod: GPUShaderModule; pipeline: GPURenderPipeline }> {
  const mod = device.createShaderModule({
    label: useF16 ? 'building.f16' : 'building',
    code: useF16 ? BUILDING_SHADER_F16_WGSL : BUILDING_SHADER_WGSL,
  });
  const pipelineDesc: GPURenderPipelineDescriptor = {
    label: 'building',
    layout: pipeLayout,
    vertex: { module: mod, entryPoint: 'vsBuilding', buffers: VERTEX_BUFFERS },
    fragment: { module: mod, entryPoint: 'fsBuilding', targets: COLOR_TARGETS },
    primitive: PRIMITIVE_STATE,
    depthStencil: DEPTH_STENCIL_STATE,
  };
  const pipeline =
    typeof device.createRenderPipelineAsync === 'function'
      ? await device.createRenderPipelineAsync(pipelineDesc)
      : device.createRenderPipeline(pipelineDesc);
  return { mod, pipeline };
}

export function releaseBuildingGpuResources(
  vertexBuffer: GPUBuffer | null | undefined,
  indexBuffer: GPUBuffer | null | undefined,
  instanceBuffer: GPUBuffer | null | undefined,
  paramsBuffer: GPUBuffer | null | undefined,
  shadows: ShadowResources | null | undefined,
  ambient: AmbientResources | null | undefined,
): void {
  safeDestroy(vertexBuffer);
  safeDestroy(indexBuffer);
  safeDestroy(instanceBuffer);
  safeDestroy(paramsBuffer);
  safeRelease(shadows);
  safeRelease(ambient);
}

export function launchAsyncBuildingPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
  pendingSet: Set<Promise<void>>,
  isStale: () => boolean,
  onSuccess: (pipe: GPURenderPipeline) => void,
  onSettled?: () => void,
): void {
  if (typeof device.createRenderPipelineAsync !== 'function') return;
  const pending: Promise<void> = device.createRenderPipelineAsync(desc).then(
    (pipe) => {
      pendingSet.delete(pending);
      onSettled?.();
      if (isStale()) return;
      onSuccess(pipe);
    },
    () => {
      pendingSet.delete(pending);
      onSettled?.();
    },
  );
  pendingSet.add(pending);
}

export function normalizeBuildingBatchInput(
  batch: BuildingRenderBatch | BuildingStateSnapshotLike | null,
): BuildingRenderBatch | null {
  if (!batch) return null;
  if ('parts' in batch) {
    return batch.active === false ? null : batch.parts;
  }
  return batch;
}

export function sumBuildingVisibleParts(scratch: BuildingPackScratch, outCounts: Int32Array): void {
  let solidVisible = 0;
  let ghostVisible = 0;
  for (let p = 0; p < BUILDING_PART_COUNT; p++) {
    solidVisible += scratch.partCounts[p] ?? 0;
    ghostVisible += scratch.ghostCounts[p] ?? 0;
  }
  outCounts[0] = solidVisible;
  outCounts[1] = ghostVisible;
}

export async function compileBuildingMainPipelineWithFallback(
  device: GPUDevice,
  pipeLayout: GPUPipelineLayout,
  wantsF16: boolean,
  isStale: () => boolean,
): Promise<{ mod: GPUShaderModule; pipeline: GPURenderPipeline; usingF16: boolean }> {
  let usingF16 = wantsF16;
  let compiled: { mod: GPUShaderModule; pipeline: GPURenderPipeline };
  try {
    compiled = await compileMainPipeline(device, pipeLayout, wantsF16);
  } catch (err) {
    if (!wantsF16 || isStale()) {
      throw err;
    }
    usingF16 = false;
    compiled = await compileMainPipeline(device, pipeLayout, false);
  }
  return { mod: compiled.mod, pipeline: compiled.pipeline, usingF16 };
}
