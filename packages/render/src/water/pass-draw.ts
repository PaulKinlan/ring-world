// GPU bind-group caching, submersion calculation, prepass/lit/motion-reactive draw submission.

import { sceneDepthView } from '../frame/scene-depth.ts';
import { ringFraction } from '../frame/view.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import type { WaterMotionReactiveHelper } from './motion-reactive.ts';
import { resolvePrepassWaterPipeline } from './pass-pipelines.ts';
import {
  DEFAULT_BANDED_STRIP,
  type WaterBatchCounts,
  type WaterFrameContext,
  type WaterGpuResources,
  waterOneillBandPairCount,
} from './pass-shared.ts';
import { drawWaterLitMesh } from './shaders.ts';
import type { GpuWaterTileCache } from './tiles.ts';

/** Ensures the 2-slot cached main water bind group matches live views and buffers. */
export function ensureWaterMainBindGroup(
  device: GPUDevice,
  res: WaterGpuResources,
  uniforms: GPUBuffer,
  cache: GpuWaterTileCache,
  sceneCopy: GPUTextureView,
  reflection: GPUTextureView,
  probe: GPUTextureView,
): void {
  const bed = cache.surfaceBedView;
  const meta = cache.metaView;
  for (let i = 0; i < 2; i++) {
    const slot = res.bgSlots[i];
    if (
      slot?.group &&
      slot.uniforms === uniforms &&
      slot.bed === bed &&
      slot.meta === meta &&
      slot.sceneCopy === sceneCopy &&
      slot.reflection === reflection &&
      slot.probe === probe
    ) {
      res.bgNextSlot = i === 0 ? 1 : 0;
      res.bindGroup = slot.group;
      return;
    }
  }
  if (
    !res.layout ||
    !res.paramsBuffer ||
    !res.instanceBuffer ||
    !res.sampler ||
    !res.rippleView ||
    !res.rippleSampler
  ) {
    return;
  }
  const group = device.createBindGroup({
    label: 'water',
    layout: res.layout,
    entries: [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: { buffer: res.paramsBuffer } },
      { binding: 2, resource: { buffer: res.instanceBuffer } },
      { binding: 3, resource: bed },
      { binding: 4, resource: meta },
      { binding: 5, resource: sceneCopy },
      { binding: 6, resource: reflection },
      { binding: 7, resource: probe },
      { binding: 8, resource: res.sampler },
      { binding: 9, resource: res.rippleView },
      { binding: 10, resource: res.rippleSampler },
    ],
  });
  const dst = res.bgSlots[res.bgNextSlot];
  res.bgNextSlot = res.bgNextSlot === 0 ? 1 : 0;
  dst.group = group;
  dst.uniforms = uniforms;
  dst.bed = bed;
  dst.meta = meta;
  dst.sceneCopy = sceneCopy;
  dst.reflection = reflection;
  dst.probe = probe;
  res.bindGroup = group;
}

/** Ensures the cached bind group 1 depth view matches `depthView` for lit draws. */
export function ensureWaterDepthBindGroup(
  device: GPUDevice,
  res: WaterGpuResources,
  depthView: GPUTextureView,
): void {
  // Keyed on the view actually bound: the depth copy on a compatibility device (#7359).
  const view = sceneDepthView(device, depthView);
  if (res.depthBindGroup && res.boundLitDepth === view) return;
  if (!res.depthLayout) return;
  res.depthBindGroup = device.createBindGroup({
    label: 'water.depth',
    layout: res.depthLayout,
    entries: [{ binding: 0, resource: view }],
  });
  res.boundLitDepth = view;
}

/** Ensures the cached underwater fullscreen bind group matches `depthView`. */
export function ensureWaterUnderwaterBindGroup(
  device: GPUDevice,
  res: WaterGpuResources,
  depthView: GPUTextureView,
): void {
  const view = sceneDepthView(device, depthView);
  if (res.uwBindGroup && res.boundUwDepth === view) return;
  if (!res.underwaterLayout || !res.underwaterBuffer) return;
  res.uwBindGroup = device.createBindGroup({
    label: 'water.underwater',
    layout: res.underwaterLayout,
    entries: [
      { binding: 0, resource: { buffer: res.underwaterBuffer } },
      { binding: 1, resource: view },
    ],
  });
  res.boundUwDepth = view;
}

/** Computes camera submersion depth below the local water surface, accounting for O'Neill glass bays. */
export function computeWaterSubmersionDepth(
  ctx: WaterFrameContext,
  cache: GpuWaterTileCache | null,
  explicitUnderwaterDepthM: number | null,
): number {
  const uwOneillPairs = waterOneillBandPairCount(ctx.ring);
  const uwOneillRing = windowBandPairCount(ctx.ring) > 0 ? ctx.ring : DEFAULT_BANDED_STRIP;
  const camInOneillWindow =
    uwOneillPairs > 0 &&
    Number.isFinite(ctx.ring.circumferenceM) &&
    ctx.ring.circumferenceM > 0 &&
    isOneillWindowStrip(
      uwOneillRing,
      ringFraction(ctx.view.ts0, ctx.view.s, ctx.ring.circumferenceM),
    );
  const rawSubDepth =
    explicitUnderwaterDepthM !== null
      ? explicitUnderwaterDepthM
      : camInOneillWindow
        ? 0
        : (cache?.sampleSubmersionDepth(
            ctx.view.ts0,
            ctx.view.s,
            ctx.view.u,
            ctx.view.h,
            ctx.ring.circumferenceM,
          ) ?? 0);
  return Number.isFinite(rawSubDepth) ? Math.max(0, rawSubDepth) : 0;
}

/** Encodes water surface motion/reactive pass using the already-prepared LOD batch counts. */
export function encodeWaterMotionReactive(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  motionReactive: WaterMotionReactiveHelper,
  motionView: GPUTextureView | undefined,
  reactiveView: GPUTextureView | undefined,
  depthView: GPUTextureView | undefined,
  internalWidth: number | undefined,
  internalHeight: number | undefined,
  width: number,
  height: number,
): void {
  const bindGroup = res.bindGroup;
  const vertexBuffer = res.vertexBuffer;
  const indexBuffer = res.indexBuffer;
  if (!bindGroup || !vertexBuffer || !indexBuffer) return;
  if (!motionView && !reactiveView) return;
  const d = motionReactive.drawState;
  d.bindGroup = bindGroup;
  d.vertexBuffer = vertexBuffer;
  d.indexBuffer = indexBuffer;
  d.prepassMidIndexBuffer = res.prepassMidIndexBuffer;
  d.coarseIndexBuffer = res.coarseIndexBuffer;
  d.farCoarseIndexBuffer = res.farCoarseIndexBuffer;
  d.indexCount = res.indexCount;
  d.prepassMidIndexCount = res.prepassMidIndexCount;
  d.coarseIndexCount = res.coarseIndexCount;
  d.farCoarseIndexCount = res.farCoarseIndexCount;
  d.nearFineCount = counts.preparedNearFineCount;
  d.midFineCount = counts.preparedMidFineCount;
  d.nearLitOnlyCount = counts.preparedNearLitOnlyCount;
  d.midLitOnlyCount = counts.preparedMidLitOnlyCount;
  d.coarseCount = counts.preparedCoarseCount;
  d.farCoarseCount = counts.preparedFarCoarseCount;
  motionReactive.encode(
    device,
    encoder,
    d,
    motionView,
    reactiveView,
    depthView,
    internalWidth,
    internalHeight,
    width,
    height,
  );
}

/** Submits all instanced lit water LOD batches into `pass`. */
export function drawWaterLitBatches(
  pass: GPURenderPassEncoder,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  pipeline: GPURenderPipeline,
  depthBindGroup: GPUBindGroup | null,
): void {
  if (!res.bindGroup || !res.vertexBuffer || !res.indexBuffer) return;
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, res.bindGroup);
  if (depthBindGroup) {
    pass.setBindGroup(1, depthBindGroup);
  }
  pass.setVertexBuffer(0, res.vertexBuffer);
  drawWaterLitMesh(
    pass,
    res.indexBuffer,
    res.prepassMidIndexBuffer,
    res.coarseIndexBuffer,
    res.indexCount,
    res.prepassMidIndexCount,
    res.coarseIndexCount,
    counts.preparedNearFineCount,
    counts.preparedMidFineCount,
    counts.preparedNearLitOnlyCount,
    counts.preparedMidLitOnlyCount,
    counts.preparedCoarseCount,
    res.farCoarseIndexBuffer,
    res.farCoarseIndexCount,
    counts.preparedFarCoarseCount,
  );
}

/** Resolves discard/no-discard prepass pipelines and submits the prepared prepass batches. */
export function encodeWaterPrepass(
  device: GPUDevice,
  pass: GPURenderPassEncoder,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  pendingSpecialized: Set<Promise<void>>,
  canCommit: () => boolean,
  prepassPipeline: GPURenderPipeline,
  hasIce: boolean,
): void {
  const noDiscCount =
    counts.preparedNearNoDiscCount +
    counts.preparedMidNoDiscCount +
    counts.preparedCoarsePreNoDiscCount;
  const discCount =
    counts.preparedNearFineCount +
    counts.preparedMidFineCount +
    counts.preparedCoarsePrepassCount -
    noDiscCount;
  const noDiscPipe =
    noDiscCount > 0
      ? (resolvePrepassWaterPipeline(
          device,
          res,
          counts,
          pendingSpecialized,
          canCommit,
          true,
          hasIce,
        ) ?? prepassPipeline)
      : null;
  const discPipe =
    discCount > 0
      ? (resolvePrepassWaterPipeline(
          device,
          res,
          counts,
          pendingSpecialized,
          canCommit,
          false,
          hasIce,
        ) ?? prepassPipeline)
      : null;
  drawWaterPrepassBatches(pass, res, counts, noDiscPipe, discPipe);
}

/** Submits discard-free and alpha-discarded water prepass batches into `pass`. */
function drawWaterPrepassBatches(
  pass: GPURenderPassEncoder,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  noDiscPipeline: GPURenderPipeline | null,
  discPipeline: GPURenderPipeline | null,
): void {
  if (!res.bindGroup || !res.vertexBuffer || !res.indexBuffer) return;
  const nearFineCount = counts.preparedNearFineCount;
  const nearTotalCount = nearFineCount + counts.preparedNearLitOnlyCount;
  const midFineCount = counts.preparedMidFineCount;
  const fineCount = nearTotalCount + midFineCount + counts.preparedMidLitOnlyCount;
  const coarsePrepassCount = counts.preparedCoarsePrepassCount;

  const nearNoDisc = counts.preparedNearNoDiscCount;
  const midNoDisc = counts.preparedMidNoDiscCount;
  const coarseNoDisc = counts.preparedCoarsePreNoDiscCount;
  const nearDisc = nearFineCount - nearNoDisc;
  const midDisc = midFineCount - midNoDisc;
  const coarseDisc = coarsePrepassCount - coarseNoDisc;

  const hasNoDisc = noDiscPipeline !== null && nearNoDisc + midNoDisc + coarseNoDisc > 0;
  const hasDisc = discPipeline !== null && nearDisc + midDisc + coarseDisc > 0;
  if (!hasNoDisc && !hasDisc) return;

  let lastPipe: GPURenderPipeline | null = null;
  if (hasNoDisc && noDiscPipeline) {
    pass.setPipeline(noDiscPipeline);
    pass.setBindGroup(0, res.bindGroup);
    pass.setVertexBuffer(0, res.vertexBuffer);
    lastPipe = noDiscPipeline;
    drawWaterPrepassGroup(
      pass,
      res,
      nearNoDisc,
      0,
      midNoDisc,
      nearTotalCount,
      coarseNoDisc,
      fineCount,
    );
  }
  if (hasDisc && discPipeline) {
    if (discPipeline !== lastPipe) {
      pass.setPipeline(discPipeline);
      if (lastPipe === null) {
        pass.setBindGroup(0, res.bindGroup);
        pass.setVertexBuffer(0, res.vertexBuffer);
      }
    }
    drawWaterPrepassGroup(
      pass,
      res,
      nearDisc,
      nearNoDisc,
      midDisc,
      nearTotalCount + midNoDisc,
      coarseDisc,
      fineCount + coarseNoDisc,
    );
  }
}

function drawWaterPrepassGroup(
  pass: GPURenderPassEncoder,
  res: WaterGpuResources,
  nearCount: number,
  nearFirst: number,
  midCount: number,
  midFirst: number,
  coarseCount: number,
  coarseFirst: number,
): void {
  if (!res.indexBuffer) return;
  if (res.prepassMidIndexBuffer) {
    if (nearCount > 0) {
      pass.setIndexBuffer(res.indexBuffer, 'uint16');
      pass.drawIndexed(res.indexCount, nearCount, 0, 0, nearFirst);
    }
    if (midCount > 0) {
      pass.setIndexBuffer(res.prepassMidIndexBuffer, 'uint16');
      pass.drawIndexed(res.prepassMidIndexCount, midCount, 0, 0, midFirst);
    }
  } else {
    if (nearCount > 0) {
      pass.setIndexBuffer(res.indexBuffer, 'uint16');
      pass.drawIndexed(res.indexCount, nearCount, 0, 0, nearFirst);
    }
    if (midCount > 0) {
      pass.setIndexBuffer(res.indexBuffer, 'uint16');
      pass.drawIndexed(res.indexCount, midCount, 0, 0, midFirst);
    }
  }
  if (coarseCount > 0 && res.coarseIndexBuffer) {
    pass.setIndexBuffer(res.coarseIndexBuffer, 'uint16');
    pass.drawIndexed(res.coarseIndexCount, coarseCount, 0, 0, coarseFirst);
  }
}
