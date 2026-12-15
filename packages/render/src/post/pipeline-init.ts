// Sync and async compute-pipeline builders for PostPass stages (`ExposureStage`, `BloomPyramid`).
// Direct constructors stay synchronous for existing standalone callers and tests, while
// `PostPass.init()` compiles all 7 compute pipelines asynchronously via `Promise.all` (#6555).
import type { HdrRgbStorageFormat } from '../device/capabilities.ts';

const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;

async function compileComputeAsync(
  device: GPUDevice,
  desc: GPUComputePipelineDescriptor,
): Promise<GPUComputePipeline> {
  return typeof device.createComputePipelineAsync === 'function'
    ? await device.createComputePipelineAsync(desc)
    : device.createComputePipeline(desc);
}

export function createExposureLayouts(device: GPUDevice) {
  const histLayout = device.createBindGroupLayout({
    label: 'post.exposure.histogram',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const reduceLayout = device.createBindGroupLayout({
    label: 'post.exposure.reduce',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  return {
    histLayout,
    reduceLayout,
    histPipeLayout: device.createPipelineLayout({ bindGroupLayouts: [histLayout] }),
    reducePipeLayout: device.createPipelineLayout({ bindGroupLayouts: [reduceLayout] }),
  };
}

export interface ExposurePipelines {
  readonly histPipeline: GPUComputePipeline;
  readonly reducePipeline: GPUComputePipeline;
  readonly usingSubgroupReduce: boolean;
}

export function buildExposurePipelinesSync(
  device: GPUDevice,
  histPipeLayout: GPUPipelineLayout,
  reducePipeLayout: GPUPipelineLayout,
  histWgsl: string,
  reduceWgsl: string,
  reduceSubgroupWgsl: string,
  wantsSubgroups: boolean,
): ExposurePipelines {
  const histModule = device.createShaderModule({
    label: 'post.exposure.histogram',
    code: histWgsl,
  });
  const histPipeline = device.createComputePipeline({
    label: 'post.exposure.histogram',
    layout: histPipeLayout,
    compute: { module: histModule, entryPoint: 'csHistogram' },
  });
  const buildReduce = (useSubgroups: boolean): GPUComputePipeline => {
    const label = useSubgroups ? 'post.exposure.reduce.subgroups' : 'post.exposure.reduce';
    const mod = device.createShaderModule({
      label,
      code: useSubgroups ? reduceSubgroupWgsl : reduceWgsl,
    });
    return device.createComputePipeline({
      label,
      layout: reducePipeLayout,
      compute: { module: mod, entryPoint: 'csReduce' },
    });
  };
  let usingSubgroupReduce = false;
  let reducePipeline: GPUComputePipeline;
  if (wantsSubgroups) {
    try {
      reducePipeline = buildReduce(true);
      usingSubgroupReduce = true;
    } catch {
      reducePipeline = buildReduce(false);
    }
  } else {
    reducePipeline = buildReduce(false);
  }
  return { histPipeline, reducePipeline, usingSubgroupReduce };
}

export async function buildExposurePipelinesAsync(
  device: GPUDevice,
  histPipeLayout: GPUPipelineLayout,
  reducePipeLayout: GPUPipelineLayout,
  histWgsl: string,
  reduceWgsl: string,
  reduceSubgroupWgsl: string,
  wantsSubgroups: boolean,
): Promise<ExposurePipelines> {
  const histModule = device.createShaderModule({
    label: 'post.exposure.histogram',
    code: histWgsl,
  });
  const histPromise = compileComputeAsync(device, {
    label: 'post.exposure.histogram',
    layout: histPipeLayout,
    compute: { module: histModule, entryPoint: 'csHistogram' },
  });
  const buildReduce = async (useSubgroups: boolean): Promise<GPUComputePipeline> => {
    const label = useSubgroups ? 'post.exposure.reduce.subgroups' : 'post.exposure.reduce';
    const mod = device.createShaderModule({
      label,
      code: useSubgroups ? reduceSubgroupWgsl : reduceWgsl,
    });
    return await compileComputeAsync(device, {
      label,
      layout: reducePipeLayout,
      compute: { module: mod, entryPoint: 'csReduce' },
    });
  };
  const reducePromise = wantsSubgroups
    ? buildReduce(true)
        .then((pipeline) => ({ pipeline, usingSubgroupReduce: true }))
        .catch(() =>
          buildReduce(false).then((pipeline) => ({ pipeline, usingSubgroupReduce: false })),
        )
    : buildReduce(false).then((pipeline) => ({ pipeline, usingSubgroupReduce: false }));
  const [histPipeline, reduced] = await Promise.all([histPromise, reducePromise]);
  return {
    histPipeline,
    reducePipeline: reduced.pipeline,
    usingSubgroupReduce: reduced.usingSubgroupReduce,
  };
}

export interface BloomPipelines {
  readonly storageFormat: HdrRgbStorageFormat;
  readonly downLayout: GPUBindGroupLayout;
  readonly upLayout: GPUBindGroupLayout;
  readonly downPipeLayout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  readonly downFirst: GPUComputePipeline;
  readonly downFused: GPUComputePipeline;
  readonly down: GPUComputePipeline;
  readonly up: GPUComputePipeline;
  readonly gatePipeline: GPUComputePipeline;
  readonly usingSubgroups: boolean;
}

export interface BloomPipelineInputs {
  readonly device: GPUDevice;
  readonly gateLayout: GPUBindGroupLayout;
  readonly gateWgsl: string;
  readonly preferredFormat: HdrRgbStorageFormat;
  readonly fallbackFormat: HdrRgbStorageFormat;
  readonly wantsSubgroups: boolean;
  readonly selectCode: (storageFormat: HdrRgbStorageFormat, useSubgroups: boolean) => string;
}

function createBloomFormatLayouts(device: GPUDevice, storageFormat: HdrRgbStorageFormat) {
  const sharedEntries: GPUBindGroupLayoutEntry[] = [
    { binding: 0, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
    { binding: 1, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
    {
      binding: 2,
      visibility: GPU_STAGE_COMPUTE,
      storageTexture: { access: 'write-only', format: storageFormat },
    },
    { binding: 3, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
  ];
  const downLayout = device.createBindGroupLayout({
    label: 'post.bloom.down',
    entries: sharedEntries,
  });
  const upLayout = device.createBindGroupLayout({
    label: 'post.bloom.up',
    entries: [
      ...sharedEntries,
      { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
    ],
  });
  const downPipeLayout = device.createPipelineLayout({
    label: 'post.bloom.down',
    bindGroupLayouts: [downLayout],
  });
  const upPipeLayout = device.createPipelineLayout({
    label: 'post.bloom.up',
    bindGroupLayouts: [upLayout],
  });
  return { downLayout, upLayout, downPipeLayout, upPipeLayout };
}

function bloomDescriptors(
  module: GPUShaderModule,
  downPipeLayout: GPUPipelineLayout,
  upPipeLayout: GPUPipelineLayout,
  useSubgroups: boolean,
): readonly [
  GPUComputePipelineDescriptor,
  GPUComputePipelineDescriptor,
  GPUComputePipelineDescriptor,
  GPUComputePipelineDescriptor,
] {
  return [
    {
      label: 'post.bloom.downFirst',
      layout: downPipeLayout,
      compute: { module, entryPoint: 'csDownFirst' },
    },
    {
      label: useSubgroups ? 'post.bloom.downFused.subgroups' : 'post.bloom.downFused',
      layout: downPipeLayout,
      compute: { module, entryPoint: 'csDownFused' },
    },
    { label: 'post.bloom.down', layout: downPipeLayout, compute: { module, entryPoint: 'csDown' } },
    { label: 'post.bloom.up', layout: upPipeLayout, compute: { module, entryPoint: 'csUp' } },
  ];
}

export function buildBloomPipelinesSync(inputs: BloomPipelineInputs): BloomPipelines {
  const { device, gateLayout, gateWgsl, preferredFormat, fallbackFormat, wantsSubgroups } = inputs;
  const buildForFormat = (storageFormat: HdrRgbStorageFormat) => {
    const layouts = createBloomFormatLayouts(device, storageFormat);
    const buildVariant = (useSubgroups: boolean) => {
      const module = device.createShaderModule({
        label: useSubgroups ? 'post.bloom.subgroups' : 'post.bloom',
        code: inputs.selectCode(storageFormat, useSubgroups),
      });
      const [d0, d1, d2, d3] = bloomDescriptors(
        module,
        layouts.downPipeLayout,
        layouts.upPipeLayout,
        useSubgroups,
      );
      return {
        module,
        downFirst: device.createComputePipeline(d0),
        downFused: device.createComputePipeline(d1),
        down: device.createComputePipeline(d2),
        up: device.createComputePipeline(d3),
      };
    };
    let usingSubgroups = false;
    let pipes: ReturnType<typeof buildVariant>;
    if (wantsSubgroups) {
      try {
        pipes = buildVariant(true);
        usingSubgroups = true;
      } catch {
        pipes = buildVariant(false);
      }
    } else {
      pipes = buildVariant(false);
    }
    return { storageFormat, ...layouts, usingSubgroups, ...pipes };
  };
  let built: ReturnType<typeof buildForFormat>;
  if (preferredFormat !== fallbackFormat) {
    try {
      built = buildForFormat(preferredFormat);
    } catch {
      built = buildForFormat(fallbackFormat);
    }
  } else {
    built = buildForFormat(fallbackFormat);
  }
  const gateModule = device.createShaderModule({ label: 'post.bloom.gate', code: gateWgsl });
  const gatePipeline = device.createComputePipeline({
    label: 'post.bloom.gate',
    layout: device.createPipelineLayout({ bindGroupLayouts: [gateLayout] }),
    compute: { module: gateModule, entryPoint: 'csGateBloom' },
  });
  return { ...built, gatePipeline };
}

export async function buildBloomPipelinesAsync(
  inputs: BloomPipelineInputs,
): Promise<BloomPipelines> {
  const { device, gateLayout, gateWgsl, preferredFormat, fallbackFormat, wantsSubgroups } = inputs;
  const buildForFormat = async (storageFormat: HdrRgbStorageFormat) => {
    const layouts = createBloomFormatLayouts(device, storageFormat);
    const buildVariant = async (useSubgroups: boolean) => {
      const module = device.createShaderModule({
        label: useSubgroups ? 'post.bloom.subgroups' : 'post.bloom',
        code: inputs.selectCode(storageFormat, useSubgroups),
      });
      const descs = bloomDescriptors(
        module,
        layouts.downPipeLayout,
        layouts.upPipeLayout,
        useSubgroups,
      );
      const [downFirst, downFused, down, up] = await Promise.all(
        descs.map((d) => compileComputeAsync(device, d)),
      );
      return {
        module,
        downFirst: downFirst as GPUComputePipeline,
        downFused: downFused as GPUComputePipeline,
        down: down as GPUComputePipeline,
        up: up as GPUComputePipeline,
      };
    };
    const resolved = wantsSubgroups
      ? await buildVariant(true)
          .then((pipes) => ({ pipes, usingSubgroups: true }))
          .catch(() => buildVariant(false).then((pipes) => ({ pipes, usingSubgroups: false })))
      : { pipes: await buildVariant(false), usingSubgroups: false };
    return {
      storageFormat,
      ...layouts,
      usingSubgroups: resolved.usingSubgroups,
      ...resolved.pipes,
    };
  };
  const gateModule = device.createShaderModule({ label: 'post.bloom.gate', code: gateWgsl });
  const gatePromise = compileComputeAsync(device, {
    label: 'post.bloom.gate',
    layout: device.createPipelineLayout({ bindGroupLayouts: [gateLayout] }),
    compute: { module: gateModule, entryPoint: 'csGateBloom' },
  });
  const bloomPromise =
    preferredFormat !== fallbackFormat
      ? buildForFormat(preferredFormat).catch(() => buildForFormat(fallbackFormat))
      : buildForFormat(fallbackFormat);
  const [built, gatePipeline] = await Promise.all([bloomPromise, gatePromise]);
  return { ...built, gatePipeline };
}
