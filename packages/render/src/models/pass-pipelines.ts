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

export interface ModelPipelineState {
  shadows: ShadowResources | null;
  ambient: AmbientResources | null;
  unregisterCaster: (() => void) | null;
  groupLayout: GPUBindGroupLayout | null;
  rolesBuffer: GPUBuffer | null;
  materialBuffer: GPUBuffer | null;
  materialBindGroup: GPUBindGroup | null;
  readonly materialData: Float32Array;
  pPrepass: GPURenderPipeline | null;
  pPrepassFade: GPURenderPipeline | null;
  pLit: GPURenderPipeline | null;
  pLitFade: GPURenderPipeline | null;
  pLitEqual: GPURenderPipeline | null;
  pShadow: GPURenderPipeline | null;
  pShadowFade: GPURenderPipeline | null;
  shaderModule: GPUShaderModule | null;
  pipelineLayout: GPUPipelineLayout | null;
  specVertex: GPUVertexState | null;
  specPrimitive: GPUPrimitiveState | null;
  readonly specPipes: Map<number, ModelSpecPipelines>;
  readonly specPending: Set<number>;
  readonly specWaiters: Set<() => void>;
  materialSpecMask: number;
  usingF16: boolean;
}

/** Creates the empty pipeline/material/resource container for a ModelPass instance. */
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
    pPrepass: null,
    pPrepassFade: null,
    pLit: null,
    pLitFade: null,
    pLitEqual: null,
    pShadow: null,
    pShadowFade: null,
    shaderModule: null,
    pipelineLayout: null,
    specVertex: null,
    specPrimitive: null,
    specPipes: new Map<number, ModelSpecPipelines>(),
    specPending: new Set<number>(),
    specWaiters: new Set<() => void>(),
    materialSpecMask: SPEC_ALL_MASK,
    usingF16: false,
  };
}

/** Wakes callers awaiting `waitForPendingPipelines` when all pending compiles have settled. */
export function notifySpecWaiters(state: ModelPipelineState): void {
  if (state.specPending.size !== 0) return;
  for (const resolve of state.specWaiters) resolve();
  state.specWaiters.clear();
}

/** Releases GPU resources owned by `state` and resolves pending pipeline waiters. */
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
  state.pPrepass = null;
  state.pPrepassFade = null;
  state.pLit = null;
  state.pLitFade = null;
  state.pLitEqual = null;
  state.pShadow = null;
  state.pShadowFade = null;
  state.shaderModule = null;
  state.pipelineLayout = null;
  state.specVertex = null;
  state.specPrimitive = null;
  state.specPipes.clear();
  state.specPending.clear();
  state.usingF16 = false;
  notifySpecWaiters(state);
  state.materialSpecMask = SPEC_ALL_MASK;
}

/** Initializes layouts, base + shadow pipelines (with shader-f16 fallback), and uniform buffers. */
export async function initModelPipelines(
  device: GPUDevice,
  state: ModelPipelineState,
  rolesByteLength: number,
  isStale: () => boolean,
  onErrorCurrent: () => void,
): Promise<boolean> {
  let shadows: ShadowResources | null = null;
  let ambient: AmbientResources | null = null;
  let materialBuffer: GPUBuffer | null = null;
  let rolesBuffer: GPUBuffer | null = null;
  try {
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
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 2,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'read-only-storage' },
        },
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
    const prepassTargets: GPUColorTargetState[] = [
      { format: RENDER_TARGETS.normalRoughness.format },
      { format: RENDER_TARGETS.motion.format },
    ];
    const litTargets: GPUColorTargetState[] = [{ format: 'rgba16float' }];
    const compilePipeline = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));

    const compileMain = async (useF16: boolean) => {
      const module = device.createShaderModule({
        label: useF16 ? 'models.f16' : 'models',
        code: buildModelShaderWgsl(undefined, useF16),
      });
      const vertex: GPUVertexState = { module, entryPoint: 'vs', buffers: vertexBuffers };
      const lit = (label: string, entryPoint: string, depthStencil: GPUDepthStencilState) =>
        compilePipeline({
          label,
          layout,
          vertex,
          fragment: { module, entryPoint, targets: litTargets },
          primitive,
          depthStencil,
        });
      const pre = (label: string, entryPoint: string) =>
        compilePipeline({
          label,
          layout,
          vertex,
          fragment: { module, entryPoint, targets: prepassTargets },
          primitive,
          depthStencil: writeDepth,
        });
      const [pPrepass, pPrepassFade, pLit, pLitFade, pLitEqual] = await Promise.all([
        pre('models.prepass', 'fsPrepass'),
        pre('models.prepass.fade', 'fsPrepassFade'),
        lit('models.lit', 'fs', writeDepth),
        lit('models.lit.fade', 'fsFade', writeDepth),
        lit('models.lit.equal', 'fs', {
          format: 'depth32float',
          depthWriteEnabled: false,
          depthCompare: 'equal',
        }),
      ]);
      return {
        module,
        vertex,
        pPrepass,
        pPrepassFade,
        pLit,
        pLitFade,
        pLitEqual,
        usingF16: useF16,
      };
    };

    const compileMainWithFallback = async () => {
      try {
        return await compileMain(hasF16);
      } catch (err) {
        if (!hasF16 || isStale()) throw err;
        return await compileMain(false);
      }
    };

    const casterVertex: GPUVertexState = {
      module: casterModule,
      entryPoint: 'vsShadow',
      buffers: vertexBuffers,
    };
    const casterPrimitive: GPUPrimitiveState = {
      topology: 'triangle-list',
      frontFace: SHADOW_FRONT_FACE,
      cullMode: 'back',
    };

    const [main, pShadow, pShadowFade] = await Promise.all([
      compileMainWithFallback(),
      compilePipeline({
        label: 'models.shadow',
        layout: casterLayout,
        vertex: casterVertex,
        primitive: casterPrimitive,
        depthStencil: SHADOW_DEPTH_STENCIL,
      }),
      compilePipeline({
        label: 'models.shadow.fade',
        layout: casterLayout,
        vertex: casterVertex,
        fragment: { module: casterModule, entryPoint: 'fsShadowFade', targets: [] },
        primitive: casterPrimitive,
        depthStencil: SHADOW_DEPTH_STENCIL,
      }),
    ]);

    if (isStale()) {
      shadows.release();
      ambient.release();
      return false;
    }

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

    state.shadows = shadows;
    state.ambient = ambient;
    state.usingF16 = main.usingF16;
    state.groupLayout = groupLayout;
    state.rolesBuffer = rolesBuffer;
    state.materialBuffer = materialBuffer;
    state.materialBindGroup = materialBindGroup;
    state.pPrepass = main.pPrepass;
    state.pPrepassFade = main.pPrepassFade;
    state.pLit = main.pLit;
    state.pLitFade = main.pLitFade;
    state.pLitEqual = main.pLitEqual;
    state.pShadow = pShadow;
    state.pShadowFade = pShadowFade;
    state.shaderModule = main.module;
    state.pipelineLayout = layout;
    state.specVertex = main.vertex;
    state.specPrimitive = primitive;
    return true;
  } catch (err) {
    if (state.materialBuffer !== materialBuffer) materialBuffer?.destroy();
    if (state.rolesBuffer !== rolesBuffer) rolesBuffer?.destroy();
    if (state.shadows !== shadows) shadows?.release();
    if (state.ambient !== ambient) ambient?.release();
    if (!isStale()) onErrorCurrent();
    throw err;
  }
}

/** Registers the model shadow caster hook with `device` using the active ShadowResources. */
export function registerModelPassCaster(
  device: GPUDevice,
  state: ModelPipelineState,
  caster: ShadowCaster,
): void {
  state.unregisterCaster = registerShadowCaster(device, caster);
}

/** Writes the material uniform block and updates/requests the specialized pipeline mask. */
export function uploadModelMaterial(
  device: GPUDevice | null,
  state: ModelPipelineState,
  ring: RingSpec | null,
  override: Partial<ModelMaterialParams> | null,
  isStale: () => boolean,
): void {
  const buffer = state.materialBuffer;
  if (!device || !buffer) return;
  writeModelMaterialUniforms(state.materialData, {
    cultureSeed: override?.cultureSeed ?? ring?.seed ?? 0,
    palette: override?.palette,
    condition: override?.condition ?? ring?.condition ?? 'pristine',
    province: override?.province,
  });
  device.queue.writeBuffer(
    buffer,
    0,
    state.materialData.buffer,
    state.materialData.byteOffset,
    state.materialData.byteLength,
  );
  const wx = state.materialData[40] as number;
  const dustW = state.materialData[47] as number;
  const coverPeak = state.materialData[54] as number;
  const hasWeather = wx >= 0.001;
  const mask =
    (hasWeather ? 1 : 0) |
    (hasWeather && wx + 0.08 > 0.25 ? 2 : 0) |
    (hasWeather && wx + 0.08 > 0.7 ? 4 : 0) |
    (dustW !== 0 ? 8 : 0) |
    (coverPeak > 0 ? 16 : 0);
  state.materialSpecMask = mask;
  ensureSpecializedModelPipelines(device, state, mask, isStale);
}

function ensureSpecializedModelPipelines(
  device: GPUDevice,
  state: ModelPipelineState,
  mask: number,
  isStale: () => boolean,
): void {
  if (state.specPipes.has(mask) || state.specPending.has(mask)) return;
  const module = state.shaderModule;
  const layout = state.pipelineLayout;
  const vertex = state.specVertex;
  const primitive = state.specPrimitive;
  if (
    !module ||
    !layout ||
    !vertex ||
    !primitive ||
    typeof device.createRenderPipelineAsync !== 'function'
  ) {
    return;
  }
  state.specPending.add(mask);
  const constants: Record<string, number> = {
    MM_HAS_STAIN: mask & 1 ? 1 : 0,
    MM_HAS_RUST: mask & 2 ? 1 : 0,
    MM_HAS_HEAVY: mask & 4 ? 1 : 0,
    MM_HAS_DUST: mask & 8 ? 1 : 0,
    MM_HAS_COVER: mask & 16 ? 1 : 0,
  };
  const macroConstants: Record<string, number> = {
    ...constants,
    MODEL_MACRO_ONLY: 1,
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
  const reuseBase = mask === SPEC_ALL_MASK;
  try {
    void Promise.all([
      reuseBase && state.pPrepass
        ? Promise.resolve(state.pPrepass)
        : device.createRenderPipelineAsync({
            label: `models.prepass.${mask}`,
            layout,
            vertex,
            fragment: { module, entryPoint: 'fsPrepass', constants, targets: prepassTargets },
            primitive,
            depthStencil: writeDepth,
          }),
      reuseBase && state.pPrepassFade
        ? Promise.resolve(state.pPrepassFade)
        : device.createRenderPipelineAsync({
            label: `models.prepass.fade.${mask}`,
            layout,
            vertex,
            fragment: {
              module,
              entryPoint: 'fsPrepassFade',
              constants,
              targets: prepassTargets,
            },
            primitive,
            depthStencil: writeDepth,
          }),
      reuseBase && state.pLit
        ? Promise.resolve(state.pLit)
        : device.createRenderPipelineAsync({
            label: `models.lit.${mask}`,
            layout,
            vertex,
            fragment: { module, entryPoint: 'fs', constants, targets: litTargets },
            primitive,
            depthStencil: writeDepth,
          }),
      reuseBase && state.pLitFade
        ? Promise.resolve(state.pLitFade)
        : device.createRenderPipelineAsync({
            label: `models.lit.fade.${mask}`,
            layout,
            vertex,
            fragment: { module, entryPoint: 'fsFade', constants, targets: litTargets },
            primitive,
            depthStencil: writeDepth,
          }),
      reuseBase && state.pLitEqual
        ? Promise.resolve(state.pLitEqual)
        : device.createRenderPipelineAsync({
            label: `models.lit.equal.${mask}`,
            layout,
            vertex,
            fragment: { module, entryPoint: 'fs', constants, targets: litTargets },
            primitive,
            depthStencil: equalDepth,
          }),
      device.createRenderPipelineAsync({
        label: `models.lit.macro.${mask}`,
        layout,
        vertex,
        fragment: { module, entryPoint: 'fs', constants: macroConstants, targets: litTargets },
        primitive,
        depthStencil: writeDepth,
      }),
      device.createRenderPipelineAsync({
        label: `models.lit.macro.fade.${mask}`,
        layout,
        vertex,
        fragment: {
          module,
          entryPoint: 'fsFade',
          constants: macroConstants,
          targets: litTargets,
        },
        primitive,
        depthStencil: writeDepth,
      }),
      device.createRenderPipelineAsync({
        label: `models.lit.macro.equal.${mask}`,
        layout,
        vertex,
        fragment: { module, entryPoint: 'fs', constants: macroConstants, targets: litTargets },
        primitive,
        depthStencil: equalDepth,
      }),
    ]).then(
      ([
        pPrepass,
        pPrepassFade,
        pLit,
        pLitFade,
        pLitEqual,
        pLitMacro,
        pLitMacroFade,
        pLitMacroEqual,
      ]) => {
        state.specPending.delete(mask);
        if (isStale()) {
          notifySpecWaiters(state);
          return;
        }
        state.specPipes.set(mask, {
          pPrepass,
          pPrepassFade,
          pLit,
          pLitFade,
          pLitEqual,
          pLitMacro,
          pLitMacroFade,
          pLitMacroEqual,
        });
        notifySpecWaiters(state);
      },
      () => {
        state.specPending.delete(mask);
        notifySpecWaiters(state);
      },
    );
  } catch {
    state.specPending.delete(mask);
    notifySpecWaiters(state);
  }
}
