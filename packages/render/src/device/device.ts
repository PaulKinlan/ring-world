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
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    throw new NoWebGpuError('WebGPU is not available in this worker');
  }
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || typeof adapter.requestDevice !== 'function') {
    throw new NoWebGpuError('no WebGPU adapter');
  }
  const hasFeature = (f: GPUFeatureName): boolean =>
    typeof adapter.features?.has === 'function' && adapter.features.has(f);
  const timestamps = hasFeature('timestamp-query');
  const requiredFeatures: GPUFeatureName[] = [];
  if (timestamps) requiredFeatures.push('timestamp-query');
  if (hasFeature('texture-compression-bc')) {
    requiredFeatures.push('texture-compression-bc');
  }
  const device = await adapter.requestDevice({ requiredFeatures, label: 'arcward' });
  if (!device) throw new NoWebGpuError('no WebGPU device');
  try {
    const a = adapter.info;
    const info: Record<string, string> = {
      vendor: a?.vendor ?? '',
      architecture: a?.architecture ?? '',
      device: a?.device ?? '',
      description: a?.description ?? '',
    };
    for (const k of RECORDED_LIMITS) info[k] = String(device.limits?.[k] ?? '');
    const features =
      device.features && Symbol.iterator in device.features
        ? [...device.features].map(String).sort()
        : [];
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
