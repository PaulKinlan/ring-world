// Resize-safe GPU render target & buffer lifecycle management for SsrEngine (docs/tasks/render-reflections.md).
import { renderTargetExtent } from '@arcward/core';
import {
  INDIRECT_SLOTS,
  REFLECTION_FORMAT,
  SSR_PARAMS_FLOATS,
  TILE_PX,
  WG_SIZE,
} from './ssr-math.ts';
import { createSsrPipelines, type SsrEnginePipelines } from './ssr-pipelines.ts';

/** Mutable GPU target, uniform cache, and pass-flag state owned by one `SsrEngine`. */
export interface SsrEngineState {
  readonly device: GPUDevice;
  readonly pipes: SsrEnginePipelines;
  readonly ssrSpecPending: Set<number>;
  readonly compositePipes: Map<GPUTextureFormat, GPURenderPipeline>;
  readonly compositeFullPipes: Map<GPUTextureFormat, GPURenderPipeline>;
  readonly ssrParamsData: Float32Array;
  readonly ssrParamsU32: Uint32Array;
  readonly lastUploadedSsrU32: Uint32Array;
  readonly resolveParamsU32: Uint32Array;
  readonly resolveParamsF32: Float32Array;
  readonly lastUploadedResolveU32: Uint32Array;
  readonly indirectResetU32: Uint32Array;
  readonly boundClassifyRefs: [unknown, unknown];
  readonly boundDims: [number, number, number, number];
  readonly boundRefs: unknown[];
  readonly retiredTextures: GPUTexture[];
  readonly retiredBuffers: GPUBuffer[];
  hasUploadedSsrParams: boolean;
  hasUploadedResolveParams: boolean;
  lastUploadedBytes: number;
  usingF16: boolean;
  usingSubgroupClassify: boolean;
  usingSubgroupSsr: boolean;
  sceneW: number;
  sceneH: number;
  reflW: number;
  reflH: number;
  wetW: number;
  wetH: number;
  tilesX: number;
  tilesY: number;
  hizW: number;
  hizH: number;
  hizTex: GPUTexture | null;
  hizView: GPUTextureView | null;
  hizUniform: GPUBuffer | null;
  hizInitBg: GPUBindGroup | null;
  hizBoundDepth: GPUTextureView | null;
  rawTex: GPUTexture | null;
  rawView: GPUTextureView | null;
  histTex: [GPUTexture, GPUTexture] | null;
  histViews: [GPUTextureView, GPUTextureView] | null;
  histIndex: number;
  historyValid: boolean;
  wetTex: GPUTexture | null;
  wetView: GPUTextureView | null;
  wetCompositeBg: GPUBindGroup | null;
  tileStateBuf: GPUBuffer | null;
  waterTilesBuf: GPUBuffer | null;
  clearWaterTilesBuf: GPUBuffer | null;
  wetTilesBuf: GPUBuffer | null;
  clearWetTilesBuf: GPUBuffer | null;
  tileReadBg: GPUBindGroup | null;
  classifyBg: GPUBindGroup | null;
  waterBg: GPUBindGroup | null;
  opaqueBg: GPUBindGroup | null;
  resolveBgs: [GPUBindGroup, GPUBindGroup] | null;
  boundMotion: GPUTextureView | null;
  boundResolveWs: GPUTextureView | null;
  boundNrView: GPUTextureView | null;
  wetDryStreak: number;
  wetReadPending: boolean;
  prevWetEnabled: boolean;
  wetGen: number;
  runHiZ: boolean;
  ssrHizEnabled: boolean;
  ssrTemporal: boolean;
  ssrProbeOnly: boolean;
  ssrUseWaterDepth: boolean;
  runResolve: boolean;
  runQuarterTrace: boolean;
  runCheckerTrace: boolean;
  runWetOpaque: boolean;
  wetClassifyRan: boolean;
  waterActive: boolean;
  waterDirty: boolean;
  sameRes: boolean;
  destroyed: boolean;
}

/** Allocates static pipelines and initializes mutable target/frame state for one `SsrEngine`. */
export function createSsrEngineState(device: GPUDevice): SsrEngineState {
  const pipes = createSsrPipelines(device);
  const ssrParamsData = new Float32Array(SSR_PARAMS_FLOATS);
  const resolveParamsU32 = new Uint32Array(8);
  return {
    device,
    pipes,
    ssrSpecPending: new Set(),
    compositePipes: new Map(),
    compositeFullPipes: new Map(),
    ssrParamsData,
    ssrParamsU32: new Uint32Array(ssrParamsData.buffer),
    lastUploadedSsrU32: new Uint32Array(SSR_PARAMS_FLOATS),
    resolveParamsU32,
    resolveParamsF32: new Float32Array(resolveParamsU32.buffer),
    lastUploadedResolveU32: new Uint32Array(8),
    indirectResetU32: new Uint32Array(INDIRECT_SLOTS * 4),
    boundClassifyRefs: [null, null],
    boundDims: [0, 0, 0, 0],
    boundRefs: [],
    retiredTextures: [],
    retiredBuffers: [],
    hasUploadedSsrParams: false,
    hasUploadedResolveParams: false,
    lastUploadedBytes: 0,
    usingF16: pipes.usingF16,
    usingSubgroupClassify: pipes.usingSubgroupClassify,
    usingSubgroupSsr: pipes.usingSubgroupSsr,
    sceneW: 0,
    sceneH: 0,
    reflW: 0,
    reflH: 0,
    wetW: 0,
    wetH: 0,
    tilesX: 0,
    tilesY: 0,
    hizW: 0,
    hizH: 0,
    hizTex: null,
    hizView: null,
    hizUniform: null,
    hizInitBg: null,
    hizBoundDepth: null,
    rawTex: null,
    rawView: null,
    histTex: null,
    histViews: null,
    histIndex: 0,
    historyValid: false,
    wetTex: null,
    wetView: null,
    wetCompositeBg: null,
    tileStateBuf: null,
    waterTilesBuf: null,
    clearWaterTilesBuf: null,
    wetTilesBuf: null,
    clearWetTilesBuf: null,
    tileReadBg: null,
    classifyBg: null,
    waterBg: null,
    opaqueBg: null,
    resolveBgs: null,
    boundMotion: null,
    boundResolveWs: null,
    boundNrView: null,
    wetDryStreak: 0,
    wetReadPending: false,
    prevWetEnabled: false,
    wetGen: 0,
    runHiZ: false,
    ssrHizEnabled: false,
    ssrTemporal: true,
    ssrProbeOnly: false,
    ssrUseWaterDepth: false,
    runResolve: false,
    runQuarterTrace: false,
    runCheckerTrace: false,
    runWetOpaque: false,
    wetClassifyRan: false,
    waterActive: true,
    waterDirty: true,
    sameRes: false,
    destroyed: false,
  };
}

/** Destroys targets and buffers retired on prior frame resizes. */
export function drainRetiredSsrTargets(s: SsrEngineState): void {
  for (let i = 0; i < s.retiredTextures.length; i++) {
    (s.retiredTextures[i] as GPUTexture).destroy();
  }
  s.retiredTextures.length = 0;
  for (let i = 0; i < s.retiredBuffers.length; i++) {
    (s.retiredBuffers[i] as GPUBuffer).destroy();
  }
  s.retiredBuffers.length = 0;
}

/** Ensures Hi-Z, raw, temporal history, wet-opaque, and tile-list GPU targets match the current dimensions. */
export function ensureSsrTargets(
  s: SsrEngineState,
  sceneW: number,
  sceneH: number,
  reflW: number,
  reflH: number,
): void {
  if (
    sceneW === s.sceneW &&
    sceneH === s.sceneH &&
    reflW === s.reflW &&
    reflH === s.reflH &&
    s.rawTex
  ) {
    return;
  }

  const hizW = Math.max(1, Math.ceil(sceneW / 4));
  const hizH = Math.max(1, Math.ceil(sceneH / 4));
  const wetW = renderTargetExtent(sceneW, 0.5);
  const wetH = renderTargetExtent(sceneH, 0.5);
  const tilesX = Math.max(1, Math.ceil(reflW / TILE_PX));
  const tilesY = Math.max(1, Math.ceil(reflH / TILE_PX));
  const numTiles = Math.max(1, tilesX * tilesY);
  const tileBufBytes = numTiles * 4;
  const storageUsage =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.STORAGE ?? 0x80) : 0x80;
  const vertexUsage =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.VERTEX ?? 0x20) : 0x20;
  const uniformUsage =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.UNIFORM ?? 0x40) : 0x40;
  const copyDstUsage =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_DST ?? 0x08) : 0x08;
  const texBindingStorage =
    typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
      : 0x04 | 0x08;
  const reflUsage =
    typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC
      : 0x04 | 0x08 | 0x01;

  let nextHizTex: GPUTexture | null = null;
  let nextHizUniform: GPUBuffer | null = null;
  let nextRawTex: GPUTexture | null = null;
  let nextH0: GPUTexture | null = null;
  let nextH1: GPUTexture | null = null;
  let nextWetTex: GPUTexture | null = null;
  let nextTileStateBuf: GPUBuffer | null = null;
  let nextWaterTilesBuf: GPUBuffer | null = null;
  let nextClearWaterTilesBuf: GPUBuffer | null = null;
  let nextWetTilesBuf: GPUBuffer | null = null;
  let nextClearWetTilesBuf: GPUBuffer | null = null;

  let nextHizView: GPUTextureView;
  let nextRawView: GPUTextureView;
  let nextH0View: GPUTextureView;
  let nextH1View: GPUTextureView;
  let nextWetView: GPUTextureView;
  let nextWetCompositeBg: GPUBindGroup;
  let nextTileReadBg: GPUBindGroup;

  try {
    nextHizTex = s.device.createTexture({
      label: 'reflections.hiz',
      size: { width: hizW, height: hizH },
      mipLevelCount: 1,
      format: 'r32float',
      usage: texBindingStorage,
    });
    nextHizView = nextHizTex.createView();
    nextHizUniform = s.device.createBuffer({
      label: 'reflections.hiz.u0',
      size: 16,
      usage: uniformUsage | copyDstUsage,
    });
    const dimScratch = new Uint32Array([sceneW, sceneH, hizW, hizH]);
    s.device.queue.writeBuffer(nextHizUniform, 0, dimScratch);

    nextRawTex = s.device.createTexture({
      label: 'reflections.raw',
      size: { width: reflW, height: reflH },
      format: REFLECTION_FORMAT,
      usage: reflUsage,
    });
    nextRawView = nextRawTex.createView();
    nextH0 = s.device.createTexture({
      label: 'reflections.history0',
      size: { width: reflW, height: reflH },
      format: REFLECTION_FORMAT,
      usage: reflUsage,
    });
    nextH1 = s.device.createTexture({
      label: 'reflections.history1',
      size: { width: reflW, height: reflH },
      format: REFLECTION_FORMAT,
      usage: reflUsage,
    });
    nextH0View = nextH0.createView();
    nextH1View = nextH1.createView();

    nextWetTex = s.device.createTexture({
      label: 'reflections.wetOpaque',
      size: { width: wetW, height: wetH },
      format: s.pipes.wetFormat,
      usage: texBindingStorage,
    });
    nextWetView = nextWetTex.createView();
    nextWetCompositeBg = s.device.createBindGroup({
      label: 'reflections.wetComposite',
      layout: s.pipes.compositeLayout,
      entries: [
        { binding: 0, resource: nextWetView },
        { binding: 1, resource: s.pipes.linSampler },
        { binding: 2, resource: { buffer: s.pipes.ssrParamsBuf } },
      ],
    });

    nextTileStateBuf = s.device.createBuffer({
      label: 'reflections.tileState',
      size: tileBufBytes,
      usage: storageUsage | copyDstUsage,
    });
    nextWaterTilesBuf = s.device.createBuffer({
      label: 'reflections.waterTiles',
      size: tileBufBytes,
      usage: storageUsage,
    });
    nextClearWaterTilesBuf = s.device.createBuffer({
      label: 'reflections.clearWaterTiles',
      size: tileBufBytes,
      usage: storageUsage,
    });
    nextWetTilesBuf = s.device.createBuffer({
      label: 'reflections.wetTiles',
      size: tileBufBytes,
      usage: storageUsage | vertexUsage,
    });
    nextClearWetTilesBuf = s.device.createBuffer({
      label: 'reflections.clearWetTiles',
      size: tileBufBytes,
      usage: storageUsage,
    });
    nextTileReadBg = s.device.createBindGroup({
      label: 'reflections.tileRead',
      layout: s.pipes.tileReadLayout,
      entries: [
        { binding: 0, resource: { buffer: nextWaterTilesBuf } },
        { binding: 1, resource: { buffer: nextClearWaterTilesBuf } },
        { binding: 2, resource: { buffer: nextWetTilesBuf } },
        { binding: 3, resource: { buffer: nextClearWetTilesBuf } },
      ],
    });
  } catch (err) {
    nextHizTex?.destroy();
    nextHizUniform?.destroy();
    nextRawTex?.destroy();
    nextH0?.destroy();
    nextH1?.destroy();
    nextWetTex?.destroy();
    nextTileStateBuf?.destroy();
    nextWaterTilesBuf?.destroy();
    nextClearWaterTilesBuf?.destroy();
    nextWetTilesBuf?.destroy();
    nextClearWetTilesBuf?.destroy();
    throw err;
  }

  releaseSsrTargets(s, true);
  s.sceneW = sceneW;
  s.sceneH = sceneH;
  s.reflW = reflW;
  s.reflH = reflH;
  s.wetW = wetW;
  s.wetH = wetH;
  s.tilesX = tilesX;
  s.tilesY = tilesY;
  s.hizW = hizW;
  s.hizH = hizH;
  s.historyValid = false;
  s.waterDirty = true;
  s.wetDryStreak = 0;
  s.wetGen++;

  s.hizTex = nextHizTex;
  s.hizView = nextHizView;
  s.hizUniform = nextHizUniform;
  s.rawTex = nextRawTex;
  s.rawView = nextRawView;
  s.histTex = [nextH0, nextH1];
  s.histViews = [nextH0View, nextH1View];
  s.wetTex = nextWetTex;
  s.wetView = nextWetView;
  s.wetCompositeBg = nextWetCompositeBg;
  s.tileStateBuf = nextTileStateBuf;
  s.waterTilesBuf = nextWaterTilesBuf;
  s.clearWaterTilesBuf = nextClearWaterTilesBuf;
  s.wetTilesBuf = nextWetTilesBuf;
  s.clearWetTilesBuf = nextClearWetTilesBuf;
  s.tileReadBg = nextTileReadBg;

  const r = s.indirectResetU32;
  r.fill(0);
  r[1] = Math.ceil(hizH / WG_SIZE);
  r[2] = 1;
  for (let s = 1; s < 6; s++) {
    r[s * 4 + 1] = 1;
    r[s * 4 + 2] = 1;
  }
  r[24] = 6; // drawIndirect vertexCount per active wet tile quad
  s.device.queue.writeBuffer(s.pipes.indirectInitBuf, 0, r);
}

/** Releases or retires per-resolution targets, buffers, and cached bind groups. */
function releaseSsrTargets(s: SsrEngineState, retireOnly: boolean): void {
  const disposeTex = (t: GPUTexture | null) => {
    if (!t) return;
    if (retireOnly) s.retiredTextures.push(t);
    else t.destroy();
  };
  const disposeBuf = (b: GPUBuffer | null) => {
    if (!b) return;
    if (retireOnly) s.retiredBuffers.push(b);
    else b.destroy();
  };
  disposeTex(s.hizTex);
  disposeBuf(s.hizUniform);
  disposeTex(s.rawTex);
  if (s.histTex) {
    disposeTex(s.histTex[0]);
    disposeTex(s.histTex[1]);
  }
  disposeTex(s.wetTex);
  disposeBuf(s.tileStateBuf);
  disposeBuf(s.waterTilesBuf);
  disposeBuf(s.clearWaterTilesBuf);
  disposeBuf(s.wetTilesBuf);
  disposeBuf(s.clearWetTilesBuf);
  s.hizTex = null;
  s.hizView = null;
  s.hizUniform = null;
  s.hizInitBg = null;
  s.hizBoundDepth = null;
  s.rawTex = null;
  s.rawView = null;
  s.histTex = null;
  s.histViews = null;
  s.wetTex = null;
  s.wetView = null;
  s.wetW = 0;
  s.wetH = 0;
  s.tilesX = 0;
  s.tilesY = 0;
  s.hizW = 0;
  s.hizH = 0;
  s.wetCompositeBg = null;
  s.tileStateBuf = null;
  s.waterTilesBuf = null;
  s.clearWaterTilesBuf = null;
  s.wetTilesBuf = null;
  s.clearWetTilesBuf = null;
  s.tileReadBg = null;
  s.classifyBg = null;
  s.boundClassifyRefs[0] = null;
  s.boundClassifyRefs[1] = null;
  s.waterBg = null;
  s.opaqueBg = null;
  s.resolveBgs = null;
  s.boundMotion = null;
  s.boundResolveWs = null;
  s.boundDims[0] = 0;
}

/** Destroys all GPU targets, static buffers, samplers, and cached pipelines owned by `SsrEngine`. */
export function destroySsrState(s: SsrEngineState): void {
  if (s.destroyed) return;
  s.destroyed = true;
  s.usingF16 = false;
  s.usingSubgroupSsr = false;
  s.hasUploadedSsrParams = false;
  s.hasUploadedResolveParams = false;
  s.lastUploadedBytes = 0;
  drainRetiredSsrTargets(s);
  releaseSsrTargets(s, false);
  s.pipes.dummyWaterDepth.destroy();
  s.pipes.dummyRgba.destroy();
  s.pipes.dummyMotion.destroy();
  s.pipes.ssrParamsBuf.destroy();
  s.pipes.resolveParamsBuf.destroy();
  s.pipes.wetFlagBuf.destroy();
  s.pipes.wetFlagStaging.destroy();
  s.pipes.indirectBuf.destroy();
  s.pipes.indirectInitBuf.destroy();
  s.pipes.ssrSpecPipes.clear();
  s.ssrSpecPending.clear();
  s.compositePipes.clear();
  s.compositeFullPipes.clear();
  s.pipes.compAttachment.view = undefined as unknown as GPUTextureView;
}
