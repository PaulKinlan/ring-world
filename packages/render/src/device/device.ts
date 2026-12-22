// Adapter and device set-up (plan section 8): high-performance adapter, timestamp queries
// when the adapter has them, limits recorded, errors watched through obs.
import { gpuClass, gpuVendorGroup, markDeviceDestroyed, obs, watchDevice } from '@arcward/obs';
import {
  buildFeatureRequestAttempts,
  type GpuCapabilities,
  probeGpuCapabilities,
  probeTransientAttachment,
} from './capabilities.ts';
import {
  deviceFeatureLevel,
  type FeatureLevel,
  featureLevelRequiredLimits,
  type PassStorageRef,
} from './feature-level.ts';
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
  /**
   * The level the device runs at (#7357): `core` unless it was asked for at
   * `compatibility` and lacks `core-features-and-limits`.
   */
  featureLevel: FeatureLevel;
}

/** How `createGpu` makes its device (#7357). Omitted: today's full WebGPU request. */
export interface CreateGpuOptions {
  /** Default `core`. `compatibility` asks for a WebGPU compatibility-mode adapter. */
  readonly featureLevel?: FeatureLevel;
  /**
   * The passes whose vertex-stage storage needs set the limits a `compatibility` device asks
   * for, beside the full WebGPU defaults (see `feature-level.ts`). Default: every pass that
   * has any.
   */
  readonly passes?: readonly PassStorageRef[];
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

/** Also recorded on a compatibility device, where they decide which passes can run (#7357). */
const COMPAT_RECORDED_LIMITS = [
  'maxStorageBuffersInVertexStage',
  'maxStorageTexturesInVertexStage',
] as const;

const deviceLevels = new WeakMap<object, FeatureLevel>();

/** Records the level `device` runs at (`createGpu` does this; tests and harnesses may too). */
export function registerDeviceFeatureLevel(device: GPUDevice, level: FeatureLevel): void {
  deviceLevels.set(device as unknown as object, level);
}

/**
 * The level `device` runs at, for a pass that must choose its bindings (#7357, #7358):
 * what `createGpu` recorded, else what the device itself shows (`deviceFeatureLevel`).
 */
export function featureLevelOf(device: GPUDevice | null | undefined): FeatureLevel {
  if (!device) return 'core';
  const known = deviceLevels.get(device as unknown as object);
  if (known) return known;
  return deviceFeatureLevel('core', device.features, device.limits);
}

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

export const DEVICE_DESTROY_WAIT_MS = 400;

/**
 * Marks `device` as intentionally destroyed, calls `device.destroy()`, and awaits `device.lost`
 * up to `timeoutMs` so Dawn/WebGPU flushes teardown IPC before a worker scope exits (#5942).
 */
export function destroyDeviceAndAwaitLost(
  device: GPUDevice | null | undefined,
  timeoutMs = DEVICE_DESTROY_WAIT_MS,
): Promise<void> {
  if (!device) return Promise.resolve();
  markDeviceDestroyed(device);
  try {
    device.destroy();
  } catch {
    // Ignore secondary teardown error so shutdown continues cleanly.
  }
  const lostPromise = device.lost;
  if (!lostPromise || typeof lostPromise.then !== 'function') return Promise.resolve();
  const safeTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEVICE_DESTROY_WAIT_MS;
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, safeTimeout);
    (timer as { unref?: () => void }).unref?.();
    Promise.resolve(lostPromise).then(finish, finish);
  });
}

export interface DestroyableRenderer {
  destroy(): void;
  destroyAsync?(): Promise<void>;
}

/** Calls `target.destroy()` safely during render-worker teardown. */
export function safeDestroyRenderer(target: DestroyableRenderer | null | undefined): void {
  if (!target) return;
  try {
    target.destroy();
  } catch {
    // Ignore destroy errors on lost or half-initialised GPU devices during teardown.
  }
}

/** Awaits bounded async renderer teardown (`destroyAsync`) when supported, falling back to `destroy()`. */
export async function safeDestroyRendererAsync(
  target: DestroyableRenderer | null | undefined,
): Promise<void> {
  if (!target) return;
  if (typeof target.destroyAsync === 'function') {
    try {
      await target.destroyAsync();
    } catch {
      // Ignore secondary async destroy errors during worker shutdown.
    }
    return;
  }
  safeDestroyRenderer(target);
}

/** Shared by renderer startup and the isolated diagnostics worker before any telemetry. */
function requestGpuAdapter(gpu: GPU, level: FeatureLevel = 'core'): Promise<GPUAdapter | null> {
  if (level === 'compatibility') {
    return gpu.requestAdapter({
      powerPreference: 'high-performance',
      featureLevel: 'compatibility',
    } as GPURequestAdapterOptions);
  }
  return gpu.requestAdapter({ powerPreference: 'high-performance' });
}

/** Negotiate optional features and limits without installing device observers or recording identity. */
async function requestGpuDevice(
  adapter: Pick<GPUAdapter, 'features' | 'limits' | 'requestDevice'>,
  extraLimits: Readonly<Record<string, number>> = {},
): Promise<GPUDevice> {
  const attempts = buildFeatureRequestAttempts(adapter.features);
  const adapterMaxLayers =
    typeof adapter.limits?.maxTextureArrayLayers === 'number' &&
    Number.isFinite(adapter.limits.maxTextureArrayLayers)
      ? Math.floor(adapter.limits.maxTextureArrayLayers)
      : 256;
  const desiredLayers = Math.min(2048, adapterMaxLayers);
  const wantedLimits: Record<string, number> = { ...extraLimits };
  if (desiredLayers > 256) wantedLimits.maxTextureArrayLayers = desiredLayers;
  const requiredLimits = Object.keys(wantedLimits).length > 0 ? wantedLimits : undefined;
  let device: GPUDevice | null | undefined;
  let lastErr: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const requiredFeatures = attempts[i] as GPUFeatureName[];
    try {
      device = await adapter.requestDevice({
        requiredFeatures,
        ...(requiredLimits ? { requiredLimits } : {}),
        label: 'arcward',
      });
      lastErr = undefined;
      break;
    } catch (err) {
      if (requiredLimits && !isDeviceLossError(err)) {
        try {
          device = await adapter.requestDevice({ requiredFeatures, label: 'arcward' });
          lastErr = undefined;
          break;
        } catch (fallbackErr) {
          lastErr = fallbackErr;
          if (isDeviceLossError(fallbackErr)) break;
          continue;
        }
      }
      lastErr = err;
      // Do not keep stripping optional features on a dead/removed adapter (#5315).
      if (isDeviceLossError(err)) break;
    }
  }
  if (lastErr !== undefined) throw lastErr;
  if (!device) throw new NoWebGpuError('no WebGPU device');
  return device;
}

/** Raw startup stages for diagnostics without game telemetry or device observers. */
export const gpuRequests = Object.freeze({ adapter: requestGpuAdapter, device: requestGpuDevice });

/** Requests an adapter and a device. Throws NoWebGpuError when there is neither. */
export async function createGpu(
  gpu: GPU | undefined = globalThis.navigator?.gpu,
  options: CreateGpuOptions = {},
): Promise<Gpu> {
  if (!gpu) throw new NoWebGpuError('WebGPU is not available in this worker');
  const requestedLevel: FeatureLevel = options.featureLevel ?? 'core';
  const adapter = await requestGpuAdapter(gpu, requestedLevel);
  if (!adapter) throw new NoWebGpuError('no WebGPU adapter');
  const levelLimits = featureLevelRequiredLimits(
    requestedLevel,
    adapter.limits as unknown as Record<string, number> | undefined,
    options.passes,
  );
  const device = await requestGpuDevice(adapter, levelLimits);
  try {
    const timestamps = Boolean(device.features?.has('timestamp-query'));
    const transientAttachment = await probeTransientAttachment(device);
    const capabilities = probeGpuCapabilities(adapter, device, transientAttachment);
    const a = adapter.info as
      | (GPUAdapterInfo & { subgroupMinSize?: number; subgroupMaxSize?: number })
      | undefined;
    const limits: Record<string, string> = {};
    if (typeof a?.subgroupMinSize === 'number' && Number.isFinite(a.subgroupMinSize)) {
      limits.subgroupMinSize = String(a.subgroupMinSize);
    }
    if (typeof a?.subgroupMaxSize === 'number' && Number.isFinite(a.subgroupMaxSize)) {
      limits.subgroupMaxSize = String(a.subgroupMaxSize);
    }
    if (
      device.features?.has('subgroups') &&
      typeof a?.subgroupMinSize === 'number' &&
      typeof a?.subgroupMaxSize === 'number'
    ) {
      registerDeviceSubgroupInfo(device, a.subgroupMinSize, a.subgroupMaxSize);
    }
    for (const k of RECORDED_LIMITS) limits[k] = String(device.limits?.[k] ?? '');
    const featureLevel = deviceFeatureLevel(requestedLevel, device.features, device.limits);
    registerDeviceFeatureLevel(device, featureLevel);
    // Shader helpers for reading scene depth on a compatibility device (#7358), loaded before
    // any pass builds a shader and never on a full device.
    if (featureLevel === 'compatibility') {
      (await import('../frame/scene-depth-compat.ts')).registerSceneDepthCompat();
    }
    if (featureLevel === 'compatibility') {
      const dl = device.limits as unknown as Record<string, number | undefined> | undefined;
      for (const k of COMPAT_RECORDED_LIMITS) limits[k] = String(dl?.[k] ?? '');
    }
    if (capabilities.immediates.maxImmediateSize > 0) {
      limits.maxImmediateSize = String(capabilities.immediates.maxImmediateSize);
    }
    const features = device.features ? [...device.features].map(String).sort() : [];
    obs.event('gpu', {
      ...limits,
      featureLevel,
      vendor: gpuVendorGroup(a?.vendor),
      isSoftware: gpuClass(a) === 'software',
      features: features.join(','),
      extensions: capabilities.extensions.join(','),
      timestamps,
      transientAttachment: capabilities.transientAttachment,
      immediates: capabilities.immediates.supported,
      maxImmediateSize: capabilities.immediates.maxImmediateSize,
    });
    // Keep full adapter info on the local ready channel for profiling and benchmarks only.
    const info = {
      ...limits,
      vendor: a?.vendor ?? '',
      architecture: a?.architecture ?? '',
      device: a?.device ?? '',
      description: a?.description ?? '',
    };
    watchDevice(device);
    const vram = attachVramTracker(device);
    return { adapter, device, info, features, timestamps, capabilities, vram, featureLevel };
  } catch (err) {
    markDeviceDestroyed(device);
    try {
      device.destroy();
    } catch {
      // Ignore secondary teardown error so the original failure surfaces.
    }
    throw err;
  }
}
