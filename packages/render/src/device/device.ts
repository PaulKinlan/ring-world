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
  const hasSubgroups = Boolean(adapter.features?.has('subgroups'));
  if (hasSubgroups) {
    requiredFeatures.push('subgroups');
  }
  const attempts: GPUFeatureName[][] = [requiredFeatures];
  if (hasSubgroups) {
    attempts.push(requiredFeatures.filter((f) => f !== 'subgroups'));
  }
  if (hasShaderF16) {
    attempts.push(requiredFeatures.filter((f) => f !== 'subgroups' && f !== 'shader-f16'));
  }
  if (requiredFeatures.length > 0 && (attempts[attempts.length - 1]?.length ?? 0) > 0) {
    attempts.push([]);
  }
  let device: GPUDevice | null | undefined;
  let lastErr: unknown;
  for (const features of attempts) {
    try {
      device = await adapter.requestDevice({ requiredFeatures: features, label: 'arcward' });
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
