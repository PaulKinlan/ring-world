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

export interface SubgroupInfo {
  readonly minSize: number;
  readonly maxSize: number;
}

const deviceSubgroups = new WeakMap<object, SubgroupInfo>();

/** Records the adapter's subgroup size range for `device` (used by `createGpu` and tests). */
export function registerDeviceSubgroupInfo(
  device: GPUDevice,
  minSize: number,
  maxSize: number,
): void {
  if (!Number.isFinite(minSize) || !Number.isFinite(maxSize) || minSize < 1 || maxSize < minSize) {
    return;
  }
  deviceSubgroups.set(device as unknown as object, {
    minSize: Math.floor(minSize),
    maxSize: Math.floor(maxSize),
  });
}

/**
 * Returns the known subgroup size bounds for `device`, checking the `createGpu` registry first
 * and falling back to `device.adapterInfo` (for standalone browser tests/harnesses).
 */
export function deviceSubgroupInfo(device: GPUDevice | null | undefined): SubgroupInfo | null {
  if (!device) return null;
  const cached = deviceSubgroups.get(device as unknown as object);
  if (cached) return cached;
  const a = (
    device as unknown as { adapterInfo?: { subgroupMinSize?: number; subgroupMaxSize?: number } }
  ).adapterInfo;
  if (
    a &&
    typeof a.subgroupMinSize === 'number' &&
    typeof a.subgroupMaxSize === 'number' &&
    Number.isFinite(a.subgroupMinSize) &&
    Number.isFinite(a.subgroupMaxSize) &&
    a.subgroupMinSize >= 1 &&
    a.subgroupMaxSize >= a.subgroupMinSize
  ) {
    return {
      minSize: Math.floor(a.subgroupMinSize),
      maxSize: Math.floor(a.subgroupMaxSize),
    };
  }
  return null;
}

export class NoWebGpuError extends Error {
  override name = 'NoWebGpuError';
}

const DEVICE_LOSS_MESSAGE =
  /instance dropped|valid external instance reference no longer exists|device (?:is|was) lost|device lost|DXGI_ERROR_DEVICE_(?:REMOVED|HUNG|RESET)/i;

/** True when `err` indicates GPU device/instance removal or loss rather than missing features (#5163, #5315). */
export function isDeviceLossError(err: unknown): boolean {
  let message = '';
  let name = '';
  try {
    if (typeof err === 'string') {
      message = err;
    } else if (err && typeof err === 'object') {
      const candidate = err as { message?: unknown; name?: unknown };
      if (typeof candidate.message === 'string') message = candidate.message;
      if (typeof candidate.name === 'string') name = candidate.name;
    }
  } catch {
    return false;
  }
  return (
    (message.length > 0 && DEVICE_LOSS_MESSAGE.test(message)) ||
    (name.length > 0 && DEVICE_LOSS_MESSAGE.test(name))
  );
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
      // Do not keep stripping optional features on a dead/removed adapter (#5315).
      if (isDeviceLossError(err)) break;
    }
  }
  if (lastErr !== undefined) throw lastErr;
  if (!device) throw new NoWebGpuError('no WebGPU device');
  try {
    const timestamps = Boolean(device.features?.has('timestamp-query'));
    const transientAttachment = await probeTransientAttachment(device);
    const capabilities = probeGpuCapabilities(adapter, device, transientAttachment);
    const a = adapter.info as
      | (GPUAdapterInfo & { subgroupMinSize?: number; subgroupMaxSize?: number })
      | undefined;
    const info: Record<string, string> = {
      vendor: a?.vendor ?? '',
      architecture: a?.architecture ?? '',
      device: a?.device ?? '',
      description: a?.description ?? '',
    };
    if (typeof a?.subgroupMinSize === 'number' && Number.isFinite(a.subgroupMinSize)) {
      info.subgroupMinSize = String(a.subgroupMinSize);
    }
    if (typeof a?.subgroupMaxSize === 'number' && Number.isFinite(a.subgroupMaxSize)) {
      info.subgroupMaxSize = String(a.subgroupMaxSize);
    }
    if (
      device.features?.has('subgroups') &&
      typeof a?.subgroupMinSize === 'number' &&
      typeof a?.subgroupMaxSize === 'number'
    ) {
      registerDeviceSubgroupInfo(device, a.subgroupMinSize, a.subgroupMaxSize);
    }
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
