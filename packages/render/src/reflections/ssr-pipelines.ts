// Static samplers, shader modules, bind-group layouts, and baseline pipelines for SsrEngine (docs/tasks/render-reflections.md).

import { RENDER_TARGETS } from '@arcward/core';
import { type HdrRgbStorageFormat, selectHdrRgbStorageFormat } from '../device/capabilities.ts';
import { featureLevelOf } from '../device/device.ts';
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { adaptSceneDepthWgsl, sceneDepthLayoutEntry } from '../frame/scene-depth.ts';
import {
  INDIRECT_BYTES,
  REFLECTION_FORMAT,
  RESOLVE_PARAMS_BYTES,
  SSR_PARAMS_BYTES,
} from './ssr-math.ts';
import {
  buildSsrResolveWgsl,
  buildSsrWgsl,
  HIZ_WGSL,
  OPAQUE_COMPOSITE_WGSL,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
} from './ssr-wgsl.ts';

/** Immutable GPU samplers, layouts, baseline compute pipelines, and static scratch buffers for SSR. */
export interface SsrEnginePipelines {
  readonly linSampler: GPUSampler;
  readonly nearestSampler: GPUSampler;
  readonly dummyWaterDepth: GPUTexture;
  readonly dummyWaterDepthView: GPUTextureView;
  readonly dummyRgba: GPUTexture;
  readonly dummyRgbaView: GPUTextureView;
  readonly dummyMotion: GPUTexture;
  readonly dummyMotionView: GPUTextureView;
  readonly hizInitLayout: GPUBindGroupLayout;
  readonly hizInitPipe: GPUComputePipeline;
  readonly classifyLayout: GPUBindGroupLayout;
  readonly classifyPipe: GPUComputePipeline;
  readonly ssrLayout: GPUBindGroupLayout;
  readonly wetFormat: HdrRgbStorageFormat;
  readonly wetLayout: GPUBindGroupLayout;
  readonly tileReadLayout: GPUBindGroupLayout;
  readonly ssrMod: GPUShaderModule;
  readonly ssrPipeLayout: GPUPipelineLayout;
  readonly wetMod: GPUShaderModule;
  readonly wetPipeLayout: GPUPipelineLayout;
  readonly ssrSpecPipes: Map<number, GPUComputePipeline>;
  readonly clearWaterPipe: GPUComputePipeline;
  readonly opaquePipe: GPUComputePipeline;
  readonly clearWetPipe: GPUComputePipeline;
  readonly resolveLayout: GPUBindGroupLayout;
  readonly resolvePipe: GPUComputePipeline;
  readonly resolveQuarterPipe: GPUComputePipeline;
  readonly resolveCheckerPipe: GPUComputePipeline;
  readonly clearResolvePipe: GPUComputePipeline;
  readonly compositeLayout: GPUBindGroupLayout;
  readonly compositeMod: GPUShaderModule;
  readonly compositePipeLayout: GPUPipelineLayout;
  readonly ssrParamsBuf: GPUBuffer;
  readonly resolveParamsBuf: GPUBuffer;
  readonly wetFlagBuf: GPUBuffer;
  readonly wetFlagStaging: GPUBuffer;
  readonly indirectBuf: GPUBuffer;
  readonly indirectInitBuf: GPUBuffer;
  readonly compAttachment: GPURenderPassColorAttachment;
  readonly compPassDesc: GPURenderPassDescriptor;
  readonly usingF16: boolean;
  readonly usingSubgroupClassify: boolean;
  readonly usingSubgroupSsr: boolean;
}

/** Allocates static samplers, dummy 1x1 views, layouts, shader modules, and baseline SSR pipelines. */
export function createSsrPipelines(device: GPUDevice): SsrEnginePipelines {
  const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
  const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
  const stageCompute = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
  const bufMapRead =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.MAP_READ ?? 0x01) : 0x01;
  const bufCopySrc =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_SRC ?? 0x04) : 0x04;
  const bufCopyDst =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_DST ?? 0x08) : 0x08;
  const bufUniform =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.UNIFORM ?? 0x40) : 0x40;
  const bufStorage =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.STORAGE ?? 0x80) : 0x80;
  const bufIndirect =
    typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.INDIRECT ?? 0x100) : 0x100;
  const texCopyDst = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
  const texBinding =
    typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
  const ssrSpecPipes = new Map<number, GPUComputePipeline>();
  let dummyWaterDepth: GPUTexture | null = null;
  let dummyRgba: GPUTexture | null = null;
  let dummyMotion: GPUTexture | null = null;
  let ssrParamsBuf: GPUBuffer | null = null;
  let resolveParamsBuf: GPUBuffer | null = null;
  let wetFlagBuf: GPUBuffer | null = null;
  let wetFlagStaging: GPUBuffer | null = null;
  let indirectBuf: GPUBuffer | null = null;
  let indirectInitBuf: GPUBuffer | null = null;
  try {
    const linSampler = device.createSampler({
      label: 'reflections.linear',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    const nearestSampler = device.createSampler({
      label: 'reflections.nearest',
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    dummyWaterDepth = device.createTexture({
      label: 'reflections.dummyWaterDepth',
      size: { width: 1, height: 1 },
      format: RENDER_TARGETS.waterDepth.format,
      usage: texBinding | texCopyDst,
    });
    device.queue.writeTexture(
      { texture: dummyWaterDepth },
      new Float32Array([0]),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );
    const dummyWaterDepthView = dummyWaterDepth.createView();
    dummyRgba = device.createTexture({
      label: 'reflections.dummyRgba',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: texBinding,
    });
    const dummyRgbaView = dummyRgba.createView();
    dummyMotion = device.createTexture({
      label: 'reflections.dummyMotion',
      size: { width: 1, height: 1 },
      format: 'rgba16float',
      usage: texBinding,
    });
    const dummyMotionView = dummyMotion.createView();

    ssrParamsBuf = device.createBuffer({
      label: 'reflections.ssr.params',
      size: SSR_PARAMS_BYTES,
      usage: bufUniform | bufCopyDst,
    });
    resolveParamsBuf = device.createBuffer({
      label: 'reflections.resolve.params',
      size: RESOLVE_PARAMS_BYTES,
      usage: bufUniform | bufCopyDst,
    });
    wetFlagBuf = device.createBuffer({
      label: 'reflections.wetFlag',
      size: 4,
      usage: bufStorage | bufCopySrc | bufCopyDst,
    });
    wetFlagStaging = device.createBuffer({
      label: 'reflections.wetFlag.staging',
      size: 4,
      usage: bufMapRead | bufCopyDst,
    });
    indirectBuf = device.createBuffer({
      label: 'reflections.indirect',
      size: INDIRECT_BYTES,
      usage: bufStorage | bufIndirect | bufCopyDst,
    });
    indirectInitBuf = device.createBuffer({
      label: 'reflections.indirect.init',
      size: INDIRECT_BYTES,
      usage: bufCopySrc | bufCopyDst,
    });

    const hizMod = device.createShaderModule({
      label: 'reflections.hiz',
      code: adaptSceneDepthWgsl(HIZ_WGSL, featureLevelOf(device), ['depthSrc']),
    });
    const hizInitLayout = device.createBindGroupLayout({
      label: 'reflections.hiz.init',
      entries: [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        sceneDepthLayoutEntry(device, 1, stageCompute),
        {
          binding: 2,
          visibility: stageCompute,
          storageTexture: { access: 'write-only', format: 'r32float' },
        },
        {
          binding: 3,
          visibility: stageCompute,
          sampler: { type: 'non-filtering' },
        },
      ],
    });
    const hizInitPipe = device.createComputePipeline({
      label: 'reflections.hiz.init',
      layout: device.createPipelineLayout({ bindGroupLayouts: [hizInitLayout] }),
      compute: { module: hizMod, entryPoint: 'csHiZQuarter' },
    });

    const classifyLayout = device.createBindGroupLayout({
      label: 'reflections.classify',
      entries: [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 3, visibility: stageCompute, buffer: { type: 'storage' } },
        { binding: 4, visibility: stageCompute, buffer: { type: 'storage' } },
        { binding: 5, visibility: stageCompute, buffer: { type: 'storage' } },
        { binding: 6, visibility: stageCompute, buffer: { type: 'storage' } },
        { binding: 7, visibility: stageCompute, buffer: { type: 'storage' } },
        { binding: 8, visibility: stageCompute, buffer: { type: 'storage' } },
        {
          binding: 9,
          visibility: stageCompute,
          sampler: { type: 'non-filtering' },
        },
      ],
    });
    const classifyPipeLayout = device.createPipelineLayout({
      bindGroupLayouts: [classifyLayout],
    });
    const buildClassifyPipe = (useSubgroups: boolean): GPUComputePipeline => {
      const mod = device.createShaderModule({
        label: useSubgroups ? 'reflections.classify.subgroups' : 'reflections.classify',
        code: useSubgroups ? SSR_CLASSIFY_SUBGROUP_WGSL : SSR_CLASSIFY_WGSL,
      });
      return device.createComputePipeline({
        label: useSubgroups ? 'reflections.classify.subgroups' : 'reflections.classify',
        layout: classifyPipeLayout,
        compute: { module: mod, entryPoint: 'csClassifyTiles' },
      });
    };
    let classifyPipe: GPUComputePipeline;
    let usingSubgroupClassify = false;
    const wantsSubgroupClassify = deviceSupportsSubgroup32(device);
    if (wantsSubgroupClassify) {
      try {
        classifyPipe = buildClassifyPipe(true);
        usingSubgroupClassify = true;
      } catch {
        classifyPipe = buildClassifyPipe(false);
        usingSubgroupClassify = false;
      }
    } else {
      classifyPipe = buildClassifyPipe(false);
      usingSubgroupClassify = false;
    }

    const ssrLayoutEntries = (format: GPUTextureFormat): GPUBindGroupLayoutEntry[] => [
      { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
      { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
      sceneDepthLayoutEntry(device, 3, stageCompute),
      {
        binding: 4,
        visibility: stageCompute,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: 5, visibility: stageCompute, texture: { sampleType: 'float' } },
      {
        binding: 6,
        visibility: stageCompute,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: 7, visibility: stageCompute, texture: { sampleType: 'float' } },
      { binding: 8, visibility: stageCompute, texture: { sampleType: 'float' } },
      { binding: 9, visibility: stageCompute, sampler: { type: 'filtering' } },
      { binding: 10, visibility: stageCompute, sampler: { type: 'filtering' } },
      {
        binding: 11,
        visibility: stageCompute,
        storageTexture: { access: 'write-only', format },
      },
      { binding: 12, visibility: stageCompute, buffer: { type: 'storage' } },
    ];
    const ssrLayout = device.createBindGroupLayout({
      label: 'reflections.ssr',
      entries: ssrLayoutEntries(REFLECTION_FORMAT),
    });
    const tileReadLayout = device.createBindGroupLayout({
      label: 'reflections.tileRead',
      entries: [
        { binding: 0, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
      ],
    });
    const ssrPipeLayout = device.createPipelineLayout({
      label: 'reflections.ssr',
      bindGroupLayouts: [ssrLayout, tileReadLayout],
    });

    const buildSsrPipelines = (useF16: boolean, useSubgroups: boolean) => {
      const mod = device.createShaderModule({
        label: 'reflections.ssr',
        code: adaptSceneDepthWgsl(
          buildSsrWgsl(useF16, 'rgba16float', useSubgroups),
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const waterPipe = device.createComputePipeline({
        label: 'reflections.water',
        layout: ssrPipeLayout,
        compute: {
          module: mod,
          entryPoint: 'csWaterSsr',
          constants: { SSR_SAME_RES: 1 },
        },
      });
      const waterQuarterPipe = device.createComputePipeline({
        label: 'reflections.waterQuarter',
        layout: ssrPipeLayout,
        compute: {
          module: mod,
          entryPoint: 'csWaterSsrQuarter',
          constants: { SSR_SAME_RES: 0 },
        },
      });
      const waterCheckerPipe = device.createComputePipeline({
        label: 'reflections.waterChecker',
        layout: ssrPipeLayout,
        compute: {
          module: mod,
          entryPoint: 'csWaterSsrChecker',
          constants: { SSR_SAME_RES: 1 },
        },
      });
      const clearWaterPipe = device.createComputePipeline({
        label: 'reflections.clearWater',
        layout: ssrPipeLayout,
        compute: { module: mod, entryPoint: 'csClearWaterTiles' },
      });
      return {
        mod,
        waterPipe,
        waterQuarterPipe,
        waterCheckerPipe,
        clearWaterPipe,
      };
    };

    const hasShaderF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const wantsSubgroupSsr = wantsSubgroupClassify;
    let usingF16 = hasShaderF16;
    let usingSubgroupSsr = wantsSubgroupSsr;
    let built: ReturnType<typeof buildSsrPipelines>;
    if (hasShaderF16 && wantsSubgroupSsr) {
      try {
        built = buildSsrPipelines(true, true);
      } catch {
        try {
          usingSubgroupSsr = false;
          built = buildSsrPipelines(true, false);
        } catch {
          usingF16 = false;
          usingSubgroupSsr = false;
          built = buildSsrPipelines(false, false);
        }
      }
    } else if (hasShaderF16) {
      try {
        built = buildSsrPipelines(true, false);
      } catch {
        usingF16 = false;
        built = buildSsrPipelines(false, false);
      }
    } else if (wantsSubgroupSsr) {
      try {
        built = buildSsrPipelines(false, true);
      } catch {
        usingSubgroupSsr = false;
        built = buildSsrPipelines(false, false);
      }
    } else {
      built = buildSsrPipelines(false, false);
    }
    const ssrMod = built.mod;
    const waterPipe = built.waterPipe;
    const waterQuarterPipe = built.waterQuarterPipe;
    const waterCheckerPipe = built.waterCheckerPipe;
    ssrSpecPipes.set((0 << 6) | 1, waterPipe);
    ssrSpecPipes.set((1 << 6) | 0, waterQuarterPipe);
    ssrSpecPipes.set((2 << 6) | 1, waterCheckerPipe);
    const clearWaterPipe = built.clearWaterPipe;

    const buildWetPipelines = (
      fmt: HdrRgbStorageFormat,
      wetLayout: GPUBindGroupLayout,
      wetPipeLayout: GPUPipelineLayout,
      wetMod: GPUShaderModule,
    ) => ({
      wetFormat: fmt,
      wetLayout,
      wetPipeLayout,
      wetMod,
      opaquePipe: device.createComputePipeline({
        label: 'reflections.wetOpaque',
        layout: wetPipeLayout,
        compute: { module: wetMod, entryPoint: 'csWetOpaqueSsr' },
      }),
      clearWetPipe: device.createComputePipeline({
        label: 'reflections.clearWet',
        layout: wetPipeLayout,
        compute: { module: wetMod, entryPoint: 'csClearWetTiles' },
      }),
    });

    const preferredWetFormat = selectHdrRgbStorageFormat(device);
    let builtWet: ReturnType<typeof buildWetPipelines>;
    if (preferredWetFormat === 'rg11b10ufloat') {
      try {
        const wetLayout = device.createBindGroupLayout({
          label: 'reflections.wetOpaque',
          entries: ssrLayoutEntries('rg11b10ufloat'),
        });
        const wetPipeLayout = device.createPipelineLayout({
          label: 'reflections.wetOpaque',
          bindGroupLayouts: [wetLayout, tileReadLayout],
        });
        const wetMod = device.createShaderModule({
          label: 'reflections.wetOpaque',
          code: adaptSceneDepthWgsl(
            buildSsrWgsl(usingF16, 'rg11b10ufloat', usingSubgroupSsr),
            featureLevelOf(device),
            ['depthTex'],
          ),
        });
        builtWet = buildWetPipelines('rg11b10ufloat', wetLayout, wetPipeLayout, wetMod);
      } catch {
        builtWet = buildWetPipelines('rgba16float', ssrLayout, ssrPipeLayout, ssrMod);
      }
    } else {
      builtWet = buildWetPipelines('rgba16float', ssrLayout, ssrPipeLayout, ssrMod);
    }
    const wetFormat = builtWet.wetFormat;
    const wetLayout = builtWet.wetLayout;
    const wetPipeLayout = builtWet.wetPipeLayout;
    const wetMod = builtWet.wetMod;
    const opaquePipe = builtWet.opaquePipe;
    ssrSpecPipes.set(3 << 6, opaquePipe);
    const clearWetPipe = builtWet.clearWetPipe;

    const resolveLayout = device.createBindGroupLayout({
      label: 'reflections.resolve',
      entries: [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 3, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 4, visibility: stageCompute, sampler: { type: 'filtering' } },
        {
          binding: 5,
          visibility: stageCompute,
          storageTexture: { access: 'write-only', format: REFLECTION_FORMAT },
        },
        { binding: 6, visibility: stageCompute, texture: { sampleType: 'float' } },
        {
          binding: 7,
          visibility: stageCompute,
          sampler: { type: 'non-filtering' },
        },
      ],
    });
    const resolvePipeLayout = device.createPipelineLayout({
      label: 'reflections.resolve',
      bindGroupLayouts: [resolveLayout, tileReadLayout],
    });
    const buildResolvePipelines = (useF16: boolean) => {
      const resolveMod = device.createShaderModule({
        label: 'reflections.resolve',
        code: buildSsrResolveWgsl(useF16),
      });
      const resolvePipe = device.createComputePipeline({
        label: 'reflections.resolve',
        layout: resolvePipeLayout,
        compute: { module: resolveMod, entryPoint: 'csResolve' },
      });
      const resolveQuarterPipe = device.createComputePipeline({
        label: 'reflections.resolveQuarter',
        layout: resolvePipeLayout,
        compute: { module: resolveMod, entryPoint: 'csResolveQuarter' },
      });
      const resolveCheckerPipe = device.createComputePipeline({
        label: 'reflections.resolveChecker',
        layout: resolvePipeLayout,
        compute: { module: resolveMod, entryPoint: 'csResolveChecker' },
      });
      const clearResolvePipe = device.createComputePipeline({
        label: 'reflections.clearResolve',
        layout: resolvePipeLayout,
        compute: { module: resolveMod, entryPoint: 'csClearResolveTiles' },
      });
      return { resolvePipe, resolveQuarterPipe, resolveCheckerPipe, clearResolvePipe };
    };
    let builtResolve: ReturnType<typeof buildResolvePipelines>;
    if (usingF16) {
      try {
        builtResolve = buildResolvePipelines(true);
      } catch {
        builtResolve = buildResolvePipelines(false);
      }
    } else {
      builtResolve = buildResolvePipelines(false);
    }
    const resolvePipe = builtResolve.resolvePipe;
    const resolveQuarterPipe = builtResolve.resolveQuarterPipe;
    const resolveCheckerPipe = builtResolve.resolveCheckerPipe;
    const clearResolvePipe = builtResolve.clearResolvePipe;

    const compositeMod = device.createShaderModule({
      label: 'reflections.composite',
      code: OPAQUE_COMPOSITE_WGSL,
    });
    const compositeLayout = device.createBindGroupLayout({
      label: 'reflections.composite',
      entries: [
        { binding: 0, visibility: stageFragment, texture: { sampleType: 'float' } },
        { binding: 1, visibility: stageFragment, sampler: { type: 'filtering' } },
        { binding: 2, visibility: stageVertex, buffer: { type: 'uniform' } },
      ],
    });
    const compositePipeLayout = device.createPipelineLayout({
      label: 'reflections.composite',
      bindGroupLayouts: [compositeLayout],
    });
    const compAttachment: GPURenderPassColorAttachment = {
      view: undefined as unknown as GPUTextureView,
      loadOp: 'load',
      storeOp: 'store',
    };
    const compPassDesc: GPURenderPassDescriptor = {
      label: 'reflections.wetComposite',
      colorAttachments: [compAttachment],
    };
    return {
      linSampler,
      nearestSampler,
      dummyWaterDepth,
      dummyWaterDepthView,
      dummyRgba,
      dummyRgbaView,
      dummyMotion,
      dummyMotionView,
      hizInitLayout,
      hizInitPipe,
      classifyLayout,
      classifyPipe,
      ssrLayout,
      wetFormat,
      wetLayout,
      tileReadLayout,
      ssrMod,
      ssrPipeLayout,
      wetMod,
      wetPipeLayout,
      ssrSpecPipes,
      clearWaterPipe,
      opaquePipe,
      clearWetPipe,
      resolveLayout,
      resolvePipe,
      resolveQuarterPipe,
      resolveCheckerPipe,
      clearResolvePipe,
      compositeLayout,
      compositeMod,
      compositePipeLayout,
      ssrParamsBuf,
      resolveParamsBuf,
      wetFlagBuf,
      wetFlagStaging,
      indirectBuf,
      indirectInitBuf,
      compAttachment,
      compPassDesc,
      usingF16,
      usingSubgroupClassify,
      usingSubgroupSsr,
    };
  } catch (err) {
    indirectInitBuf?.destroy();
    indirectBuf?.destroy();
    wetFlagStaging?.destroy();
    wetFlagBuf?.destroy();
    resolveParamsBuf?.destroy();
    ssrParamsBuf?.destroy();
    dummyMotion?.destroy();
    dummyRgba?.destroy();
    dummyWaterDepth?.destroy();
    throw err;
  }
}
