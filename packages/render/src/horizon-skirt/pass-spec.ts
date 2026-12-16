// Async specialized render-pipeline compilation cache for OverviewSkirtPass.
import { buildSpecializedSkirtColorDescs, buildSpecializedSkirtPrepassDesc } from './pipelines.ts';

interface SkirtSpecCache {
  readonly color: Array<GPURenderPipeline | null>;
  readonly equal: Array<GPURenderPipeline | null>;
  readonly colorPending: boolean[];
  readonly colorPromises: Array<Promise<void> | null>;
  readonly prepass: Array<GPURenderPipeline | null>;
  readonly prepassPending: boolean[];
  readonly prepassPromises: Array<Promise<void> | null>;
}

export function createSkirtSpecCache(): SkirtSpecCache {
  return {
    color: [null, null, null, null],
    equal: [null, null, null, null],
    colorPending: [false, false, false, false],
    colorPromises: [null, null, null, null],
    prepass: [null, null, null, null],
    prepassPending: [false, false, false, false],
    prepassPromises: [null, null, null, null],
  };
}

export function resetSkirtSpecCache(cache: SkirtSpecCache): void {
  cache.color.fill(null);
  cache.equal.fill(null);
  cache.colorPending.fill(false);
  cache.colorPromises.fill(null);
  cache.prepass.fill(null);
  cache.prepassPending.fill(false);
  cache.prepassPromises.fill(null);
}

export function countPendingSkirtSpecs(cache: SkirtSpecCache): number {
  let n = 0;
  for (let i = 0; i < cache.colorPending.length; i++) {
    if (cache.colorPending[i]) n++;
  }
  for (let i = 0; i < cache.prepassPending.length; i++) {
    if (cache.prepassPending[i]) n++;
  }
  return n;
}

export async function waitPendingSkirtSpecs(cache: SkirtSpecCache): Promise<void> {
  const pending: Promise<void>[] = [];
  for (let i = 0; i < cache.colorPromises.length; i++) {
    const p = cache.colorPromises[i];
    if (p) pending.push(p);
  }
  for (let i = 0; i < cache.prepassPromises.length; i++) {
    const p = cache.prepassPromises[i];
    if (p) pending.push(p);
  }
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

export function resolveSkirtPrepassPipeline(
  cache: SkirtSpecCache,
  device: GPUDevice,
  pipelineLayout: GPUPipelineLayout | null,
  module: GPUShaderModule | null,
  fallback: GPURenderPipeline,
  hasWater: boolean,
  hasBands: boolean,
  token: number,
  getToken: () => number,
  isDestroyed: () => boolean,
): GPURenderPipeline {
  const idx = (hasBands ? 2 : 0) | (hasWater ? 1 : 0);
  const cached = cache.prepass[idx];
  if (cached) return cached;
  if (cache.prepassPending[idx] || typeof device.createRenderPipelineAsync !== 'function') {
    return fallback;
  }
  if (!pipelineLayout || !module) return fallback;
  cache.prepassPending[idx] = true;
  try {
    const p = device
      .createRenderPipelineAsync(
        buildSpecializedSkirtPrepassDesc(pipelineLayout, module, idx, hasWater, hasBands),
      )
      .then(
        (pipe) => {
          if (getToken() !== token) return;
          cache.prepassPending[idx] = false;
          if (cache.prepassPromises[idx] === p) cache.prepassPromises[idx] = null;
          if (isDestroyed()) return;
          cache.prepass[idx] = pipe;
        },
        () => {
          if (getToken() !== token) return;
          cache.prepassPending[idx] = false;
          if (cache.prepassPromises[idx] === p) cache.prepassPromises[idx] = null;
        },
      );
    cache.prepassPromises[idx] = p;
  } catch {
    cache.prepassPending[idx] = false;
    cache.prepassPromises[idx] = null;
  }
  return fallback;
}

export function resolveSkirtColorPipeline(
  cache: SkirtSpecCache,
  device: GPUDevice,
  pipelineLayout: GPUPipelineLayout | null,
  module: GPUShaderModule | null,
  fallbackColor: GPURenderPipeline,
  fallbackEqual: GPURenderPipeline | null,
  hasAir: boolean,
  hasWater: boolean,
  useEqual: boolean,
  token: number,
  getToken: () => number,
  isDestroyed: () => boolean,
): GPURenderPipeline {
  const idx = (hasAir ? 2 : 0) | (hasWater ? 1 : 0);
  const cached = useEqual ? cache.equal[idx] : cache.color[idx];
  if (cached) return cached;
  const fallback = useEqual && fallbackEqual ? fallbackEqual : fallbackColor;
  if (cache.colorPending[idx] || typeof device.createRenderPipelineAsync !== 'function') {
    return fallback;
  }
  if (!pipelineLayout || !module) return fallback;
  cache.colorPending[idx] = true;
  const [colorDesc, equalDesc] = buildSpecializedSkirtColorDescs(
    pipelineLayout,
    module,
    idx,
    hasAir,
    hasWater,
  );
  try {
    const p = Promise.all([
      device.createRenderPipelineAsync(colorDesc),
      device.createRenderPipelineAsync(equalDesc),
    ]).then(
      ([pipeColor, pipeEqual]) => {
        if (getToken() !== token) return;
        cache.colorPending[idx] = false;
        if (cache.colorPromises[idx] === p) cache.colorPromises[idx] = null;
        if (isDestroyed()) return;
        cache.color[idx] = pipeColor;
        cache.equal[idx] = pipeEqual;
      },
      () => {
        if (getToken() !== token) return;
        cache.colorPending[idx] = false;
        if (cache.colorPromises[idx] === p) cache.colorPromises[idx] = null;
      },
    );
    cache.colorPromises[idx] = p;
  } catch {
    cache.colorPending[idx] = false;
    cache.colorPromises[idx] = null;
  }
  return fallback;
}
