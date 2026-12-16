// Device-scoped reference-counted cache of baked 3D cloud shape and detail noise textures.
import { supportsR8UnormStorage } from '../device/capabilities.ts';
import { buildCloudNoiseBakeWgsl, type CloudNoiseVolumeFormat } from './noise-wgsl.ts';

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
export const GPU_STAGE_COMPUTE =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
export const GPU_TEX_COPY_SRC =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
export const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

export interface SharedVolumeCache {
  shape: GPUTexture;
  detail: GPUTexture;
  shapeView: GPUTextureView;
  detailView: GPUTextureView;
  volumeFormat: CloudNoiseVolumeFormat;
  refs: number;
}

// Immutable baked noise tiles cached per GPUDevice + dimensions + format so multiple passes or
// tests sharing one device pay the one-time 3D compute bake only once.
const deviceCache = new WeakMap<GPUDevice, Map<string, SharedVolumeCache>>();

function createVolumeResources(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
  format: CloudNoiseVolumeFormat,
): {
  shape: GPUTexture;
  detail: GPUTexture;
  shapeView: GPUTextureView;
  detailView: GPUTextureView;
  shapePipe: GPUComputePipeline;
  detailPipe: GPUComputePipeline;
  shapeBg: GPUBindGroup;
  detailBg: GPUBindGroup;
} {
  let shape: GPUTexture | null = null;
  let detail: GPUTexture | null = null;
  try {
    shape = device.createTexture({
      label: 'clouds shape 3d',
      size: { width: shapeSize, height: shapeSize, depthOrArrayLayers: shapeSize },
      dimension: '3d',
      format,
      usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
    });
    detail = device.createTexture({
      label: 'clouds detail 3d',
      size: { width: detailSize, height: detailSize, depthOrArrayLayers: detailSize },
      dimension: '3d',
      format,
      usage: GPU_TEX_STORAGE | GPU_TEX_BINDING | GPU_TEX_COPY_SRC,
    });
    const shapeView = shape.createView({ dimension: '3d' });
    const detailView = detail.createView({ dimension: '3d' });

    const module = device.createShaderModule({
      label: format === 'r8unorm' ? 'clouds noise bake (r8unorm)' : 'clouds noise bake',
      code: buildCloudNoiseBakeWgsl(format),
    });
    const layout = device.createBindGroupLayout({
      label: 'clouds noise bake layout',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format, viewDimension: '3d' },
        },
      ],
    });
    const pipeLayout = device.createPipelineLayout({
      label: 'clouds noise bake pipe layout',
      bindGroupLayouts: [layout],
    });
    const shapePipe = device.createComputePipeline({
      label: 'clouds bake shape',
      layout: pipeLayout,
      compute: { module, entryPoint: 'bakeShape' },
    });
    const detailPipe = device.createComputePipeline({
      label: 'clouds bake detail',
      layout: pipeLayout,
      compute: { module, entryPoint: 'bakeDetail' },
    });
    const shapeBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: shapeView }],
    });
    const detailBg = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: detailView }],
    });
    return { shape, detail, shapeView, detailView, shapePipe, detailPipe, shapeBg, detailBg };
  } catch (err) {
    detail?.destroy();
    shape?.destroy();
    throw err;
  }
}

export function acquireBakedVolumes(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
): SharedVolumeCache {
  let byKey = deviceCache.get(device);
  if (!byKey) {
    byKey = new Map();
    deviceCache.set(device, byKey);
  }
  const preferred: CloudNoiseVolumeFormat = supportsR8UnormStorage(device)
    ? 'r8unorm'
    : 'rgba8unorm';
  const prefKey = `${shapeSize}:${detailSize}:${preferred}`;
  const existing = byKey.get(prefKey);
  if (existing) {
    existing.refs++;
    return existing;
  }

  let volumeFormat: CloudNoiseVolumeFormat = preferred;
  let res: ReturnType<typeof createVolumeResources>;
  try {
    res = createVolumeResources(device, shapeSize, detailSize, preferred);
  } catch (err) {
    if (preferred !== 'r8unorm') throw err;
    volumeFormat = 'rgba8unorm';
    const fallbackKey = `${shapeSize}:${detailSize}:rgba8unorm`;
    const fallbackExisting = byKey.get(fallbackKey);
    if (fallbackExisting) {
      fallbackExisting.refs++;
      return fallbackExisting;
    }
    res = createVolumeResources(device, shapeSize, detailSize, 'rgba8unorm');
  }

  try {
    const enc = device.createCommandEncoder({ label: 'clouds noise bake encoder' });
    const wgShape = Math.ceil(shapeSize / 4);
    const sp = enc.beginComputePass({ label: 'clouds bake shape pass' });
    try {
      sp.setPipeline(res.shapePipe);
      sp.setBindGroup(0, res.shapeBg);
      sp.dispatchWorkgroups(wgShape, wgShape, wgShape);
    } finally {
      sp.end();
    }

    const wgDetail = Math.ceil(detailSize / 4);
    const dp = enc.beginComputePass({ label: 'clouds bake detail pass' });
    try {
      dp.setPipeline(res.detailPipe);
      dp.setBindGroup(0, res.detailBg);
      dp.dispatchWorkgroups(wgDetail, wgDetail, wgDetail);
    } finally {
      dp.end();
    }

    device.queue.submit([enc.finish()]);

    const key = `${shapeSize}:${detailSize}:${volumeFormat}`;
    const entry: SharedVolumeCache = {
      shape: res.shape,
      detail: res.detail,
      shapeView: res.shapeView,
      detailView: res.detailView,
      volumeFormat,
      refs: 1,
    };
    byKey.set(key, entry);
    return entry;
  } catch (err) {
    res.detail.destroy();
    res.shape.destroy();
    throw err;
  }
}

export function releaseBakedVolumes(
  device: GPUDevice,
  shapeSize: number,
  detailSize: number,
  volumeFormat: CloudNoiseVolumeFormat,
): void {
  const byKey = deviceCache.get(device);
  const key = `${shapeSize}:${detailSize}:${volumeFormat}`;
  const entry = byKey?.get(key);
  if (!entry) return;
  entry.refs--;
  if (entry.refs <= 0) {
    entry.shape.destroy();
    entry.detail.destroy();
    byKey?.delete(key);
  }
}
