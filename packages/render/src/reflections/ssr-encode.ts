// Compute & composite GPU pass encoding and async specialized pipeline selection for SsrEngine (docs/tasks/render-reflections.md).
import { REFLECTION_FORMAT, WET_DRAW_INDIRECT_OFFSET } from './ssr-math.ts';
import type { SsrEngineState } from './ssr-targets.ts';

/** Classifies active 16x16 water & wet-opaque tiles into indirect dispatch lists (Pass 1). */
export function encodeSsrClassify(s: SsrEngineState, pass: GPUComputePassEncoder): void {
  if (s.destroyed || !s.classifyBg) return;
  pass.setPipeline(s.pipes.classifyPipe);
  pass.setBindGroup(0, s.classifyBg);
  const wgX = s.usingSubgroupClassify ? Math.ceil(s.tilesX / 2) : s.tilesX;
  pass.dispatchWorkgroups(wgX, s.tilesY, 1);
}

function baselineWaterPipe(
  s: SsrEngineState,
  mode: 0 | 1 | 2,
  sameRes: boolean,
): GPUComputePipeline {
  const key = (mode << 6) | (sameRes ? 1 : 0);
  let pipe = s.pipes.ssrSpecPipes.get(key);
  if (!pipe) {
    const entryPoint =
      mode === 2 ? 'csWaterSsrChecker' : mode === 1 ? 'csWaterSsrQuarter' : 'csWaterSsr';
    const label =
      mode === 2
        ? 'reflections.waterChecker'
        : mode === 1
          ? 'reflections.waterQuarter'
          : 'reflections.water';
    pipe = s.device.createComputePipeline({
      label,
      layout: s.pipes.ssrPipeLayout,
      compute: {
        module: s.pipes.ssrMod,
        entryPoint,
        constants: {
          SSR_SAME_RES: sameRes ? 1 : 0,
        },
      },
    });
    s.pipes.ssrSpecPipes.set(key, pipe);
  }
  return pipe;
}

function requestSpecPipe(
  s: SsrEngineState,

  specKey: number,
  fallback: GPUComputePipeline,
  label: string,
  entryPoint: string,
  constants: Record<string, number>,
  pipeLayout: GPUPipelineLayout = s.pipes.ssrPipeLayout,
  shaderMod: GPUShaderModule = s.pipes.ssrMod,
): GPUComputePipeline {
  const cached = s.pipes.ssrSpecPipes.get(specKey);
  if (cached) return cached;
  if (typeof s.device.createComputePipelineAsync === 'function' && !s.ssrSpecPending.has(specKey)) {
    s.ssrSpecPending.add(specKey);
    void s.device
      .createComputePipelineAsync({
        label,
        layout: pipeLayout,
        compute: {
          module: shaderMod,
          entryPoint,
          constants,
        },
      })
      .then(
        (pipe) => {
          s.ssrSpecPending.delete(specKey);
          if (!s.destroyed) {
            s.pipes.ssrSpecPipes.set(specKey, pipe);
          }
        },
        () => {
          s.ssrSpecPending.delete(specKey);
        },
      );
  }
  return fallback;
}

function getWaterPipe(s: SsrEngineState, mode: 0 | 1 | 2, sameRes: boolean): GPUComputePipeline {
  const sameBit = sameRes ? 1 : 0;
  const hizBit = s.ssrHizEnabled ? 1 : 0;
  const wdBit = s.ssrUseWaterDepth ? 1 : 0;
  if (mode !== 0) {
    // Quarter/checker temporal shaders specialize only Hi-Z (pruning the unused Hi-Z loop) and
    // waterDepth (pruning Citardauq fallback), keeping SSR_TEMPORAL dynamic to avoid Metal 3
    // binary-search loop unrolling register pressure (#736).
    const specKey = (mode << 6) | (wdBit << 4) | (hizBit << 2) | (1 << 1) | sameBit;
    const cached = s.pipes.ssrSpecPipes.get(specKey);
    if (cached) return cached;
    const baseline = baselineWaterPipe(s, mode, sameRes);
    if (s.ssrSpecPending.has(specKey)) return baseline;
    const entryPoint = mode === 2 ? 'csWaterSsrChecker' : 'csWaterSsrQuarter';
    const label = mode === 2 ? 'reflections.waterChecker' : 'reflections.waterQuarter';
    return requestSpecPipe(s, specKey, baseline, label, entryPoint, {
      SSR_SAME_RES: sameBit,
      SSR_SPEC_HIZ: 1,
      SSR_HIZ_ENABLED: hizBit,
      SSR_SPEC_WATER_DEPTH: 1,
      SSR_USE_WATER_DEPTH: wdBit,
    });
  }
  const tempBit = s.ssrTemporal ? 1 : 0;
  const probeBit = s.ssrProbeOnly ? 1 : 0;
  const specKey =
    (probeBit << 5) | (wdBit << 4) | (tempBit << 3) | (hizBit << 2) | (1 << 1) | sameBit;
  const cached = s.pipes.ssrSpecPipes.get(specKey);
  if (cached) return cached;
  const baseline = baselineWaterPipe(s, mode, sameRes);
  if (s.ssrSpecPending.has(specKey)) return baseline;
  return requestSpecPipe(s, specKey, baseline, 'reflections.water', 'csWaterSsr', {
    SSR_SAME_RES: sameBit,
    SSR_USE_SPEC: 1,
    SSR_HIZ_ENABLED: hizBit,
    SSR_TEMPORAL: tempBit,
    SSR_USE_WATER_DEPTH: wdBit,
    SSR_PROBE_ONLY: probeBit,
  });
}

function getWetOpaquePipe(s: SsrEngineState): GPUComputePipeline {
  const hizBit = s.ssrHizEnabled ? 1 : 0;
  const probeBit = s.ssrProbeOnly ? 1 : 0;
  const specKey = (3 << 6) | (probeBit << 5) | (hizBit << 2) | (1 << 1);
  const cached = s.pipes.ssrSpecPipes.get(specKey);
  if (cached) return cached;
  if (s.ssrSpecPending.has(specKey)) return s.pipes.opaquePipe;
  return requestSpecPipe(
    s,
    specKey,
    s.pipes.opaquePipe,
    'reflections.wetOpaque',
    'csWetOpaqueSsr',
    {
      SSR_USE_SPEC: 1,
      SSR_HIZ_ENABLED: hizBit,
      SSR_PROBE_ONLY: probeBit,
    },
    s.pipes.wetPipeLayout,
    s.pipes.wetMod,
  );
}

/** Encodes indirect Hi-Z, active-tile water SSR, resolve and hero wet-opaque SSR (Pass 2). */
export function encodeSsrPasses(s: SsrEngineState, pass: GPUComputePassEncoder): void {
  if (s.destroyed || !s.waterBg || !s.tileReadBg) return;
  const ind = s.pipes.indirectBuf;
  const runWater = s.waterActive || s.waterDirty;
  if (runWater) {
    if (s.runHiZ && s.hizInitBg) {
      pass.setPipeline(s.pipes.hizInitPipe);
      pass.setBindGroup(0, s.hizInitBg);
      pass.dispatchWorkgroupsIndirect(ind, 0);
    }

    pass.setPipeline(s.pipes.clearWaterPipe);
    pass.setBindGroup(0, s.waterBg);
    pass.setBindGroup(1, s.tileReadBg);
    pass.dispatchWorkgroupsIndirect(ind, 48);

    const mode: 0 | 1 | 2 = s.runCheckerTrace ? 2 : s.runQuarterTrace ? 1 : 0;
    const waterPipe = getWaterPipe(s, mode, s.sameRes);
    pass.setPipeline(waterPipe);
    pass.setBindGroup(0, s.waterBg);
    pass.setBindGroup(1, s.tileReadBg);
    pass.dispatchWorkgroupsIndirect(ind, 16);

    if (s.runResolve) {
      const resolveBg = (s.resolveBgs as [GPUBindGroup, GPUBindGroup])[s.histIndex];
      pass.setPipeline(s.pipes.clearResolvePipe);
      pass.setBindGroup(0, resolveBg);
      pass.setBindGroup(1, s.tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 48);

      pass.setPipeline(
        s.runCheckerTrace
          ? s.pipes.resolveCheckerPipe
          : s.runQuarterTrace
            ? s.pipes.resolveQuarterPipe
            : s.pipes.resolvePipe,
      );
      pass.setBindGroup(0, resolveBg);
      pass.setBindGroup(1, s.tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 16);
    }
    if (!s.waterActive) {
      s.waterDirty = false;
    }
  }

  if (s.wetClassifyRan) {
    pass.setPipeline(s.pipes.clearWetPipe);
    pass.setBindGroup(0, s.opaqueBg);
    pass.setBindGroup(1, s.tileReadBg);
    pass.dispatchWorkgroupsIndirect(ind, 80);

    pass.setPipeline(getWetOpaquePipe(s));
    pass.setBindGroup(0, s.opaqueBg);
    pass.setBindGroup(1, s.tileReadBg);
    pass.dispatchWorkgroupsIndirect(ind, 64);
  }
}

function wetCompositePipeline(
  s: SsrEngineState,
  format: GPUTextureFormat,
  indirect: boolean,
): GPURenderPipeline {
  const cache = indirect ? s.compositePipes : s.compositeFullPipes;
  let pipe = cache.get(format);
  if (pipe) return pipe;
  const targets: [GPUColorTargetState] = [
    {
      format,
      blend: {
        color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
        alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
      },
    },
  ];
  pipe = indirect
    ? s.device.createRenderPipeline({
        label: `reflections.wetComposite.${format}`,
        layout: s.pipes.compositePipeLayout,
        vertex: {
          module: s.pipes.compositeMod,
          entryPoint: 'vsWetTile',
          buffers: [
            {
              arrayStride: 4,
              stepMode: 'instance',
              attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
            },
          ],
        },
        fragment: { module: s.pipes.compositeMod, entryPoint: 'fsAdd', targets },
        primitive: { topology: 'triangle-list' },
      })
    : s.device.createRenderPipeline({
        label: `reflections.wetComposite.full.${format}`,
        layout: s.pipes.compositePipeLayout,
        vertex: { module: s.pipes.compositeMod, entryPoint: 'vsFull' },
        fragment: { module: s.pipes.compositeMod, entryPoint: 'fsAdd', targets },
        primitive: { topology: 'triangle-list' },
      });
  cache.set(format, pipe);
  return pipe;
}

/** Additively blends hero-tier wet opaque reflections onto `colorView` (no STORAGE_BINDING needed). */
export function encodeSsrWetComposite(
  s: SsrEngineState,

  encoder: GPUCommandEncoder,
  colorView: GPUTextureView,
  format: GPUTextureFormat = REFLECTION_FORMAT,
): void {
  if (s.destroyed || !s.runWetOpaque || !s.wetCompositeBg) return;
  if (s.wetDryStreak >= 2) return;
  // Resolve the expected pipeline before opening the render pass so pipeline compilation
  // errors never leave an active GPURenderPassEncoder open or #compAttachment.view pinned.
  const wantIndirect = s.wetTilesBuf !== null;
  const preferredPipe = wetCompositePipeline(s, format, wantIndirect);
  let pass: GPURenderPassEncoder | null = null;
  try {
    s.pipes.compAttachment.view = colorView;
    pass = encoder.beginRenderPass(s.pipes.compPassDesc);
    const canIndirect =
      wantIndirect &&
      typeof pass.drawIndirect === 'function' &&
      typeof pass.setVertexBuffer === 'function';
    if (canIndirect) {
      pass.setPipeline(preferredPipe);
      pass.setBindGroup(0, s.wetCompositeBg);
      pass.setVertexBuffer(0, s.wetTilesBuf as GPUBuffer);
      pass.drawIndirect(s.pipes.indirectBuf, WET_DRAW_INDIRECT_OFFSET);
    } else {
      const fullPipe = wantIndirect ? wetCompositePipeline(s, format, false) : preferredPipe;
      pass.setPipeline(fullPipe);
      pass.setBindGroup(0, s.wetCompositeBg);
      pass.draw(3);
    }
  } finally {
    if (pass) pass.end();
    s.pipes.compAttachment.view = undefined as unknown as GPUTextureView;
  }
}
