// Half-res GTAO/history target allocation, 2-slot deferred GPU retirement, and bind group caching.

import { memMetric } from '@arcward/core';
import { obs } from '@arcward/obs';
import { sceneDepthView } from '../frame/scene-depth.ts';
import { GTAO_UNIFORM_BYTES, PACK_R8_UNIFORM_BYTES } from './gtao-shader.ts';
import {
  AMBIENT_TARGET_FORMAT,
  type AmbientPassStats,
  type AmbientPipelineHandles,
  align256,
  GPU_BUF_COPY_SRC,
  GPU_BUF_STORAGE,
  GPU_TEX_BINDING,
  GPU_TEX_COPY_DST,
  GPU_TEX_COPY_SRC,
  GPU_TEX_RENDER,
  GPU_TEX_STORAGE,
  safeDestroy,
} from './pass-shared.ts';

interface AmbientTargetState {
  readonly packParamsU32: Uint32Array<ArrayBuffer>;
  rawTex: GPUTexture | null;
  rawView: GPUTextureView | null;
  historyTex: [GPUTexture, GPUTexture] | null;
  historyViews: [GPUTextureView, GPUTextureView] | null;
  fallbackAmbientTex: GPUTexture | null;
  fallbackAmbientView: GPUTextureView | null;
  r8StageBuf: GPUBuffer | null;
  r8StageBytesPerRow: number;
  retireTexPrev: GPUTexture[];
  retireTexNow: GPUTexture[];
  retireBufPrev: GPUBuffer[];
  retireBufNow: GPUBuffer[];
  gtaoBindGroups: [GPUBindGroup, GPUBindGroup] | null;
  denoiseBindGroups: [GPUBindGroup, GPUBindGroup] | null;
  denoiseDirectBindGroups: [GPUBindGroup, GPUBindGroup] | null;
  packBindGroups: [GPUBindGroup, GPUBindGroup] | null;
  blitBindGroups: [GPUBindGroup, GPUBindGroup] | null;
  boundFrameUniforms: GPUBuffer | null;
  boundDepthView: GPUTextureView | null;
  boundNormalRoughView: GPUTextureView | null;
  boundMotionView: GPUTextureView | null;
  boundDirectAmbientView: GPUTextureView | null;
  internalWidth: number;
  internalHeight: number;
  halfWidth: number;
  halfHeight: number;
}

export function createAmbientTargetState(): AmbientTargetState {
  return {
    packParamsU32: new Uint32Array(4),
    rawTex: null,
    rawView: null,
    historyTex: null,
    historyViews: null,
    fallbackAmbientTex: null,
    fallbackAmbientView: null,
    r8StageBuf: null,
    r8StageBytesPerRow: 0,
    retireTexPrev: [],
    retireTexNow: [],
    retireBufPrev: [],
    retireBufNow: [],
    gtaoBindGroups: null,
    denoiseBindGroups: null,
    denoiseDirectBindGroups: null,
    packBindGroups: null,
    blitBindGroups: null,
    boundFrameUniforms: null,
    boundDepthView: null,
    boundNormalRoughView: null,
    boundMotionView: null,
    boundDirectAmbientView: null,
    internalWidth: 0,
    internalHeight: 0,
    halfWidth: 0,
    halfHeight: 0,
  };
}

export function invalidateAmbientBindGroups(targets: AmbientTargetState): void {
  targets.gtaoBindGroups = null;
  targets.denoiseBindGroups = null;
  targets.denoiseDirectBindGroups = null;
  targets.packBindGroups = null;
  targets.blitBindGroups = null;
  targets.boundFrameUniforms = null;
  targets.boundDepthView = null;
  targets.boundNormalRoughView = null;
  targets.boundMotionView = null;
  targets.boundDirectAmbientView = null;
}

export function flushRetiredAmbient(targets: AmbientTargetState): void {
  for (let i = 0; i < targets.retireTexPrev.length; i++) {
    safeDestroy(targets.retireTexPrev[i]);
  }
  targets.retireTexPrev.length = 0;
  if (targets.retireTexNow.length > 0) {
    const tmp = targets.retireTexPrev;
    targets.retireTexPrev = targets.retireTexNow;
    targets.retireTexNow = tmp;
  }
  for (let i = 0; i < targets.retireBufPrev.length; i++) {
    safeDestroy(targets.retireBufPrev[i]);
  }
  targets.retireBufPrev.length = 0;
  if (targets.retireBufNow.length > 0) {
    const tmp = targets.retireBufPrev;
    targets.retireBufPrev = targets.retireBufNow;
    targets.retireBufNow = tmp;
  }
}

export function flushAllRetiredAmbient(targets: AmbientTargetState): void {
  for (let i = 0; i < targets.retireTexPrev.length; i++) safeDestroy(targets.retireTexPrev[i]);
  for (let i = 0; i < targets.retireTexNow.length; i++) safeDestroy(targets.retireTexNow[i]);
  targets.retireTexPrev.length = 0;
  targets.retireTexNow.length = 0;
  for (let i = 0; i < targets.retireBufPrev.length; i++) safeDestroy(targets.retireBufPrev[i]);
  for (let i = 0; i < targets.retireBufNow.length; i++) safeDestroy(targets.retireBufNow[i]);
  targets.retireBufPrev.length = 0;
  targets.retireBufNow.length = 0;
}

export function releaseAmbientTargets(
  targets: AmbientTargetState,
  pipes: AmbientPipelineHandles,
  stats: AmbientPassStats,
  blitAttachment: GPURenderPassColorAttachment,
  copySrc: GPUTexelCopyBufferInfo,
  copyDst: GPUTexelCopyTextureInfo,
  defer: boolean,
): void {
  // Revert shared lit-pass bindGroup to fallback BEFORE retiring/destroying history textures so
  // downstream lit passes never sample a destroyed view if reallocating targets throws.
  try {
    pipes.resources?.clear();
  } catch {
    // Ignore lost-device errors while reverting fallback bind group.
  }
  if (targets.rawTex) {
    const raw = targets.rawTex;
    targets.rawTex = null;
    targets.rawView = null;
    if (defer) targets.retireTexNow.push(raw);
    else safeDestroy(raw);
  }
  if (targets.historyTex) {
    const [h0, h1] = targets.historyTex;
    targets.historyTex = null;
    targets.historyViews = null;
    if (defer) {
      targets.retireTexNow.push(h0, h1);
    } else {
      safeDestroy(h0);
      safeDestroy(h1);
    }
  }
  if (targets.fallbackAmbientTex) {
    const fb = targets.fallbackAmbientTex;
    targets.fallbackAmbientTex = null;
    targets.fallbackAmbientView = null;
    if (defer) targets.retireTexNow.push(fb);
    else safeDestroy(fb);
  }
  if (targets.r8StageBuf) {
    const stage = targets.r8StageBuf;
    targets.r8StageBuf = null;
    targets.r8StageBytesPerRow = 0;
    if (defer) targets.retireBufNow.push(stage);
    else safeDestroy(stage);
  }
  targets.packBindGroups = null;
  blitAttachment.view = undefined as unknown as GPUTextureView;
  copySrc.buffer = undefined as unknown as GPUBuffer;
  copySrc.bytesPerRow = 0;
  copyDst.texture = undefined as unknown as GPUTexture;
  targets.internalWidth = 0;
  targets.internalHeight = 0;
  targets.halfWidth = 0;
  targets.halfHeight = 0;
  if (stats.vramBytes !== 0) {
    const prevBytes = stats.vramBytes;
    stats.vramBytes = 0;
    try {
      obs.count(memMetric('ambient'), -prevBytes);
    } catch {
      // Ignore telemetry sink errors during teardown.
    }
  }
}

export function ensureAmbientTargets(
  targets: AmbientTargetState,
  pipes: AmbientPipelineHandles,
  stats: AmbientPassStats,
  blitAttachment: GPURenderPassColorAttachment,
  copySrc: GPUTexelCopyBufferInfo,
  copyDst: GPUTexelCopyTextureInfo,
  device: GPUDevice,
  internalW: number,
  internalH: number,
  halfW: number,
  halfH: number,
  needFallbackAmbient: boolean,
  needR8Stage: boolean,
  onResetHistory: () => void,
): void {
  const sizeChanged =
    !targets.rawTex ||
    !targets.historyTex ||
    targets.halfWidth !== halfW ||
    targets.halfHeight !== halfH ||
    targets.internalWidth !== internalW ||
    targets.internalHeight !== internalH;
  const fallbackChanged = needFallbackAmbient !== (targets.fallbackAmbientTex !== null);
  const stageChanged = needR8Stage !== (targets.r8StageBuf !== null);
  if (!sizeChanged && !fallbackChanged && !stageChanged) return;

  try {
    if (sizeChanged) {
      // Retire prior targets (deferred) and revert AmbientResources to fallback before
      // reallocating, so partial OOM never leaves a stale or synchronously destroyed view (#1240).
      releaseAmbientTargets(targets, pipes, stats, blitAttachment, copySrc, copyDst, true);
      const usage = GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC;
      const desc: GPUTextureDescriptor = {
        size: { width: halfW, height: halfH },
        format: 'r32uint',
        usage,
      };
      let rawTex: GPUTexture | null = null;
      let h0: GPUTexture | null = null;
      let h1: GPUTexture | null = null;
      try {
        rawTex = device.createTexture({ ...desc, label: 'ambient raw packed' });
        const rawView = rawTex.createView();
        h0 = device.createTexture({ ...desc, label: 'ambient history 0' });
        h1 = device.createTexture({ ...desc, label: 'ambient history 1' });
        const h0View = h0.createView();
        const h1View = h1.createView();
        targets.rawTex = rawTex;
        targets.rawView = rawView;
        targets.historyTex = [h0, h1];
        targets.historyViews = [h0View, h1View];
      } catch (err) {
        safeDestroy(h1);
        safeDestroy(h0);
        safeDestroy(rawTex);
        invalidateAmbientBindGroups(targets);
        onResetHistory();
        throw err;
      }
      targets.internalWidth = internalW;
      targets.internalHeight = internalH;
      targets.halfWidth = halfW;
      targets.halfHeight = halfH;
      invalidateAmbientBindGroups(targets);
      onResetHistory();
    }

    if (needFallbackAmbient && !targets.fallbackAmbientTex) {
      let fallbackTex: GPUTexture | null = null;
      try {
        const fallbackUsage =
          GPU_TEX_RENDER |
          GPU_TEX_BINDING |
          GPU_TEX_COPY_SRC |
          GPU_TEX_COPY_DST |
          (pipes.denoiseDirectPipeline !== null ? GPU_TEX_STORAGE : 0);
        fallbackTex = device.createTexture({
          label: 'ambient r8unorm fallback',
          size: { width: halfW, height: halfH },
          format: AMBIENT_TARGET_FORMAT,
          usage: fallbackUsage,
        });
        const fallbackView = fallbackTex.createView();
        targets.fallbackAmbientTex = fallbackTex;
        targets.fallbackAmbientView = fallbackView;
      } catch (err) {
        safeDestroy(fallbackTex);
        throw err;
      }
    } else if (!needFallbackAmbient && targets.fallbackAmbientTex) {
      targets.retireTexNow.push(targets.fallbackAmbientTex);
      targets.fallbackAmbientTex = null;
      targets.fallbackAmbientView = null;
    }

    if (needR8Stage && !targets.r8StageBuf) {
      const bpr = align256(halfW);
      const stageBuf = device.createBuffer({
        label: 'ambient r8 pack stage',
        size: bpr * halfH,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC,
      });
      targets.r8StageBuf = stageBuf;
      targets.r8StageBytesPerRow = bpr;
      if (pipes.packParamsBuf) {
        targets.packParamsU32[0] = halfW >>> 0;
        targets.packParamsU32[1] = halfH >>> 0;
        targets.packParamsU32[2] = (bpr >>> 2) >>> 0;
        targets.packParamsU32[3] = 0;
        device.queue.writeBuffer(pipes.packParamsBuf, 0, targets.packParamsU32);
      }
      targets.packBindGroups = null;
    } else if (!needR8Stage && targets.r8StageBuf) {
      targets.retireBufNow.push(targets.r8StageBuf);
      targets.r8StageBuf = null;
      targets.r8StageBytesPerRow = 0;
      targets.packBindGroups = null;
    }
  } finally {
    const activeHalfPixels = targets.halfWidth * targets.halfHeight;
    const packedBytes =
      (targets.rawTex ? activeHalfPixels * 4 : 0) + (targets.historyTex ? activeHalfPixels * 8 : 0);
    const fallbackBytes = targets.fallbackAmbientTex ? activeHalfPixels : 0;
    const stageBytes = targets.r8StageBuf ? targets.r8StageBytesPerRow * targets.halfHeight : 0;
    const bytes =
      packedBytes +
      fallbackBytes +
      stageBytes +
      (packedBytes > 0 || fallbackBytes > 0 || stageBytes > 0
        ? GTAO_UNIFORM_BYTES + PACK_R8_UNIFORM_BYTES
        : 0);
    const delta = bytes - stats.vramBytes;
    stats.vramBytes = bytes;
    if (delta !== 0) obs.count(memMetric('ambient'), delta);
  }
}

export function ensureAmbientBindGroups(
  targets: AmbientTargetState,
  pipes: AmbientPipelineHandles,
  device: GPUDevice,
  frameUniforms: GPUBuffer,
  depthView: GPUTextureView,
  normalRoughView: GPUTextureView,
  motionView: GPUTextureView,
  directAmbientView: GPUTextureView | null,
): void {
  const historyViews = targets.historyViews;
  if (
    targets.r8StageBuf &&
    !targets.packBindGroups &&
    pipes.packBgl &&
    pipes.packParamsBuf &&
    historyViews
  ) {
    const packBgl = pipes.packBgl;
    const packParamsBuf = pipes.packParamsBuf;
    const r8StageBuf = targets.r8StageBuf;
    targets.packBindGroups = [
      device.createBindGroup({
        label: 'ambient pack r8 0',
        layout: packBgl,
        entries: [
          { binding: 0, resource: { buffer: packParamsBuf } },
          { binding: 1, resource: historyViews[0] },
          { binding: 2, resource: { buffer: r8StageBuf } },
        ],
      }),
      device.createBindGroup({
        label: 'ambient pack r8 1',
        layout: packBgl,
        entries: [
          { binding: 0, resource: { buffer: packParamsBuf } },
          { binding: 1, resource: historyViews[1] },
          { binding: 2, resource: { buffer: r8StageBuf } },
        ],
      }),
    ];
  }

  const baseRefsMatch =
    targets.boundFrameUniforms === frameUniforms &&
    targets.boundDepthView === depthView &&
    targets.boundNormalRoughView === normalRoughView &&
    targets.boundMotionView === motionView;

  if (
    targets.gtaoBindGroups &&
    targets.denoiseBindGroups &&
    targets.blitBindGroups &&
    baseRefsMatch &&
    targets.boundDirectAmbientView === directAmbientView &&
    (directAmbientView === null || targets.denoiseDirectBindGroups !== null)
  ) {
    return;
  }
  const computeBgl = pipes.computeBgl;
  const blitBgl = pipes.blitBgl;
  const uniformBuffer = pipes.uniformBuffer;
  const rawView = targets.rawView;
  if (!computeBgl || !blitBgl || !uniformBuffer || !rawView || !historyViews) return;

  if (
    !targets.gtaoBindGroups ||
    !targets.denoiseBindGroups ||
    !targets.blitBindGroups ||
    !baseRefsMatch
  ) {
    const makeComputeBg = (
      label: string,
      auxIn: GPUTextureView,
      historyPrev: GPUTextureView,
      packedOut: GPUTextureView,
    ): GPUBindGroup =>
      device.createBindGroup({
        label,
        layout: computeBgl,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: sceneDepthView(device, depthView) },
          { binding: 3, resource: normalRoughView },
          { binding: 4, resource: motionView },
          { binding: 5, resource: auxIn },
          { binding: 6, resource: historyPrev },
          { binding: 7, resource: packedOut },
        ],
      });

    // For csGtao, bind `history[prev]` to unused read slots 5 and 6 so `rawView` is strictly write-only.
    targets.gtaoBindGroups = [
      makeComputeBg('ambient gtao 0', historyViews[1], historyViews[1], rawView),
      makeComputeBg('ambient gtao 1', historyViews[0], historyViews[0], rawView),
    ];
    targets.denoiseBindGroups = [
      makeComputeBg('ambient denoise 0', rawView, historyViews[1], historyViews[0]),
      makeComputeBg('ambient denoise 1', rawView, historyViews[0], historyViews[1]),
    ];
    targets.blitBindGroups = [
      device.createBindGroup({
        label: 'ambient blit 0',
        layout: blitBgl,
        entries: [{ binding: 0, resource: historyViews[0] }],
      }),
      device.createBindGroup({
        label: 'ambient blit 1',
        layout: blitBgl,
        entries: [{ binding: 0, resource: historyViews[1] }],
      }),
    ];
    targets.boundFrameUniforms = frameUniforms;
    targets.boundDepthView = depthView;
    targets.boundNormalRoughView = normalRoughView;
    targets.boundMotionView = motionView;
    targets.denoiseDirectBindGroups = null;
    targets.boundDirectAmbientView = null;
  }

  if (directAmbientView !== null && pipes.denoiseDirectBgl) {
    if (targets.boundDirectAmbientView !== directAmbientView || !targets.denoiseDirectBindGroups) {
      const directBgl = pipes.denoiseDirectBgl;
      const makeDirectBg = (
        label: string,
        historyPrev: GPUTextureView,
        packedOut: GPUTextureView,
      ): GPUBindGroup =>
        device.createBindGroup({
          label,
          layout: directBgl,
          entries: [
            { binding: 0, resource: { buffer: frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuffer } },
            { binding: 2, resource: sceneDepthView(device, depthView) },
            { binding: 3, resource: normalRoughView },
            { binding: 4, resource: motionView },
            { binding: 5, resource: rawView },
            { binding: 6, resource: historyPrev },
            { binding: 7, resource: packedOut },
            { binding: 8, resource: directAmbientView },
          ],
        });
      targets.denoiseDirectBindGroups = [
        makeDirectBg('ambient denoise r8 0', historyViews[1], historyViews[0]),
        makeDirectBg('ambient denoise r8 1', historyViews[0], historyViews[1]),
      ];
      targets.boundDirectAmbientView = directAmbientView;
    }
  } else {
    targets.denoiseDirectBindGroups = null;
    targets.boundDirectAmbientView = null;
  }
}
