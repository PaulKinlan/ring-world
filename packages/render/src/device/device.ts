// Adapter and device set-up (plan section 8): high-performance adapter, timestamp queries
// when the adapter has them, limits recorded, errors watched through obs.
import { obs, watchDevice } from '@arcward/obs';
import { attachVramTracker, type VramTracker } from './vram.ts';

export interface Gpu {
  adapter: GPUAdapter;
  device: GPUDevice;
  /** Adapter facts for the `ready` message and telemetry. Strings only. */
  info: Record<string, string>;
  features: string[];
  timestamps: boolean;
  /** Live estimated GPU VRAM tracker attached to `device` (`mem.gpu.est`, #190). */
  vram: VramTracker;
}

/** Limits worth knowing when a pass misbehaves on someone's machine. */
const RECORDED_LIMITS = [
  'maxTextureDimension2D',
  'maxTextureArrayLayers',
  'maxBindGroups',
  'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
] as const;

export class NoWebGpuError extends Error {
  override name = 'NoWebGpuError';
}

/** Requests an adapter and a device. Throws NoWebGpuError when there is neither. */
export async function createGpu(gpu: GPU | undefined = globalThis.navigator?.gpu): Promise<Gpu> {
  if (!gpu) throw new NoWebGpuError('WebGPU is not available in this worker');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new NoWebGpuError('no WebGPU adapter');
  const adapterTimestamps = Boolean(adapter.features?.has('timestamp-query'));
  const requiredFeatures: GPUFeatureName[] = [];
  if (adapterTimestamps) requiredFeatures.push('timestamp-query');
  if (adapter.features?.has('texture-compression-bc')) {
    requiredFeatures.push('texture-compression-bc');
  }
  const hasShaderF16 = Boolean(adapter.features?.has('shader-f16'));
  if (hasShaderF16) {
    requiredFeatures.push('shader-f16');
  }
  let device: GPUDevice | null | undefined;
  try {
    device = await adapter.requestDevice({ requiredFeatures, label: 'arcward' });
  } catch (err) {
    if (requiredFeatures.length === 0) throw err;
    const baseFeatures = hasShaderF16 ? requiredFeatures.filter((f) => f !== 'shader-f16') : [];
    try {
      device = await adapter.requestDevice({ requiredFeatures: baseFeatures, label: 'arcward' });
    } catch (baseErr) {
      if (baseFeatures.length === 0) throw baseErr;
      device = await adapter.requestDevice({ requiredFeatures: [], label: 'arcward' });
    }
  }
  if (!device) throw new NoWebGpuError('no WebGPU device');
  try {
    const timestamps = Boolean(device.features?.has('timestamp-query'));
    const a = adapter.info;
    const info: Record<string, string> = {
      vendor: a?.vendor ?? '',
      architecture: a?.architecture ?? '',
      device: a?.device ?? '',
      description: a?.description ?? '',
    };
    for (const k of RECORDED_LIMITS) info[k] = String(device.limits?.[k] ?? '');
    const features = device.features ? [...device.features].map(String).sort() : [];
    obs.event('gpu', { ...info, features: features.join(','), timestamps });
    watchDevice(device);
    const vram = attachVramTracker(device);
    return { adapter, device, info, features, timestamps, vram };
  } catch (err) {
    try {
      device.destroy();
    } catch {
      // Ignore secondary teardown error so the original failure surfaces.
    }
    throw err;
  }
}
