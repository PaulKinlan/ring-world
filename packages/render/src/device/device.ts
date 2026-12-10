// Adapter and device set-up (plan section 8): high-performance adapter, timestamp queries
// when the adapter has them, limits recorded, errors watched through obs.
import { obs, watchDevice } from '@arcward/obs';
import {
  buildFeatureRequestAttempts,
  type GpuCapabilities,
  probeGpuCapabilities,
  probeTransientAttachment,
} from './capabilities.ts';
import { attachVramTracker, type VramTracker } from './vram.ts';

export interface Gpu {
  adapter: GPUAdapter;
  device: GPUDevice;
  /** Adapter facts for the `ready` message and telemetry. Strings only. */
  info: Record<string, string>;
  features: string[];
  timestamps: boolean;
  /** Probed WebGPU extension capabilities (`#4798`: ASTC, transient attachments, immediates, etc.). */
  capabilities: GpuCapabilities;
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
  const attempts = buildFeatureRequestAttempts(adapter.features);
  let device: GPUDevice | null | undefined;
  let lastErr: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const requiredFeatures = attempts[i] as GPUFeatureName[];
    try {
      device = await adapter.requestDevice({ requiredFeatures, label: 'arcward' });
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr !== undefined) throw lastErr;
  if (!device) throw new NoWebGpuError('no WebGPU device');
  try {
    const timestamps = Boolean(device.features?.has('timestamp-query'));
    const transientAttachment = await probeTransientAttachment(device);
    const capabilities = probeGpuCapabilities(adapter, device, transientAttachment);
    const a = adapter.info;
    const info: Record<string, string> = {
      vendor: a?.vendor ?? '',
      architecture: a?.architecture ?? '',
      device: a?.device ?? '',
      description: a?.description ?? '',
    };
    for (const k of RECORDED_LIMITS) info[k] = String(device.limits?.[k] ?? '');
    if (capabilities.immediates.maxImmediateSize > 0) {
      info.maxImmediateSize = String(capabilities.immediates.maxImmediateSize);
    }
    const features = device.features ? [...device.features].map(String).sort() : [];
    obs.event('gpu', {
      ...info,
      features: features.join(','),
      extensions: capabilities.extensions.join(','),
      timestamps,
      transientAttachment: capabilities.transientAttachment,
      immediates: capabilities.immediates.supported,
      maxImmediateSize: capabilities.immediates.maxImmediateSize,
    });
    watchDevice(device);
    const vram = attachVramTracker(device);
    return { adapter, device, info, features, timestamps, capabilities, vram };
  } catch (err) {
    try {
      device.destroy();
    } catch {
      // Ignore secondary teardown error so the original failure surfaces.
    }
    throw err;
  }
}
