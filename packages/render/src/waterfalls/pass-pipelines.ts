// WebGPU resource allocation, async pipeline triplet specialization, bind group caching, and draw submission.
import { featureLevelOf } from '../device/device.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { MAX_HERO_MIST_VOLUMES } from './cull.ts';
import {
  buildUnitBoxMesh,
  MAX_MIST_BILLBOARDS,
  MIST_BILLBOARD_INSTANCE_BYTES,
  MIST_VOLUME_INSTANCE_BYTES,
} from './mist.ts';
import {
  buildBillboardOctagonMesh,
  GPU_BUF_COPY_DST,
  GPU_BUF_INDEX,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_BUF_VERTEX,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  MAX_RIBBON_INSTANCES,
  RIBBON_INSTANCE_BYTES,
  WATERFALL_PARAMS_BYTES,
  WATERFALLS_SHADER_F16_WGSL,
  WATERFALLS_SHADER_WGSL,
  type WaterfallsPipelineTriplet,
} from './pass-shared.ts';
import { buildRibbonMesh, RIBBON_VERTEX_STRIDE_BYTES } from './ribbon.ts';

const PREMULTIPLIED_HDR_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const WATERFALL_VERTEX_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: RIBBON_VERTEX_STRIDE_BYTES,
  attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
};

const WATERFALL_TARGET_STATE: GPUColorTargetState = {
  format: SCENE_COLOR_FORMAT,
  blend: PREMULTIPLIED_HDR_BLEND,
};

const WATERFALL_RO_DEPTH_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'greater',
};

interface WaterfallsGpuState {
  device: GPUDevice | null;
  initToken: number;
  useShaderF16: boolean;
  lastHasAtmos: boolean;
  layout: GPUBindGroupLayout | null;
  pipeLayout: GPUPipelineLayout | null;
  shaderModule: GPUShaderModule | null;
  ribbonPipeline: GPURenderPipeline | null;
  volumePipeline: GPURenderPipeline | null;
  billboardPipeline: GPURenderPipeline | null;
  baseTriplet: WaterfallsPipelineTriplet | null;
  readonly specPipes: (WaterfallsPipelineTriplet | null)[];
  readonly specPending: boolean[];
  readonly specPromises: (Promise<void> | null)[];
  readonly roDepthPipes: (WaterfallsPipelineTriplet | null)[];
  readonly roDepthPending: boolean[];
  readonly roDepthPromises: (Promise<void> | null)[];
  ribbonVbo: GPUBuffer | null;
  ribbonIbo: GPUBuffer | null;
  ribbonIndexCount: number;
  quadVbo: GPUBuffer | null;
  quadIbo: GPUBuffer | null;
  quadIndexCount: number;
  boxVbo: GPUBuffer | null;
  boxIbo: GPUBuffer | null;
  boxIndexCount: number;
  paramsBuffer: GPUBuffer | null;
  ribbonInstBuffer: GPUBuffer | null;
  billboardInstBuffer: GPUBuffer | null;
  volumeInstBuffer: GPUBuffer | null;
  bindGroup: GPUBindGroup | null;
  boundUniforms: GPUBuffer | null;
  boundDepthView: GPUTextureView | null;
}

export function createWaterfallsGpuState(): WaterfallsGpuState {
  return {
    device: null,
    initToken: 0,
    useShaderF16: false,
    lastHasAtmos: true,
    layout: null,
    pipeLayout: null,
    shaderModule: null,
    ribbonPipeline: null,
    volumePipeline: null,
    billboardPipeline: null,
    baseTriplet: null,
    specPipes: [null, null, null, null],
    specPending: [false, false, false, false],
    specPromises: [null, null, null, null],
    roDepthPipes: [null, null, null, null],
    roDepthPending: [false, false, false, false],
    roDepthPromises: [null, null, null, null],
    ribbonVbo: null,
    ribbonIbo: null,
    ribbonIndexCount: 0,
    quadVbo: null,
    quadIbo: null,
    quadIndexCount: 0,
    boxVbo: null,
    boxIbo: null,
    boxIndexCount: 0,
    paramsBuffer: null,
    ribbonInstBuffer: null,
    billboardInstBuffer: null,
    volumeInstBuffer: null,
    bindGroup: null,
    boundUniforms: null,
    boundDepthView: null,
  };
}

function uploadMeshPair(
  device: GPUDevice,
  labelPrefix: string,
  mesh: {
    readonly vertices: Float32Array;
    readonly indices: Uint16Array;
    readonly indexCount: number;
  },
  bufVertex: number,
  bufIndex: number,
): { vbo: GPUBuffer; ibo: GPUBuffer; indexCount: number } {
  const vbo = device.createBuffer({
    label: `${labelPrefix}Vbo`,
    size: mesh.vertices.byteLength,
    usage: bufVertex,
  });
  device.queue.writeBuffer(vbo, 0, mesh.vertices);
  const ibo = device.createBuffer({
    label: `${labelPrefix}Ibo`,
    size: Math.ceil(mesh.indices.byteLength / 4) * 4,
    usage: bufIndex,
  });
  device.queue.writeBuffer(ibo, 0, mesh.indices);
  return { vbo, ibo, indexCount: mesh.indexCount };
}

export async function initWaterfallsGpuResources(
  gpu: WaterfallsGpuState,
  device: GPUDevice,
  onDestroyAll: () => void,
): Promise<void> {
  const token = ++gpu.initToken;
  gpu.device = device;

  try {
    const stageVertex =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : GPU_STAGE_VERTEX;
    const stageFragment =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : GPU_STAGE_FRAGMENT;
    const bufCopyDst =
      typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : GPU_BUF_COPY_DST;
    const bufVertex =
      (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : GPU_BUF_VERTEX) | bufCopyDst;
    const bufIndex =
      (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : GPU_BUF_INDEX) | bufCopyDst;
    const bufUniform =
      (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : GPU_BUF_UNIFORM) |
      bufCopyDst;
    const bufStorage =
      (typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : GPU_BUF_STORAGE) |
      bufCopyDst;

    const layout = device.createBindGroupLayout({
      label: 'waterfalls',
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
        sceneDepthLayoutEntry(device, 2, stageFragment),
        {
          binding: 3,
          visibility: stageVertex,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 4,
          visibility: stageVertex,
          buffer: { type: 'read-only-storage' },
        },
        {
          binding: 5,
          visibility: stageVertex,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const module = device.createShaderModule({
      label: 'waterfalls',
      code: adaptSceneDepthWgsl(
        useF16 ? WATERFALLS_SHADER_F16_WGSL : WATERFALLS_SHADER_WGSL,
        featureLevelOf(device),
        ['depthTex'],
      ),
    });

    const [ribbonPipeline, volumePipeline, billboardPipeline] = await Promise.all([
      device.createRenderPipelineAsync({
        label: 'waterfalls.ribbon',
        layout: pipeLayout,
        vertex: { module, entryPoint: 'vsRibbon', buffers: [WATERFALL_VERTEX_LAYOUT] },
        fragment: { module, entryPoint: 'fsRibbon', targets: [WATERFALL_TARGET_STATE] },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
      }),
      device.createRenderPipelineAsync({
        label: 'waterfalls.volume',
        layout: pipeLayout,
        vertex: { module, entryPoint: 'vsVolume', buffers: [WATERFALL_VERTEX_LAYOUT] },
        fragment: { module, entryPoint: 'fsVolume', targets: [WATERFALL_TARGET_STATE] },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'front' },
      }),
      device.createRenderPipelineAsync({
        label: 'waterfalls.billboard',
        layout: pipeLayout,
        vertex: { module, entryPoint: 'vsBillboard', buffers: [WATERFALL_VERTEX_LAYOUT] },
        fragment: { module, entryPoint: 'fsBillboard', targets: [WATERFALL_TARGET_STATE] },
        primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
      }),
    ]);
    if (gpu.initToken !== token) return;

    const ribbonBuffers = uploadMeshPair(
      device,
      'waterfalls.ribbon',
      buildRibbonMesh(),
      bufVertex,
      bufIndex,
    );
    gpu.ribbonVbo = ribbonBuffers.vbo;
    gpu.ribbonIbo = ribbonBuffers.ibo;
    gpu.ribbonIndexCount = ribbonBuffers.indexCount;

    const quadBuffers = uploadMeshPair(
      device,
      'waterfalls.quad',
      buildBillboardOctagonMesh(),
      bufVertex,
      bufIndex,
    );
    gpu.quadVbo = quadBuffers.vbo;
    gpu.quadIbo = quadBuffers.ibo;
    gpu.quadIndexCount = quadBuffers.indexCount;

    const boxBuffers = uploadMeshPair(
      device,
      'waterfalls.box',
      buildUnitBoxMesh(),
      bufVertex,
      bufIndex,
    );
    gpu.boxVbo = boxBuffers.vbo;
    gpu.boxIbo = boxBuffers.ibo;
    gpu.boxIndexCount = boxBuffers.indexCount;

    gpu.paramsBuffer = device.createBuffer({
      label: 'waterfalls.params',
      size: WATERFALL_PARAMS_BYTES,
      usage: bufUniform,
    });
    gpu.ribbonInstBuffer = device.createBuffer({
      label: 'waterfalls.ribbonInstances',
      size: MAX_RIBBON_INSTANCES * RIBBON_INSTANCE_BYTES,
      usage: bufStorage,
    });
    gpu.billboardInstBuffer = device.createBuffer({
      label: 'waterfalls.billboardInstances',
      size: MAX_MIST_BILLBOARDS * MIST_BILLBOARD_INSTANCE_BYTES,
      usage: bufStorage,
    });
    gpu.volumeInstBuffer = device.createBuffer({
      label: 'waterfalls.volumeInstances',
      size: MAX_HERO_MIST_VOLUMES * MIST_VOLUME_INSTANCE_BYTES,
      usage: bufStorage,
    });

    gpu.useShaderF16 = useF16;
    gpu.layout = layout;
    gpu.pipeLayout = pipeLayout;
    gpu.shaderModule = module;
    gpu.ribbonPipeline = ribbonPipeline;
    gpu.volumePipeline = volumePipeline;
    gpu.billboardPipeline = billboardPipeline;
    const baseTriplet: WaterfallsPipelineTriplet = {
      ribbon: ribbonPipeline,
      volume: volumePipeline,
      billboard: billboardPipeline,
    };
    gpu.baseTriplet = baseTriplet;
    gpu.specPipes[3] = baseTriplet;
  } catch (err) {
    if (gpu.initToken === token) onDestroyAll();
    throw err;
  }
}

export function warmWaterfallsTriplet(
  gpu: WaterfallsGpuState,
  specKey: number,
  hasAtmos: boolean,
  sunLit: boolean,
  roDepth: boolean,
): void {
  const device = gpu.device;
  const pipeLayout = gpu.pipeLayout;
  const module = gpu.shaderModule;
  if (!device || !pipeLayout || !module) return;

  const pipes = roDepth ? gpu.roDepthPipes : gpu.specPipes;
  const pending = roDepth ? gpu.roDepthPending : gpu.specPending;
  const promises = roDepth ? gpu.roDepthPromises : gpu.specPromises;
  pending[specKey] = true;
  const token = gpu.initToken;
  const suffix = roDepth ? '.ro-depth' : '';
  const depthStencil = roDepth ? WATERFALL_RO_DEPTH_STATE : undefined;
  const vertConsts: Record<string, number> = { WF_HAS_ATMOS: hasAtmos ? 1 : 0 };
  const fragConsts: Record<string, number> = roDepth
    ? { WF_HAS_DEPTH: 1, WF_SUN_LIT: sunLit ? 1 : 0, WF_HW_DEPTH: 1 }
    : { WF_HAS_DEPTH: 1, WF_SUN_LIT: sunLit ? 1 : 0 };
  // `fsVolume` reads depth only for soft volumetric fade and does not declare `WF_HW_DEPTH`.
  const fragVolumeConsts: Record<string, number> = { WF_HAS_DEPTH: 1, WF_SUN_LIT: sunLit ? 1 : 0 };

  const p = Promise.all([
    device.createRenderPipelineAsync({
      label: `waterfalls.ribbon${suffix}`,
      layout: pipeLayout,
      vertex: {
        module,
        entryPoint: 'vsRibbon',
        buffers: [WATERFALL_VERTEX_LAYOUT],
        constants: vertConsts,
      },
      fragment: {
        module,
        entryPoint: 'fsRibbon',
        targets: [WATERFALL_TARGET_STATE],
        constants: fragConsts,
      },
      primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
      ...(depthStencil ? { depthStencil } : {}),
    }),
    device.createRenderPipelineAsync({
      label: `waterfalls.volume${suffix}`,
      layout: pipeLayout,
      vertex: {
        module,
        entryPoint: 'vsVolume',
        buffers: [WATERFALL_VERTEX_LAYOUT],
        constants: vertConsts,
      },
      fragment: {
        module,
        entryPoint: 'fsVolume',
        targets: [WATERFALL_TARGET_STATE],
        constants: fragVolumeConsts,
      },
      primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'front' },
      ...(depthStencil ? { depthStencil } : {}),
    }),
    device.createRenderPipelineAsync({
      label: `waterfalls.billboard${suffix}`,
      layout: pipeLayout,
      vertex: {
        module,
        entryPoint: 'vsBillboard',
        buffers: [WATERFALL_VERTEX_LAYOUT],
        constants: vertConsts,
      },
      fragment: {
        module,
        entryPoint: 'fsBillboard',
        targets: [WATERFALL_TARGET_STATE],
        constants: fragConsts,
      },
      primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
      ...(depthStencil ? { depthStencil } : {}),
    }),
  ]).then(
    ([ribbon, volume, billboard]) => {
      if (gpu.initToken !== token) return;
      pipes[specKey] = { ribbon, volume, billboard };
      pending[specKey] = false;
      promises[specKey] = null;
    },
    () => {
      if (gpu.initToken === token) {
        pending[specKey] = false;
        promises[specKey] = null;
      }
    },
  );
  promises[specKey] = p;
}

export function ensureWaterfallsBindGroup(
  gpu: WaterfallsGpuState,
  device: GPUDevice,
  frameUniforms: GPUBuffer,
  depthView: GPUTextureView,
): void {
  if (gpu.bindGroup && gpu.boundUniforms === frameUniforms && gpu.boundDepthView === depthView) {
    return;
  }
  const layout = gpu.layout;
  const params = gpu.paramsBuffer;
  const rBuf = gpu.ribbonInstBuffer;
  const bBuf = gpu.billboardInstBuffer;
  const vBuf = gpu.volumeInstBuffer;
  if (!layout || !params || !rBuf || !bBuf || !vBuf) return;

  gpu.bindGroup = device.createBindGroup({
    label: 'waterfalls',
    layout,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: params } },
      { binding: 2, resource: sceneDepthView(device, depthView) },
      { binding: 3, resource: { buffer: rBuf } },
      { binding: 4, resource: { buffer: bBuf } },
      { binding: 5, resource: { buffer: vBuf } },
    ],
  });
  gpu.boundUniforms = frameUniforms;
  gpu.boundDepthView = depthView;
}

export function drawWaterfallsIntoPass(
  gpu: WaterfallsGpuState,
  pass: GPURenderPassEncoder,
  ribbonPipe: GPURenderPipeline,
  volumePipe: GPURenderPipeline,
  billboardPipe: GPURenderPipeline,
  ribbonCount: number,
  volumeCount: number,
  billboardCount: number,
): void {
  if (!gpu.bindGroup) return;
  pass.setBindGroup(0, gpu.bindGroup);

  if (gpu.ribbonVbo && gpu.ribbonIbo) {
    pass.setPipeline(ribbonPipe);
    pass.setVertexBuffer(0, gpu.ribbonVbo);
    pass.setIndexBuffer(gpu.ribbonIbo, 'uint16');
    pass.drawIndexed(gpu.ribbonIndexCount, ribbonCount, 0, 0, 0);
  }

  if (volumeCount > 0 && gpu.boxVbo && gpu.boxIbo) {
    pass.setPipeline(volumePipe);
    pass.setVertexBuffer(0, gpu.boxVbo);
    pass.setIndexBuffer(gpu.boxIbo, 'uint16');
    pass.drawIndexed(gpu.boxIndexCount, volumeCount, 0, 0, 0);
  }

  if (billboardCount > 0 && gpu.quadVbo && gpu.quadIbo) {
    pass.setPipeline(billboardPipe);
    pass.setVertexBuffer(0, gpu.quadVbo);
    pass.setIndexBuffer(gpu.quadIbo, 'uint16');
    pass.drawIndexed(gpu.quadIndexCount, billboardCount, 0, 0, 0);
  }
}

export function destroyWaterfallsGpuResources(
  gpu: WaterfallsGpuState,
  colorAttachment: GPURenderPassColorAttachment,
  depthAttachment: GPURenderPassDepthStencilAttachment,
): void {
  gpu.initToken++;
  gpu.ribbonVbo?.destroy();
  gpu.ribbonIbo?.destroy();
  gpu.quadVbo?.destroy();
  gpu.quadIbo?.destroy();
  gpu.boxVbo?.destroy();
  gpu.boxIbo?.destroy();
  gpu.paramsBuffer?.destroy();
  gpu.ribbonInstBuffer?.destroy();
  gpu.billboardInstBuffer?.destroy();
  gpu.volumeInstBuffer?.destroy();
  gpu.ribbonVbo = null;
  gpu.ribbonIbo = null;
  gpu.ribbonIndexCount = 0;
  gpu.quadVbo = null;
  gpu.quadIbo = null;
  gpu.quadIndexCount = 0;
  gpu.boxVbo = null;
  gpu.boxIbo = null;
  gpu.boxIndexCount = 0;
  gpu.paramsBuffer = null;
  gpu.ribbonInstBuffer = null;
  gpu.billboardInstBuffer = null;
  gpu.volumeInstBuffer = null;
  gpu.layout = null;
  gpu.pipeLayout = null;
  gpu.shaderModule = null;
  gpu.ribbonPipeline = null;
  gpu.volumePipeline = null;
  gpu.billboardPipeline = null;
  gpu.baseTriplet = null;
  for (let i = 0; i < 4; i++) {
    gpu.specPipes[i] = null;
    gpu.specPending[i] = false;
    gpu.specPromises[i] = null;
    gpu.roDepthPipes[i] = null;
    gpu.roDepthPending[i] = false;
    gpu.roDepthPromises[i] = null;
  }
  gpu.lastHasAtmos = true;
  gpu.useShaderF16 = false;
  gpu.bindGroup = null;
  gpu.boundUniforms = null;
  gpu.boundDepthView = null;
  colorAttachment.view = undefined as unknown as GPUTextureView;
  depthAttachment.view = undefined as unknown as GPUTextureView;
  gpu.device = null;
}
