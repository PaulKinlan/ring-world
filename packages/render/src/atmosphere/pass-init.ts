// Async pipeline compilation and atomic GPU LUT/buffer initialization for AtmospherePass.
import { ATMOS_LUT_HEIGHT, ATMOS_LUT_WIDTH } from './lut.ts';
import {
  ATMOS_COLOR_TARGETS,
  ATMOS_DEPTH_STENCIL,
  ATMOS_LUT_SHADER_WGSL,
  ATMOS_SHADER_F16_WGSL,
  ATMOS_SHADER_WGSL,
  ATMOS_UNIFORM_BYTES,
  BLEND_UNIFORM_BYTES,
  GPU_BUF_COPY_DST,
  GPU_BUF_UNIFORM,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  GPU_TEX_BINDING,
  GPU_TEX_RENDER_ATTACHMENT,
  LUT_FORMAT,
  LUT_UNIFORM_BYTES,
  PRECOMPILED_ATMOS_KEYS,
  SCATTER_BLEND_WGSL,
  safeDestroy,
} from './pass-shared.ts';

interface AtmosphereGpuInitResult {
  readonly useShaderF16: boolean;
  readonly transmittanceTex: GPUTexture;
  readonly dayScatterTex: GPUTexture;
  readonly warmDeltaTex: GPUTexture;
  readonly blendedScatterTex: GPUTexture;
  readonly transmittanceView: GPUTextureView;
  readonly dayScatterView: GPUTextureView;
  readonly warmDeltaView: GPUTextureView;
  readonly blendedScatterView: GPUTextureView;
  readonly lutParamsBuffer: GPUBuffer;
  readonly lutBindGroup: GPUBindGroup;
  readonly lutPipeline: GPURenderPipeline;
  readonly blendParamsBuffer: GPUBuffer;
  readonly blendBindGroup: GPUBindGroup;
  readonly blendPipeline: GPURenderPipeline;
  readonly layout: GPUBindGroupLayout;
  readonly paramsBuffer: GPUBuffer;
  readonly sampler: GPUSampler;
  readonly compiled: readonly GPURenderPipeline[];
}

function buildAtmosPipelineDescriptor(
  module: GPUShaderModule,
  layout: GPUPipelineLayout,
  key: number,
): GPURenderPipelineDescriptor {
  const lightKind = (key >> 5) & 3;
  const slabMode = (key >> 3) & 3;
  const skyMode = (key >> 1) & 3;
  const clampLut = (key & 1) !== 0 ? 1 : 0;
  return {
    label: `atmosphere s${slabMode} k${skyMode} c${clampLut} l${lightKind}`,
    layout,
    vertex: { module, entryPoint: 'vs' },
    fragment: {
      module,
      entryPoint: 'fs',
      constants: {
        ATMOS_SLAB_MODE: slabMode,
        ATMOS_SKY_MODE: skyMode,
        ATMOS_CLAMP_LUT: clampLut,
        ATMOS_LIGHT_KIND: lightKind,
      },
      targets: ATMOS_COLOR_TARGETS,
    },
    depthStencil: ATMOS_DEPTH_STENCIL,
    primitive: { topology: 'triangle-list' },
  };
}

export async function initAtmosphereGpuResources(
  device: GPUDevice,
  token: number,
  getToken: () => number,
): Promise<AtmosphereGpuInitResult | null> {
  let transmittanceTex: GPUTexture | null = null;
  let dayScatterTex: GPUTexture | null = null;
  let warmDeltaTex: GPUTexture | null = null;
  let blendedScatterTex: GPUTexture | null = null;
  let lutParamsBuffer: GPUBuffer | null = null;
  let blendParamsBuffer: GPUBuffer | null = null;
  let paramsBuffer: GPUBuffer | null = null;

  try {
    const stageVertex =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : GPU_STAGE_VERTEX;
    const stageFragment =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : GPU_STAGE_FRAGMENT;
    const bufUniformDst =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        : GPU_BUF_UNIFORM | GPU_BUF_COPY_DST;
    const texLutUsage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        : GPU_TEX_RENDER_ATTACHMENT | GPU_TEX_BINDING;

    // 1. Create bind-group layouts & shader modules and compile ALL 8 render pipelines
    //    concurrently BEFORE allocating any GPU textures/buffers so stale or cancelled
    //    initializations never leak VRAM or pay 3 serial pipeline-compile stalls.
    const lutLayout = device.createBindGroupLayout({
      label: 'atmosphere lut',
      entries: [{ binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } }],
    });
    const blendLayout = device.createBindGroupLayout({
      label: 'atmosphere scatter blend',
      entries: [
        { binding: 0, visibility: stageFragment, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageFragment, texture: { sampleType: 'float' } },
        { binding: 2, visibility: stageFragment, texture: { sampleType: 'float' } },
      ],
    });
    const layout = device.createBindGroupLayout({
      label: 'atmosphere',
      entries: [
        {
          binding: 0,
          visibility: stageVertex | stageFragment,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: stageVertex | stageFragment,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: stageFragment,
          texture: { sampleType: 'depth' },
        },
        { binding: 3, visibility: stageFragment, texture: { sampleType: 'float' } },
        { binding: 4, visibility: stageFragment, sampler: { type: 'filtering' } },
      ],
    });

    const lutModule = device.createShaderModule({
      label: 'atmosphere lut',
      code: ATMOS_LUT_SHADER_WGSL,
    });
    const blendModule = device.createShaderModule({
      label: 'atmosphere scatter blend',
      code: SCATTER_BLEND_WGSL,
    });
    const wantsF16 = Boolean(device.features?.has('shader-f16'));

    const lutPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [lutLayout] });
    const blendPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [blendLayout] });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const compilePipeline = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));

    const compileAll = async (f16: boolean) => {
      const screenModule = device.createShaderModule({
        label: f16 ? 'atmosphere.f16' : 'atmosphere',
        code: f16 ? ATMOS_SHADER_F16_WGSL : ATMOS_SHADER_WGSL,
      });
      return Promise.all([
        compilePipeline({
          label: 'atmosphere lut',
          layout: lutPipelineLayout,
          vertex: { module: lutModule, entryPoint: 'vs' },
          fragment: {
            module: lutModule,
            entryPoint: 'fs',
            targets: [{ format: LUT_FORMAT }, { format: LUT_FORMAT }, { format: LUT_FORMAT }],
          },
          primitive: { topology: 'triangle-list' },
        }),
        compilePipeline({
          label: 'atmosphere scatter blend',
          layout: blendPipelineLayout,
          vertex: { module: blendModule, entryPoint: 'vs' },
          fragment: {
            module: blendModule,
            entryPoint: 'fs',
            targets: [{ format: LUT_FORMAT }],
          },
          primitive: { topology: 'triangle-list' },
        }),
        ...PRECOMPILED_ATMOS_KEYS.map((key) =>
          compilePipeline(buildAtmosPipelineDescriptor(screenModule, pipelineLayout, key)),
        ),
      ]);
    };

    let useShaderF16 = wantsF16;
    let allPipelines: GPURenderPipeline[];
    try {
      allPipelines = await compileAll(wantsF16);
    } catch (err) {
      if (!wantsF16 || getToken() !== token) {
        throw err;
      }
      useShaderF16 = false;
      allPipelines = await compileAll(false);
    }
    const [lutPipeline, blendPipeline, ...compiled] = allPipelines;
    if (getToken() !== token || !lutPipeline || !blendPipeline) return null;

    // 2. Allocate LUT textures (256x64 rgba16float x 4 = 512 KB VRAM), uniform buffers,
    //    sampler, and static bind groups only after #initToken is confirmed live.
    const lutSize = { width: ATMOS_LUT_WIDTH, height: ATMOS_LUT_HEIGHT };
    transmittanceTex = device.createTexture({
      label: 'atmosphere transmittance lut',
      size: lutSize,
      format: LUT_FORMAT,
      usage: texLutUsage,
    });
    dayScatterTex = device.createTexture({
      label: 'atmosphere day-scatter lut',
      size: lutSize,
      format: LUT_FORMAT,
      usage: texLutUsage,
    });
    warmDeltaTex = device.createTexture({
      label: 'atmosphere warm-delta lut',
      size: lutSize,
      format: LUT_FORMAT,
      usage: texLutUsage,
    });
    blendedScatterTex = device.createTexture({
      label: 'atmosphere blended-scatter lut',
      size: lutSize,
      format: LUT_FORMAT,
      usage: texLutUsage,
    });
    const transmittanceView = transmittanceTex.createView();
    const dayScatterView = dayScatterTex.createView();
    const warmDeltaView = warmDeltaTex.createView();
    const blendedScatterView = blendedScatterTex.createView();

    lutParamsBuffer = device.createBuffer({
      label: 'atmosphere lut uniforms',
      size: LUT_UNIFORM_BYTES,
      usage: bufUniformDst,
    });
    const lutBindGroup = device.createBindGroup({
      label: 'atmosphere lut',
      layout: lutLayout,
      entries: [{ binding: 0, resource: { buffer: lutParamsBuffer } }],
    });

    blendParamsBuffer = device.createBuffer({
      label: 'atmosphere scatter blend uniforms',
      size: BLEND_UNIFORM_BYTES,
      usage: bufUniformDst,
    });
    const blendBindGroup = device.createBindGroup({
      label: 'atmosphere scatter blend',
      layout: blendLayout,
      entries: [
        { binding: 0, resource: { buffer: blendParamsBuffer } },
        { binding: 1, resource: dayScatterView },
        { binding: 2, resource: warmDeltaView },
      ],
    });

    paramsBuffer = device.createBuffer({
      label: 'atmosphere uniforms',
      size: ATMOS_UNIFORM_BYTES,
      usage: bufUniformDst,
    });
    const sampler = device.createSampler({
      label: 'atmosphere lut sampler',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    return {
      useShaderF16,
      transmittanceTex,
      dayScatterTex,
      warmDeltaTex,
      blendedScatterTex,
      transmittanceView,
      dayScatterView,
      warmDeltaView,
      blendedScatterView,
      lutParamsBuffer,
      lutBindGroup,
      lutPipeline,
      blendParamsBuffer,
      blendBindGroup,
      blendPipeline,
      layout,
      paramsBuffer,
      sampler,
      compiled,
    };
  } catch (err) {
    safeDestroy(lutParamsBuffer);
    safeDestroy(blendParamsBuffer);
    safeDestroy(paramsBuffer);
    safeDestroy(transmittanceTex);
    safeDestroy(dayScatterTex);
    safeDestroy(warmDeltaTex);
    safeDestroy(blendedScatterTex);
    throw err;
  }
}
