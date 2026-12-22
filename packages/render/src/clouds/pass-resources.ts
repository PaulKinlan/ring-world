// Quarter-res render target, tile-buffer, bind-group, deferred-retirement, and teardown helpers for `CloudsPass`.

import { renderTargetExtent } from '@arcward/core';
import type { HifiAtmosphereResources } from '../atmosphere-hifi/tiers.ts';
import { sceneDepthView } from '../frame/scene-depth.ts';
import type { CloudNoise } from './noise.ts';
import {
  type CloudRuntimeState,
  GPU_BUF_COPY_DST,
  GPU_BUF_STORAGE,
  GPU_BUF_VERTEX,
  GPU_TEX_BINDING,
  GPU_TEX_COPY_SRC,
  GPU_TEX_STORAGE,
} from './pass-shared.ts';

export function flushCloudRetiredResources(state: CloudRuntimeState): void {
  for (let i = 0; i < state.retireTexPrev.length; i++) state.retireTexPrev[i]?.destroy();
  state.retireTexPrev.length = 0;
  for (let i = 0; i < state.retireTexNow.length; i++) {
    const tex = state.retireTexNow[i];
    if (tex) state.retireTexPrev.push(tex);
  }
  state.retireTexNow.length = 0;

  for (let i = 0; i < state.retireBufPrev.length; i++) state.retireBufPrev[i]?.destroy();
  state.retireBufPrev.length = 0;
  for (let i = 0; i < state.retireBufNow.length; i++) {
    const buf = state.retireBufNow[i];
    if (buf) state.retireBufPrev.push(buf);
  }
  state.retireBufNow.length = 0;
}

function drainCloudRetiredResources(state: CloudRuntimeState): void {
  for (let i = 0; i < state.retireTexPrev.length; i++) state.retireTexPrev[i]?.destroy();
  state.retireTexPrev.length = 0;
  for (let i = 0; i < state.retireTexNow.length; i++) state.retireTexNow[i]?.destroy();
  state.retireTexNow.length = 0;
  for (let i = 0; i < state.retireBufPrev.length; i++) state.retireBufPrev[i]?.destroy();
  state.retireBufPrev.length = 0;
  for (let i = 0; i < state.retireBufNow.length; i++) state.retireBufNow[i]?.destroy();
  state.retireBufNow.length = 0;
}

export function destroyCloudTargets(state: CloudRuntimeState, defer = false): void {
  if (defer) {
    if (state.rawColor) state.retireTexNow.push(state.rawColor);
    if (state.rawDepth) state.retireTexNow.push(state.rawDepth);
    if (state.histColor) state.retireTexNow.push(state.histColor[0], state.histColor[1]);
    if (state.histDepth) state.retireTexNow.push(state.histDepth[0], state.histDepth[1]);
    if (state.tileFlagsBuf) state.retireBufNow.push(state.tileFlagsBuf);
    if (state.tileCoordsBuf) state.retireBufNow.push(state.tileCoordsBuf);
  } else {
    state.rawColor?.destroy();
    state.rawDepth?.destroy();
    state.histColor?.[0].destroy();
    state.histColor?.[1].destroy();
    state.histDepth?.[0].destroy();
    state.histDepth?.[1].destroy();
    state.tileFlagsBuf?.destroy();
    state.tileCoordsBuf?.destroy();
  }
  state.rawColor = null;
  state.rawDepth = null;
  state.rawColorView = null;
  state.rawDepthView = null;
  state.histColor = null;
  state.histDepth = null;
  state.histColorViews = null;
  state.histDepthViews = null;
  state.tileFlagsBuf = null;
  state.tileCoordsBuf = null;
  state.tileFlagsBytes = 0;
  state.marchBg = null;
  state.reprojBgs = null;
  state.compBgs = null;
  state.qW = 0;
  state.qH = 0;
  state.histWrittenMaxQY[0] = 0;
  state.histWrittenMaxQY[1] = 0;
}

export function ensureCloudTargets(
  state: CloudRuntimeState,
  device: GPUDevice,
  width: number,
  height: number,
  scale: number,
): void {
  const qW = renderTargetExtent(width, scale);
  const qH = renderTargetExtent(height, scale);
  if (
    state.rawColor &&
    qW === state.qW &&
    qH === state.qH &&
    width === state.fullW &&
    height === state.fullH
  ) {
    return;
  }
  const usage = GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC;
  const makeTex = (label: string) =>
    device.createTexture({
      label,
      size: { width: qW, height: qH },
      format: 'rgba16float',
      usage,
    });
  const tilesX = Math.max(1, Math.ceil(width / 32));
  const tilesY = Math.max(1, Math.ceil(height / 32));
  const tileBufBytes = tilesX * tilesY * 4;

  let rawColor: GPUTexture | null = null;
  let rawDepth: GPUTexture | null = null;
  let hc0: GPUTexture | null = null;
  let hc1: GPUTexture | null = null;
  let hd0: GPUTexture | null = null;
  let hd1: GPUTexture | null = null;
  let tileFlagsBuf: GPUBuffer | null = null;
  let tileCoordsBuf: GPUBuffer | null = null;
  let rawColorView: GPUTextureView;
  let rawDepthView: GPUTextureView;
  let histColorViews: [GPUTextureView, GPUTextureView];
  let histDepthViews: [GPUTextureView, GPUTextureView];
  try {
    rawColor = makeTex('clouds raw color');
    rawDepth = makeTex('clouds raw depth');
    rawColorView = rawColor.createView();
    rawDepthView = rawDepth.createView();
    hc0 = makeTex('clouds history color 0');
    hc1 = makeTex('clouds history color 1');
    hd0 = makeTex('clouds history depth 0');
    hd1 = makeTex('clouds history depth 1');
    histColorViews = [hc0.createView(), hc1.createView()];
    histDepthViews = [hd0.createView(), hd1.createView()];
    tileFlagsBuf = device.createBuffer({
      label: 'clouds tile flags',
      size: tileBufBytes,
      usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
    });
    tileCoordsBuf = device.createBuffer({
      label: 'clouds tile coords',
      size: tileBufBytes,
      usage: GPU_BUF_STORAGE | GPU_BUF_VERTEX,
    });
  } catch (err) {
    tileCoordsBuf?.destroy();
    tileFlagsBuf?.destroy();
    hd1?.destroy();
    hd0?.destroy();
    hc1?.destroy();
    hc0?.destroy();
    rawDepth?.destroy();
    rawColor?.destroy();
    throw err;
  }

  destroyCloudTargets(state, true);
  state.fullW = width;
  state.fullH = height;
  state.qW = qW;
  state.qH = qH;
  state.rawColor = rawColor;
  state.rawDepth = rawDepth;
  state.rawColorView = rawColorView;
  state.rawDepthView = rawDepthView;
  state.histColor = [hc0, hc1];
  state.histDepth = [hd0, hd1];
  state.histColorViews = histColorViews;
  state.histDepthViews = histDepthViews;
  state.tileFlagsBytes = tileBufBytes;
  state.tileFlagsBuf = tileFlagsBuf;
  state.tileCoordsBuf = tileCoordsBuf;
  state.histRead = 0;
  state.resetNext = true;
  state.boundDepthView = null;
  state.boundFrameUniforms = null;
  state.boundShadowView = null;
}

export function ensureCloudBindGroups(
  state: CloudRuntimeState,
  device: GPUDevice,
  frameUniforms: GPUBuffer,
  depthView: GPUTextureView,
  shadowView: GPUTextureView,
): void {
  if (
    state.marchBg &&
    state.reprojBgs &&
    state.compBgs &&
    state.boundFrameUniforms === frameUniforms &&
    state.boundDepthView === depthView &&
    state.boundShadowView === shadowView
  ) {
    return;
  }
  const noise = state.noise as CloudNoise;
  const uBuf = state.uniformBuffer as GPUBuffer;
  const rawC = state.rawColorView as GPUTextureView;
  const rawD = state.rawDepthView as GPUTextureView;
  const hc = state.histColorViews as [GPUTextureView, GPUTextureView];
  const hd = state.histDepthViews as [GPUTextureView, GPUTextureView];
  const indirectArgsBuf = state.indirectArgsBuf as GPUBuffer;
  const tileFlagsBuf = state.tileFlagsBuf as GPUBuffer;
  const tileCoordsBuf = state.tileCoordsBuf as GPUBuffer;

  state.marchBg = device.createBindGroup({
    label: 'clouds march bg',
    layout: state.marchLayout as GPUBindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: uBuf } },
      { binding: 2, resource: sceneDepthView(device, depthView) },
      { binding: 3, resource: noise.shapeView },
      { binding: 4, resource: noise.detailView },
      { binding: 5, resource: noise.weatherView },
      { binding: 6, resource: noise.repeatSampler },
      { binding: 7, resource: noise.clampSampler },
      { binding: 8, resource: rawC },
      { binding: 9, resource: rawD },
    ],
  });
  const makeReprojBg = (readIdx: 0 | 1) => {
    const writeIdx: 0 | 1 = readIdx === 0 ? 1 : 0;
    return device.createBindGroup({
      label: `clouds reproject bg ${readIdx}->${writeIdx}`,
      layout: state.reprojLayout as GPUBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: uBuf } },
        { binding: 2, resource: rawC },
        { binding: 3, resource: rawD },
        { binding: 4, resource: hc[readIdx] },
        { binding: 5, resource: hd[readIdx] },
        { binding: 6, resource: noise.clampSampler },
        { binding: 7, resource: hc[writeIdx] },
        { binding: 8, resource: hd[writeIdx] },
        { binding: 9, resource: { buffer: indirectArgsBuf } },
        { binding: 10, resource: { buffer: tileFlagsBuf } },
        { binding: 11, resource: { buffer: tileCoordsBuf } },
      ],
    });
  };
  state.reprojBgs = [makeReprojBg(0), makeReprojBg(1)];

  const makeCompBg = (readIdx: 0 | 1) =>
    device.createBindGroup({
      label: `clouds composite bg ${readIdx}`,
      layout: state.compLayout as GPUBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: uBuf } },
        { binding: 2, resource: sceneDepthView(device, depthView) },
        { binding: 3, resource: hc[readIdx] },
        { binding: 4, resource: hd[readIdx] },
        { binding: 5, resource: shadowView },
        { binding: 6, resource: noise.clampSampler },
        { binding: 7, resource: { buffer: tileFlagsBuf } },
      ],
    });
  state.compBgs = [makeCompBg(0), makeCompBg(1)];

  state.boundFrameUniforms = frameUniforms;
  state.boundDepthView = depthView;
  state.boundShadowView = shadowView;
}

export function resolveCloudAtmoBindGroup(
  state: CloudRuntimeState,
  device: GPUDevice,
  res: HifiAtmosphereResources | null,
): GPUBindGroup {
  if (!res) {
    if (state.atmoLiveBg) {
      state.atmoLiveBg = null;
      state.boundAtmoParams = null;
      state.boundAtmoSkyLight = null;
      state.boundAtmoTrans = null;
      state.boundAtmoSkyView = null;
      state.boundAtmoFroxel = null;
      state.boundAtmoSampler = null;
    }
    return state.atmoFallbackBg as GPUBindGroup;
  }
  if (
    !state.atmoLiveBg ||
    state.boundAtmoParams !== res.paramsBuffer ||
    state.boundAtmoSkyLight !== res.skyLightBuffer ||
    state.boundAtmoTrans !== res.transmittanceView ||
    state.boundAtmoSkyView !== res.skyView ||
    state.boundAtmoFroxel !== res.froxelView ||
    state.boundAtmoSampler !== res.lutSampler
  ) {
    state.atmoLiveBg = device.createBindGroup({
      label: 'clouds hifi atmosphere bg',
      layout: state.atmoLayout as GPUBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: res.paramsBuffer } },
        { binding: 1, resource: { buffer: res.skyLightBuffer } },
        { binding: 2, resource: res.transmittanceView },
        { binding: 3, resource: res.skyView },
        { binding: 4, resource: res.froxelView },
        { binding: 5, resource: res.lutSampler },
      ],
    });
    state.boundAtmoParams = res.paramsBuffer;
    state.boundAtmoSkyLight = res.skyLightBuffer;
    state.boundAtmoTrans = res.transmittanceView;
    state.boundAtmoSkyView = res.skyView;
    state.boundAtmoFroxel = res.froxelView;
    state.boundAtmoSampler = res.lutSampler;
  }
  return state.atmoLiveBg;
}

export function destroyCloudGpuResources(state: CloudRuntimeState): void {
  state.initGen++;
  destroyCloudTargets(state, false);
  drainCloudRetiredResources(state);
  if (state.shadows) {
    state.shadows.setCloudShadow(null);
    state.shadows.release();
    state.shadows = null;
  }
  state.shadow?.destroy();
  state.noise?.destroy();
  state.uniformBuffer?.destroy();
  state.indirectArgsBuf?.destroy();
  state.fullQuadInstanceBuf?.destroy();
  state.fallbackAtmoParams?.destroy();
  state.fallbackSkyLight?.destroy();
  state.fallbackTex2d?.destroy();
  state.fallbackTex3d?.destroy();
  state.shadow = null;
  state.noise = null;
  state.shadowInputScratch.noise = undefined as unknown as CloudNoise;
  state.uniformBuffer = null;
  state.indirectArgsBuf = null;
  state.fullQuadInstanceBuf = null;
  state.fallbackAtmoParams = null;
  state.fallbackSkyLight = null;
  state.fallbackTex2d = null;
  state.fallbackTex3d = null;
  state.atmoLayout = null;
  state.atmoFallbackBg = null;
  state.atmoLiveBg = null;
  state.boundAtmoParams = null;
  state.boundAtmoSkyLight = null;
  state.boundAtmoTrans = null;
  state.boundAtmoSkyView = null;
  state.boundAtmoFroxel = null;
  state.boundAtmoSampler = null;
  state.prevUsingHifi = false;
  state.marchPipes = null;
  for (let i = 0; i < state.marchSpecPipes.length; i++) state.marchSpecPipes[i] = null;
  state.marchSpecPendingMask.fill(0);
  state.marchSpecFailedMask.fill(0);
  state.pendingSpecPromises.clear();
  state.usingF16 = false;
  state.usingF16Reproj = false;
  state.usingSubgroupReproj = false;
  state.lastUploadedBytes = 0;
  state.hasUploadedUniforms = false;
  state.frozenWindTimeS = null;
  state.frozenSunTimeS = null;
  state.marchPipeLayout = null;
  state.compPipeLayout = null;
  state.marchMod = null;
  state.compMod = null;
  state.reprojPipe = null;
  state.compPipe = null;
  state.compPipeReadOnly = null;
  state.compPipeOverlay = null;
  state.compPipeReadOnlyOverlay = null;
  state.compOverlayPendingMask = 0;
  state.compOverlayFailedMask = 0;
  state.hasPreparedFrameInputs = false;
  state.colorAttachment.view = undefined as unknown as GPUTextureView;
  state.device = null;
  state.ring = null;
  state.lastShadowCleared = false;
  state.preparedShadowSeq = -1;
  state.preparedShadowCpuMs = 0;
  state.preparedCompSeq = -1;
  state.preparedCompCpuMs = 0;
  state.preparedCompActive = false;
  state.preparedActive = false;
}
