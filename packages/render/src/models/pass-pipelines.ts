// GPU pipeline compilation, async specialization cache, and material uniform upload for ModelPass.
import { MODEL_VERTEX_LAYOUT, RENDER_TARGETS, type RingSpec } from '@arcward/core';
import { AmbientResources } from '../ambient/resources.ts';
import {
  registerShadowCaster,
  SHADOW_DEPTH_STENCIL,
  SHADOW_FRONT_FACE,
  type ShadowCaster,
  shadowCasterLayout,
} from '../shadows/casters.ts';
import { ShadowResources } from '../shadows/resources.ts';
import {
  createModelMaterialBindGroupLayout,
  MODEL_MATERIAL_UNIFORM_BYTES,
  MODEL_MATERIAL_UNIFORM_FLOATS,
  type ModelMaterialParams,
  writeModelMaterialUniforms,
} from './material/index.ts';
import { buildModelShaderWgsl, MODEL_CASTER_WGSL } from './model.wgsl.ts';
import {
  GPU_BUF_COPY_DST,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  type ModelSpecPipelines,
  orderedLayouts,
  SPEC_ALL_MASK,
} from './pass-shared.ts';

type CompileMask = (mask: number) => Promise<ModelSpecPipelines>;

export interface ModelPipelineState {
  shadows: ShadowResources | null;
  ambient: AmbientResources | null;
  unregisterCaster: (() => void) | null;
  groupLayout: GPUBindGroupLayout | null;
  rolesBuffer: GPUBuffer | null;
  materialBuffer: GPUBuffer | null;
  materialBindGroup: GPUBindGroup | null;
  readonly materialData: Float32Array;
  active: ModelSpecPipelines | null;
  pShadow: GPURenderPipeline | null;
  pShadowFade: GPURenderPipeline | null;
  compileMask: CompileMask | null;
  readonly specPipes: Map<number, ModelSpecPipelines>;
  readonly specPending: Set<number>;
  readonly specWaiters: Set<() => void>;
  materialSpecMask: number;
  usingF16: boolean;
}

export function createModelPipelineState(): ModelPipelineState {
  return {
    shadows: null,
    ambient: null,
    unregisterCaster: null,
    groupLayout: null,
    rolesBuffer: null,
    materialBuffer: null,
    materialBindGroup: null,
    materialData: new Float32Array(MODEL_MATERIAL_UNIFORM_FLOATS),
    active: null,
    pShadow: null,
    pShadowFade: null,
    compileMask: null,
    specPipes: new Map(),
    specPending: new Set(),
    specWaiters: new Set(),
    materialSpecMask: SPEC_ALL_MASK,
    usingF16: false,
  };
}

function notifySpecWaiters(state: ModelPipelineState): void {
  for (const resolve of state.specWaiters) resolve();
  state.specWaiters.clear();
}

export function releaseModelPipelines(state: ModelPipelineState): void {
  state.unregisterCaster?.();
  state.unregisterCaster = null;
  state.groupLayout = null;
  state.rolesBuffer?.destroy();
  state.rolesBuffer = null;
  state.materialBuffer?.destroy();
  state.materialBuffer = null;
  state.materialBindGroup = null;
  state.shadows?.release();
  state.shadows = null;
  state.ambient?.release();
  state.ambient = null;
  state.active = null;
  state.pShadow = null;
  state.pShadowFade = null;
  state.compileMask = null;
  state.specPipes.clear();
  state.specPending.clear();
  state.usingF16 = false;
  notifySpecWaiters(state);
  state.materialSpecMask = SPEC_ALL_MASK;
}

const cancelled = Symbol('model init superseded');

/** One compiler per shader precision and init generation. Submit one pipeline at a time. */
function materialCompiler(
  compile: (desc: GPURenderPipelineDescriptor) => Promise<GPURenderPipeline>,
  layout: GPUPipelineLayout,
  vertex: GPUVertexState,
  isStale: () => boolean,
): CompileMask {
  const primitive: GPUPrimitiveState = {
    topology: 'triangle-list',
    frontFace: 'cw',
    cullMode: 'back',
  };
  const writeDepth: GPUDepthStencilState = {
    format: 'depth32float',
    depthWriteEnabled: true,
    depthCompare: 'greater',
  };
  const equalDepth: GPUDepthStencilState = {
    format: 'depth32float',
    depthWriteEnabled: false,
    depthCompare: 'equal',
  };
  const prepassTargets: GPUColorTargetState[] = [
    { format: RENDER_TARGETS.normalRoughness.format },
    { format: RENDER_TARGETS.motion.format },
  ];
  const litTargets: GPUColorTargetState[] = [{ format: 'rgba16float' }];
  const pipeline = (
    label: string,
    entryPoint: string,
    constants?: Record<string, number>,
    depthStencil = writeDepth,
    targets = litTargets,
  ) =>
    compile({
      label: `models.${label}`,
      layout,
      vertex,
      primitive,
      depthStencil,
      fragment: { module: vertex.module, entryPoint, constants, targets },
    });

  const base = async (suffix: string, constants?: Record<string, number>) => ({
    pPrepass: await pipeline(
      `prepass${suffix}`,
      'fsPrepass',
      constants,
      writeDepth,
      prepassTargets,
    ),
    pPrepassFade: await pipeline(
      `prepass.fade${suffix}`,
      'fsPrepassFade',
      constants,
      writeDepth,
      prepassTargets,
    ),
    pLit: await pipeline(`lit${suffix}`, 'fs', constants),
    pLitFade: await pipeline(`lit.fade${suffix}`, 'fsFade', constants),
    pLitEqual: await pipeline(`lit.equal${suffix}`, 'fs', constants, equalDepth),
  });
  let general: ModelSpecPipelines | undefined;
  const fallback = async () => {
    if (!general) {
      const full = await base('');
      general = {
        ...full,
        pLitMacro: full.pLit,
        pLitMacroFade: full.pLitFade,
        pLitMacroEqual: full.pLitEqual,
      };
    }
    return general;
  };
  return async (mask) => {
    const constants = {
      MM_HAS_STAIN: mask & 1 ? 1 : 0,
      MM_HAS_RUST: mask & 2 ? 1 : 0,
      MM_HAS_HEAVY: mask & 4 ? 1 : 0,
      MM_HAS_DUST: mask & 8 ? 1 : 0,
      MM_HAS_COVER: mask & 16 ? 1 : 0,
    };
    const macro = { ...constants, MODEL_MACRO_ONLY: 1 };
    // The shader defaults enable all branches, so mask 31 shares its five full pipelines.
    const all = mask === SPEC_ALL_MASK ? await fallback() : null;
    try {
      const full = all ?? (await base(`.${mask}`, constants));
      return {
        ...full,
        pLitMacro: await pipeline(`lit.macro.${mask}`, 'fs', macro),
        pLitMacroFade: await pipeline(`lit.macro.fade.${mask}`, 'fsFade', macro),
        pLitMacroEqual: await pipeline(`lit.macro.equal.${mask}`, 'fs', macro, equalDepth),
      };
    } catch (err) {
      if (isStale()) throw err;
      return fallback();
    }
  };
}

export async function initModelPipelines(
  device: GPUDevice,
  state: ModelPipelineState,
  rolesByteLength: number,
  ring: RingSpec,
  override: Partial<ModelMaterialParams> | null,
  isStale: () => boolean,
  onErrorCurrent: () => void,
): Promise<boolean> {
  let shadows: ShadowResources | null = null;
  let ambient: AmbientResources | null = null;
  let materialBuffer: GPUBuffer | null = null;
  let rolesBuffer: GPUBuffer | null = null;
  try {
    const mask = prepareMaterial(state.materialData, ring, override);
    shadows = ShadowResources.acquire(device);
    ambient = AmbientResources.acquire(device);
    const groupLayout = device.createBindGroupLayout({
      label: 'models',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const materialLayout = createModelMaterialBindGroupLayout(device, 0);
    const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const casterModule = device.createShaderModule({
      label: 'models.shadow',
      code: MODEL_CASTER_WGSL,
    });
    const layout = device.createPipelineLayout({
      label: 'models',
      bindGroupLayouts: orderedLayouts(groupLayout, shadows.layout, ambient.layout, materialLayout),
    });
    const casterLayout = device.createPipelineLayout({
      label: 'models.shadow',
      bindGroupLayouts: [shadowCasterLayout(device), groupLayout],
    });
    const vertexBuffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: MODEL_VERTEX_LAYOUT.strideBytes,
        stepMode: 'vertex',
        attributes: MODEL_VERTEX_LAYOUT.attributes.map((a) => ({
          format: a.format,
          offset: a.offset,
          shaderLocation: a.shaderLocation,
        })),
      },
    ];
    const compilePipeline = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
      if (isStale()) throw cancelled;
      return typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));
    };
    const compileMain = async (usingF16: boolean) => {
      const module = device.createShaderModule({
        label: usingF16 ? 'models.f16' : 'models',
        code: buildModelShaderWgsl(undefined, usingF16),
      });
      const vertex: GPUVertexState = { module, entryPoint: 'vs', buffers: vertexBuffers };
      const compileMask = materialCompiler(compilePipeline, layout, vertex, isStale);
      return { compileMask, usingF16, active: await compileMask(mask) };
    };
    const main = await compileMain(hasF16).catch((err) => {
      if (!hasF16 || isStale()) throw err;
      return compileMain(false);
    });
    const caster: GPURenderPipelineDescriptor = {
      label: 'models.shadow',
      layout: casterLayout,
      vertex: { module: casterModule, entryPoint: 'vsShadow', buffers: vertexBuffers },
      primitive: { topology: 'triangle-list', frontFace: SHADOW_FRONT_FACE, cullMode: 'back' },
      depthStencil: SHADOW_DEPTH_STENCIL,
    };
    const pShadow = await compilePipeline(caster);
    const pShadowFade = await compilePipeline({
      ...caster,
      label: 'models.shadow.fade',
      fragment: { module: casterModule, entryPoint: 'fsShadowFade', targets: [] },
    });
    if (isStale()) throw cancelled;

    rolesBuffer = device.createBuffer({
      label: 'models.roles',
      size: rolesByteLength,
      usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
    });
    materialBuffer = device.createBuffer({
      label: 'models.material',
      size: MODEL_MATERIAL_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    const materialBindGroup = device.createBindGroup({
      label: 'models.material',
      layout: materialLayout,
      entries: [{ binding: 0, resource: { buffer: materialBuffer } }],
    });
    state.materialSpecMask = mask;
    publishMaterial(device, materialBuffer, state, main.active);
    state.shadows = shadows;
    state.ambient = ambient;
    state.usingF16 = main.usingF16;
    state.groupLayout = groupLayout;
    state.rolesBuffer = rolesBuffer;
    state.materialBuffer = materialBuffer;
    state.materialBindGroup = materialBindGroup;
    state.specPipes.set(mask, main.active);
    state.compileMask = main.compileMask;
    state.pShadow = pShadow;
    state.pShadowFade = pShadowFade;
    return true;
  } catch (err) {
    materialBuffer?.destroy();
    rolesBuffer?.destroy();
    shadows?.release();
    ambient?.release();
    if (err === cancelled) return false;
    if (!isStale()) onErrorCurrent();
    throw err;
  }
}

export function registerModelPassCaster(
  device: GPUDevice,
  state: ModelPipelineState,
  caster: ShadowCaster,
): void {
  state.unregisterCaster = registerShadowCaster(device, caster);
}

function prepareMaterial(
  data: Float32Array,
  ring: RingSpec | null,
  override: Partial<ModelMaterialParams> | null,
): number {
  writeModelMaterialUniforms(data, {
    cultureSeed: override?.cultureSeed ?? ring?.seed ?? 0,
    palette: override?.palette,
    condition: override?.condition ?? ring?.condition ?? 'pristine',
    province: override?.province,
  });
  const wx = data[40] as number;
  const dustW = data[47] as number;
  const coverPeak = data[54] as number;
  const hasWeather = wx >= 0.001;
  return (
    (hasWeather ? 1 : 0) |
    (hasWeather && wx + 0.08 > 0.25 ? 2 : 0) |
    (hasWeather && wx + 0.08 > 0.7 ? 4 : 0) |
    (dustW !== 0 ? 8 : 0) |
    (coverPeak > 0 ? 16 : 0)
  );
}

/** The CPU block stages the latest request; the GPU block always matches the active set. */
function publishMaterial(
  device: GPUDevice,
  buffer: GPUBuffer,
  state: ModelPipelineState,
  pipes: ModelSpecPipelines,
): void {
  const data = state.materialData;
  device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
  state.active = pipes;
}

export function uploadModelMaterial(
  device: GPUDevice | null,
  state: ModelPipelineState,
  ring: RingSpec | null,
  override: Partial<ModelMaterialParams> | null,
  isStale: () => boolean,
): void {
  const buffer = state.materialBuffer;
  if (!device || !buffer || !state.compileMask) return;
  const mask = prepareMaterial(state.materialData, ring, override);
  state.materialSpecMask = mask;
  const cached = state.specPipes.get(mask);
  if (cached) {
    publishMaterial(device, buffer, state, cached);
    return;
  }
  if (state.specPending.has(mask)) return;
  state.specPending.add(mask);
  if (state.specPending.size === 1)
    void drainMasks(device, buffer, state, state.compileMask, isStale);
}

/** Keep the last complete set drawable until the requested mask is ready. */
async function drainMasks(
  device: GPUDevice,
  buffer: GPUBuffer,
  state: ModelPipelineState,
  compile: CompileMask,
  isStale: () => boolean,
) {
  for (const mask of state.specPending) {
    try {
      const pipes = await compile(mask);
      if (isStale()) return;
      state.specPipes.set(mask, pipes);
      if (state.materialSpecMask === mask) publishMaterial(device, buffer, state, pipes);
    } catch {
      // Both specialization and the general fallback failed. Keep the active set.
      if (isStale()) return;
    }
    state.specPending.delete(mask);
  }
  notifySpecWaiters(state);
}
