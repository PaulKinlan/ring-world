// WebGPU bind-group layout, specialized pipeline cache, async scheme prewarm, and f16 fallback for SkyPass.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { skyVerticalTau } from './atmosphere.ts';
import type { CylinderSourcesMode } from './cylinder-sources.ts';
import { isCappedCylinder } from './oneill.ts';
import {
  ALL_SKY_LIGHT_KINDS,
  finiteNonNeg,
  GPU_BUF_COPY_DST,
  GPU_BUF_UNIFORM,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  SKY_SHADER_F16_WGSL,
  SKY_SHADER_WGSL,
  SKY_UNIFORM_BYTES,
  type SkyLightKindIndex,
  safeDestroy,
  skyLightKindForRing,
} from './pass-shared.ts';

interface SkyPipelineState {
  device: GPUDevice | null;
  shaderModule: GPUShaderModule | null;
  pipelineLayout: GPUPipelineLayout | null;
  pipelines: (GPURenderPipeline | null)[];
  readonly specPipes: Map<number, GPURenderPipeline>;
  readonly pendingPrewarm: Set<Promise<void>>;
  initHasWall: boolean;
  initHasAtmos: boolean;
  initHasPlates: boolean;
  initIsCapped: boolean;
  compileGen: number;
  usingF16: boolean;
  layout: GPUBindGroupLayout | null;
  paramsBuffer: GPUBuffer | null;
  sampler: GPUSampler | null;
  bindGroup: GPUBindGroup | null;
  boundFrameUniforms: GPUBuffer | null;
}

export function createSkyPipelineState(): SkyPipelineState {
  return {
    device: null,
    shaderModule: null,
    pipelineLayout: null,
    pipelines: [null, null, null],
    specPipes: new Map<number, GPURenderPipeline>(),
    pendingPrewarm: new Set<Promise<void>>(),
    initHasWall: true,
    initHasAtmos: true,
    initHasPlates: true,
    initIsCapped: false,
    compileGen: 0,
    usingF16: false,
    layout: null,
    paramsBuffer: null,
    sampler: null,
    bindGroup: null,
    boundFrameUniforms: null,
  };
}

function buildSkyPipelineDesc(
  pipes: SkyPipelineState,
  kind: SkyLightKindIndex,
  camInside: boolean,
  hasWall: boolean,
  hasAtmos: boolean,
  hasPlates: boolean,
  isCapped: boolean,
  cylMode: CylinderSourcesMode = 0,
): GPURenderPipelineDescriptor {
  const module = pipes.shaderModule as GPUShaderModule;
  const layout = pipes.pipelineLayout as GPUPipelineLayout;
  return {
    label: `sky (lightKind=${kind},in=${camInside ? 1 : 0},w=${hasWall ? 1 : 0},a=${hasAtmos ? 1 : 0},p=${hasPlates ? 1 : 0}${isCapped ? ',c=1' : ''}${cylMode !== 0 ? `,cyl=${cylMode}` : ''})`,
    layout,
    vertex: { module, entryPoint: 'vs' },
    fragment: {
      module,
      entryPoint: 'fs',
      constants: {
        SKY_LIGHT_KIND: kind,
        SKY_CAM_INSIDE: camInside ? 1 : 0,
        SKY_HAS_WALL: hasWall ? 1 : 0,
        SKY_HAS_ATMOS: hasAtmos ? 1 : 0,
        SKY_HAS_PLATES: hasPlates ? 1 : 0,
        ...(isCapped ? { SKY_IS_CAPPED: 1 } : {}),
        ...(cylMode !== 0 ? { SKY_CYL_SOURCES: cylMode } : {}),
      },
      targets: [{ format: SCENE_COLOR_FORMAT }],
    },
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'equal',
    },
    primitive: { topology: 'triangle-list' },
  };
}

export function getSpecializedSkyPipeline(
  pipes: SkyPipelineState,
  device: GPUDevice,
  kind: SkyLightKindIndex,
  camInside: boolean,
  hasWall: boolean,
  hasAtmos: boolean,
  hasPlates: boolean,
  isCapped: boolean,
  cylMode: CylinderSourcesMode,
): GPURenderPipeline {
  const effPlates = kind === 0 ? hasPlates : false;
  // The per-kind fast path holds only scheme-lit pipelines; cylinder-source variants are keyed below.
  if (
    cylMode === 0 &&
    camInside &&
    hasWall === pipes.initHasWall &&
    hasAtmos === pipes.initHasAtmos &&
    isCapped === pipes.initIsCapped &&
    (kind !== 0 || effPlates === pipes.initHasPlates)
  ) {
    let pipeline = pipes.pipelines[kind];
    if (!pipeline) {
      pipeline = device.createRenderPipeline(
        buildSkyPipelineDesc(pipes, kind, true, hasWall, hasAtmos, effPlates, isCapped),
      );
      pipes.pipelines[kind] = pipeline;
    }
    return pipeline;
  }
  const key =
    (kind & 3) |
    ((camInside ? 1 : 0) << 2) |
    ((hasWall ? 1 : 0) << 3) |
    ((hasAtmos ? 1 : 0) << 4) |
    ((effPlates ? 1 : 0) << 5) |
    ((isCapped ? 1 : 0) << 6) |
    (cylMode << 7);
  let pipeline = pipes.specPipes.get(key);
  if (!pipeline) {
    pipeline = device.createRenderPipeline(
      buildSkyPipelineDesc(pipes, kind, camInside, hasWall, hasAtmos, effPlates, isCapped, cylMode),
    );
    pipes.specPipes.set(key, pipeline);
  }
  return pipeline;
}

async function prewarmSecondarySkyPipeline(
  pipes: SkyPipelineState,
  device: GPUDevice,
  kind: SkyLightKindIndex,
  gen: number,
): Promise<void> {
  try {
    const desc = buildSkyPipelineDesc(
      pipes,
      kind,
      true,
      pipes.initHasWall,
      pipes.initHasAtmos,
      kind === 0 ? pipes.initHasPlates : false,
      pipes.initIsCapped,
    );
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(desc)
        : device.createRenderPipeline(desc);
    if (gen === pipes.compileGen && pipes.device === device && pipes.pipelines[kind] === null) {
      pipes.pipelines[kind] = pipeline;
    }
  } catch (err) {
    if (gen === pipes.compileGen && pipes.device === device) {
      obs.error(err, { kind: 'render.pass', phase: 'prewarm', pass: 'sky' });
    }
  }
}

export async function initSkyPipelineResources(
  pipes: SkyPipelineState,
  device: GPUDevice,
  ring: RingSpec,
  uploadStandInOverview: () => void,
  onPipelineReady: () => void,
  onDestroyAll: () => void,
): Promise<void> {
  const gen = ++pipes.compileGen;
  pipes.pipelines = [null, null, null];
  pipes.specPipes.clear();
  pipes.pendingPrewarm.clear();
  pipes.usingF16 = false;
  pipes.initHasWall = true;
  pipes.initHasAtmos = true;
  pipes.initHasPlates = true;
  pipes.initIsCapped = false;
  pipes.device = device;
  try {
    pipes.layout = device.createBindGroupLayout({
      label: 'sky',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    pipes.shaderModule = device.createShaderModule({
      label: useF16 ? 'sky (f16)' : 'sky',
      code: useF16 ? SKY_SHADER_F16_WGSL : SKY_SHADER_WGSL,
    });
    pipes.pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [pipes.layout] });
    pipes.paramsBuffer = device.createBuffer({
      label: 'sky uniforms',
      size: SKY_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    pipes.sampler = device.createSampler({
      label: 'sky overview sampler',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    // Upload the procedural stand-in overview immediately so texture transfer overlaps
    // active-scheme async pipeline compilation (#182).
    uploadStandInOverview();

    // Compile ONLY the active ring's lighting scheme on the boot critical path, then pre-warm
    // the remaining two schemes asynchronously in the background (#182).
    const primaryKind = skyLightKindForRing(ring);
    pipes.initHasWall = finiteNonNeg(ring.rimWallHeightM, 0) > 0 || isCappedCylinder(ring);
    pipes.initHasAtmos = skyVerticalTau(ring) > 0;
    pipes.initHasPlates =
      ring.light.kind !== 'squares' ||
      (finiteNonNeg(ring.light.plates.count, 0) > 0 &&
        finiteNonNeg(ring.light.plates.plateRadiusM, 0) > 0);
    pipes.initIsCapped = isCappedCylinder(ring);
    const compilePrimary = async (): Promise<GPURenderPipeline> => {
      const primaryDesc = buildSkyPipelineDesc(
        pipes,
        primaryKind,
        true,
        pipes.initHasWall,
        pipes.initHasAtmos,
        primaryKind === 0 ? pipes.initHasPlates : false,
        pipes.initIsCapped,
      );
      return typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(primaryDesc)
        : device.createRenderPipeline(primaryDesc);
    };
    let primaryPipeline: GPURenderPipeline;
    try {
      primaryPipeline = await compilePrimary();
    } catch (err) {
      if (!useF16 || gen !== pipes.compileGen || pipes.device !== device) throw err;
      useF16 = false;
      pipes.shaderModule = device.createShaderModule({
        label: 'sky',
        code: SKY_SHADER_WGSL,
      });
      primaryPipeline = await compilePrimary();
    }
    if (gen !== pipes.compileGen || pipes.device !== device) return;
    pipes.pipelines[primaryKind] = primaryPipeline;
    pipes.usingF16 = useF16;
    onPipelineReady();

    for (const kind of ALL_SKY_LIGHT_KINDS) {
      if (kind !== primaryKind) {
        const p = prewarmSecondarySkyPipeline(pipes, device, kind, gen).finally(() => {
          pipes.pendingPrewarm.delete(p);
        });
        pipes.pendingPrewarm.add(p);
      }
    }
  } catch (err) {
    if (gen === pipes.compileGen) onDestroyAll();
    throw err;
  }
}

export function destroySkyPipelineResources(pipes: SkyPipelineState): void {
  pipes.compileGen++;
  const paramsBuffer = pipes.paramsBuffer;
  pipes.paramsBuffer = null;
  pipes.sampler = null;
  pipes.shaderModule = null;
  pipes.pipelineLayout = null;
  pipes.pipelines = [null, null, null];
  pipes.specPipes.clear();
  pipes.pendingPrewarm.clear();
  pipes.usingF16 = false;
  pipes.initHasWall = true;
  pipes.initHasAtmos = true;
  pipes.initHasPlates = true;
  pipes.initIsCapped = false;
  pipes.layout = null;
  pipes.bindGroup = null;
  pipes.boundFrameUniforms = null;
  pipes.device = null;
  safeDestroy(paramsBuffer);
}
