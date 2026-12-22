// Per-frame uniform packing, bind-group caching, and wet-flag readback for SsrEngine (docs/tasks/render-reflections.md).

import { renderTargetExtent } from '@arcward/core';
import { sceneDepthView } from '../frame/scene-depth.ts';
import { PROBE_MIPS } from './probe.ts';
import {
  CHECKER_TRACE_MIN_WIDTH,
  clamp,
  DEFAULT_EDGE_MARGIN,
  DEFAULT_MAX_ROUGHNESS,
  DEFAULT_MAX_TRACE_DIST_M,
  finiteOr,
  INDIRECT_BYTES,
  QUARTER_TRACE_MIN_WIDTH,
  RESOLVE_PARAMS_BYTES,
  SSR_PARAMS_BYTES,
  type SsrPrepareOptions,
  ssrConfigForQuality,
  WET_FLAG_ZERO,
} from './ssr-math.ts';
import { drainRetiredSsrTargets, ensureSsrTargets, type SsrEngineState } from './ssr-targets.ts';

/** Updates uniform buffers, resize targets, and cached bind groups for the next SSR pass. */
export function prepareSsrFrame(s: SsrEngineState, opts: SsrPrepareOptions): void {
  if (s.destroyed) return;
  // Destroy targets retired on prior resize/frame now that prior command buffers were submitted (#771).
  drainRetiredSsrTargets(s);
  const tier = ssrConfigForQuality(opts.quality);
  const sceneW =
    Number.isFinite(opts.sceneWidth) && opts.sceneWidth >= 1 ? Math.floor(opts.sceneWidth) : 1;
  const sceneH =
    Number.isFinite(opts.sceneHeight) && opts.sceneHeight >= 1 ? Math.floor(opts.sceneHeight) : 1;
  const reflW = renderTargetExtent(sceneW, tier.scale);
  const reflH = renderTargetExtent(sceneH, tier.scale);
  ensureSsrTargets(s, sceneW, sceneH, reflW, reflH);

  if (opts.resetHistory) {
    s.historyValid = false;
    s.wetDryStreak = 0;
    s.wetGen++;
  }
  s.histIndex = 1 - s.histIndex;

  const safeTemporalAlpha = finiteOr(opts.temporalAlpha, 0);
  const temporalWanted = opts.motionView !== null && safeTemporalAlpha > 0.001;
  s.runResolve = temporalWanted;
  const alpha = s.historyValid && temporalWanted ? clamp(safeTemporalAlpha, 0, 0.95) : 0;
  const quarterTrace = temporalWanted && !opts.probeOnly && reflW >= QUARTER_TRACE_MIN_WIDTH;
  s.runQuarterTrace = quarterTrace;
  s.runCheckerTrace = quarterTrace && reflW >= CHECKER_TRACE_MIN_WIDTH;

  // Quarter Hi-Z mip is 1/16th of full-res depthTex; with 8-wide exact-order parallel hizMip1
  // prefetch in traceSsr, keeping Hi-Z enabled on temporal frames as well cuts total GPU time
  // (including csHiZQuarter) by ~41-52% on Apple Metal 3 (#736).
  s.runHiZ = !opts.probeOnly && Math.min(sceneW, sceneH) >= 32;
  s.runWetOpaque = tier.ssrOpaque && opts.enableWetOpaque && opts.normalRoughnessView !== null;
  if (s.runWetOpaque && !s.prevWetEnabled) {
    s.wetDryStreak = 0;
    s.wetGen++;
  }
  s.prevWetEnabled = s.runWetOpaque;
  if (opts.normalRoughnessView !== s.boundNrView) {
    s.boundNrView = opts.normalRoughnessView;
    s.wetDryStreak = 0;
    s.wetGen++;
  }

  const safeFrameIdx = Number.isFinite(opts.frameIndex) ? Math.floor(opts.frameIndex) : 0;
  const wetClassify = s.runWetOpaque && (s.wetDryStreak < 2 || (safeFrameIdx & 7) === 0);
  s.wetClassifyRan = wetClassify;
  const waterActive = opts.hasWaterSurface !== false;
  s.waterActive = waterActive;
  if (waterActive) {
    s.waterDirty = true;
  }
  const wetOnlyClassify = !waterActive && !s.waterDirty && wetClassify;
  s.sameRes = reflW === sceneW && reflH === sceneH;

  const p = s.ssrParamsData;
  p[0] = reflW;
  p[1] = reflH;
  p[2] = 1 / reflW;
  p[3] = 1 / reflH;
  p[4] = sceneW;
  p[5] = sceneH;
  p[6] = 1 / sceneW;
  p[7] = 1 / sceneH;
  p[8] = finiteOr(opts.waterHeightCamRelM, 0);
  p[9] = Math.max(1000, finiteOr(opts.ringRadiusM, 1e8));
  p[10] = Math.max(1, finiteOr(opts.maxTraceDistM, DEFAULT_MAX_TRACE_DIST_M));
  p[11] = DEFAULT_EDGE_MARGIN;
  p[12] = tier.maxSteps;
  p[13] = tier.binarySteps;
  p[14] = DEFAULT_MAX_ROUGHNESS;
  p[15] = clamp(opts.waterRoughness, 0, 1, 0.02);
  p[16] = opts.waterDepthView ? 1 : 0;
  p[17] = opts.probeOnly ? 1 : 0;
  p[18] = alpha;
  p[19] = safeFrameIdx & 63;
  p[20] = s.hizW;
  p[21] = s.hizH;
  p[22] = PROBE_MIPS - 1;
  p[23] = s.runHiZ && (waterActive || s.waterDirty) ? 1 : 0;
  p[24] = s.tilesX;
  p[25] = s.tilesY;
  p[26] = quarterTrace ? 1 : 0;
  p[27] = wetOnlyClassify ? 2 : wetClassify ? 1 : 0;
  p[28] = s.wetW;
  p[29] = s.wetH;
  p[30] = 1 / s.wetW;
  p[31] = 1 / s.wetH;
  s.ssrUseWaterDepth = p[16] > 0.5;
  s.ssrProbeOnly = p[17] > 0.5;
  s.ssrTemporal = p[18] > 0.01;
  s.ssrHizEnabled = p[23] > 0.5;
  let uploadedBytes = 0;
  const ssrU32 = s.ssrParamsU32;
  const prevSsrU32 = s.lastUploadedSsrU32;
  let ssrChanged = !s.hasUploadedSsrParams;
  if (!ssrChanged) {
    for (let i = 0; i < ssrU32.length; i++) {
      if (ssrU32[i] !== prevSsrU32[i]) {
        ssrChanged = true;
        break;
      }
    }
  }
  if (ssrChanged) {
    prevSsrU32.set(ssrU32);
    s.hasUploadedSsrParams = true;
    uploadedBytes += SSR_PARAMS_BYTES;
    s.device.queue.writeBuffer(s.pipes.ssrParamsBuf, 0, p.buffer, p.byteOffset, SSR_PARAMS_BYTES);
  }

  s.resolveParamsU32[0] = reflW;
  s.resolveParamsU32[1] = reflH;
  s.resolveParamsF32[2] = alpha;
  s.resolveParamsF32[3] = s.runCheckerTrace ? 2 + ((safeFrameIdx >> 2) & 1) : quarterTrace ? 1 : 0;
  s.resolveParamsU32[4] = sceneW;
  s.resolveParamsU32[5] = sceneH;
  s.resolveParamsF32[6] = 1 / reflW;
  s.resolveParamsF32[7] = 1 / reflH;
  const resU32 = s.resolveParamsU32;
  const prevResU32 = s.lastUploadedResolveU32;
  let resChanged = !s.hasUploadedResolveParams;
  if (!resChanged) {
    for (let i = 0; i < resU32.length; i++) {
      if (resU32[i] !== prevResU32[i]) {
        resChanged = true;
        break;
      }
    }
  }
  if (resChanged) {
    prevResU32.set(resU32);
    s.hasUploadedResolveParams = true;
    uploadedBytes += RESOLVE_PARAMS_BYTES;
    s.device.queue.writeBuffer(s.pipes.resolveParamsBuf, 0, s.resolveParamsU32);
  }
  s.lastUploadedBytes = uploadedBytes;

  if (s.hizBoundDepth !== opts.depthView && s.hizUniform && s.hizView) {
    s.hizInitBg = s.device.createBindGroup({
      label: 'reflections.hiz.init.bg',
      layout: s.pipes.hizInitLayout,
      entries: [
        { binding: 0, resource: { buffer: s.hizUniform } },
        { binding: 1, resource: sceneDepthView(s.device, opts.depthView) },
        { binding: 2, resource: s.hizView },
        { binding: 3, resource: s.pipes.nearestSampler },
      ],
    });
    s.hizBoundDepth = opts.depthView;
  }

  const wdView = opts.waterDepthView ?? s.pipes.dummyWaterDepthView;
  const nrView = opts.normalRoughnessView ?? s.pipes.dummyRgbaView;
  const hizReadView = s.hizView as GPUTextureView;

  if (
    !s.classifyBg ||
    s.boundClassifyRefs[0] !== opts.waterSurfaceView ||
    s.boundClassifyRefs[1] !== nrView
  ) {
    s.classifyBg = s.device.createBindGroup({
      label: 'reflections.classify.bg',
      layout: s.pipes.classifyLayout,
      entries: [
        { binding: 0, resource: { buffer: s.pipes.ssrParamsBuf } },
        { binding: 1, resource: opts.waterSurfaceView },
        { binding: 2, resource: nrView },
        { binding: 3, resource: { buffer: s.pipes.indirectBuf } },
        { binding: 4, resource: { buffer: s.tileStateBuf as GPUBuffer } },
        { binding: 5, resource: { buffer: s.waterTilesBuf as GPUBuffer } },
        { binding: 6, resource: { buffer: s.clearWaterTilesBuf as GPUBuffer } },
        { binding: 7, resource: { buffer: s.wetTilesBuf as GPUBuffer } },
        { binding: 8, resource: { buffer: s.clearWetTilesBuf as GPUBuffer } },
        { binding: 9, resource: s.pipes.nearestSampler },
      ],
    });
    s.boundClassifyRefs[0] = opts.waterSurfaceView;
    s.boundClassifyRefs[1] = nrView;
  }

  const refs = s.boundRefs;
  const bd = s.boundDims;
  const sameBindings =
    s.waterBg !== null &&
    bd[0] === sceneW &&
    bd[1] === sceneH &&
    bd[2] === reflW &&
    bd[3] === reflH &&
    refs[0] === opts.frameUniforms &&
    refs[1] === opts.sceneCopyView &&
    refs[2] === opts.depthView &&
    refs[3] === opts.waterSurfaceView &&
    refs[4] === wdView &&
    refs[5] === nrView &&
    refs[6] === opts.probeView &&
    refs[7] === opts.probeSampler;

  if (!sameBindings) {
    const makeBg = (label: string, dst: GPUTextureView, layout: GPUBindGroupLayout) =>
      s.device.createBindGroup({
        label,
        layout,
        entries: [
          { binding: 0, resource: { buffer: opts.frameUniforms } },
          { binding: 1, resource: { buffer: s.pipes.ssrParamsBuf } },
          { binding: 2, resource: opts.sceneCopyView },
          { binding: 3, resource: sceneDepthView(s.device, opts.depthView) },
          { binding: 4, resource: hizReadView },
          { binding: 5, resource: opts.waterSurfaceView },
          { binding: 6, resource: wdView },
          { binding: 7, resource: nrView },
          { binding: 8, resource: opts.probeView },
          { binding: 9, resource: s.pipes.linSampler },
          { binding: 10, resource: opts.probeSampler },
          { binding: 11, resource: dst },
          { binding: 12, resource: { buffer: s.pipes.wetFlagBuf } },
        ],
      });
    s.waterBg = makeBg('reflections.water.bg', s.rawView as GPUTextureView, s.pipes.ssrLayout);
    s.opaqueBg = makeBg('reflections.wetOpaque.bg', s.wetView as GPUTextureView, s.pipes.wetLayout);
    bd[0] = sceneW;
    bd[1] = sceneH;
    bd[2] = reflW;
    bd[3] = reflH;
    refs[0] = opts.frameUniforms;
    refs[1] = opts.sceneCopyView;
    refs[2] = opts.depthView;
    refs[3] = opts.waterSurfaceView;
    refs[4] = wdView;
    refs[5] = nrView;
    refs[6] = opts.probeView;
    refs[7] = opts.probeSampler;
  }

  const motionView = opts.motionView ?? s.pipes.dummyMotionView;
  if (!s.resolveBgs || s.boundMotion !== motionView || s.boundResolveWs !== opts.waterSurfaceView) {
    const [hv0, hv1] = s.histViews as [GPUTextureView, GPUTextureView];
    const makeResolveBg = (prev: GPUTextureView, dst: GPUTextureView, idx: number) =>
      s.device.createBindGroup({
        label: `reflections.resolve.bg${idx}`,
        layout: s.pipes.resolveLayout,
        entries: [
          { binding: 0, resource: { buffer: s.pipes.resolveParamsBuf } },
          { binding: 1, resource: s.rawView as GPUTextureView },
          { binding: 2, resource: prev },
          { binding: 3, resource: motionView },
          { binding: 4, resource: s.pipes.linSampler },
          { binding: 5, resource: dst },
          { binding: 6, resource: opts.waterSurfaceView },
          { binding: 7, resource: s.pipes.nearestSampler },
        ],
      });
    s.resolveBgs = [makeResolveBg(hv1, hv0, 0), makeResolveBg(hv0, hv1, 1)];
    s.boundMotion = motionView;
    s.boundResolveWs = opts.waterSurfaceView;
  }
  s.historyValid = temporalWanted;
}

/** Resets indirect counters and `wetFlag` before Pass 1 classify runs. */
export function clearSsrWetFlag(s: SsrEngineState, encoder: GPUCommandEncoder): void {
  if (s.destroyed) return;
  if (typeof encoder.copyBufferToBuffer === 'function') {
    encoder.copyBufferToBuffer(s.pipes.indirectInitBuf, 0, s.pipes.indirectBuf, 0, INDIRECT_BYTES);
  }
  if (!s.wetClassifyRan) return;
  if (typeof encoder.clearBuffer === 'function') {
    encoder.clearBuffer(s.pipes.wetFlagBuf, 0, 4);
  } else {
    s.device.queue.writeBuffer(s.pipes.wetFlagBuf, 0, WET_FLAG_ZERO);
  }
}

/** Starts a non-blocking GPU->CPU readback of `wetFlag` after `encodeIntoPass`. */
export function readbackSsrWetFlag(s: SsrEngineState, encoder: GPUCommandEncoder): void {
  if (s.destroyed || !s.wetClassifyRan || s.wetReadPending) return;
  const staging = s.pipes.wetFlagStaging;
  if (staging.mapState !== undefined && staging.mapState !== 'unmapped') return;
  if (
    typeof encoder.copyBufferToBuffer !== 'function' ||
    typeof staging.mapAsync !== 'function' ||
    typeof s.device.queue?.onSubmittedWorkDone !== 'function'
  ) {
    return;
  }
  encoder.copyBufferToBuffer(s.pipes.wetFlagBuf, 0, staging, 0, 4);
  s.wetReadPending = true;
  const gen = s.wetGen;
  const queue = s.device.queue;
  queueMicrotask(() => {
    void queue
      .onSubmittedWorkDone()
      .then(() => {
        if (s.destroyed || s.pipes.wetFlagStaging !== staging) return;
        return staging.mapAsync(GPUMapMode.READ);
      })
      .then(() => {
        if (s.destroyed || s.pipes.wetFlagStaging !== staging) return;
        try {
          const wet = new Uint32Array(staging.getMappedRange())[0] ?? 1;
          if (gen === s.wetGen) {
            s.wetDryStreak = wet !== 0 ? 0 : Math.min(s.wetDryStreak + 1, 8);
          }
        } finally {
          try {
            staging.unmap();
          } catch {
            // Buffer may already be unmapped or destroyed on device loss.
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (s.pipes.wetFlagStaging === staging) s.wetReadPending = false;
      });
  });
}
