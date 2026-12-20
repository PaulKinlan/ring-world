// WebGPU error reporting (08): validation and out-of-memory errors inside a scope,
// uncaptured errors, and device loss with its reason.
import { obs } from './recorder.ts';

/**
 * Text Dawn/Chrome use once the device or its instance is gone (#5163). A scope that rejects
 * this way says the device died, not that the scoped code was wrong.
 */
const DEVICE_LOSS_MESSAGE =
  /instance dropped|valid external instance reference no longer exists|device (?:is|was) lost|device lost/i;

// Design 32 allows vendor-level grouping, never free-form driver identity.
const VENDORS = new Set(['amd', 'apple', 'arm', 'intel', 'nvidia', 'qualcomm', 'samsung']);

export function gpuVendorGroup(value: unknown): string {
  const vendor = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return VENDORS.has(vendor) ? vendor : 'unknown';
}

/** Keep software sessions filterable even when isFallbackAdapter is absent or false. */
export function gpuClass(
  info: { vendor?: string; architecture?: string; description?: string } | undefined,
): string {
  const text = `${info?.vendor ?? ''} ${info?.architecture ?? ''} ${info?.description ?? ''}`;
  return /swiftshader|llvmpipe|lavapipe|softpipe|basic render driver|microsoft basic|software/i.test(
    text,
  )
    ? 'software'
    : gpuVendorGroup(info?.vendor);
}

const intentionallyDestroyedDevices = new WeakSet<object>();

function isIntentionallyDestroyed(device: GPUDevice | null | undefined): boolean {
  return Boolean(
    device &&
      (typeof device === 'object' || typeof device === 'function') &&
      intentionallyDestroyedDevices.has(device as unknown as object),
  );
}

/**
 * Marks `device` as intentionally destroyed so post-teardown `device.lost` (even when a browser
 * resolves with `reason: 'unknown'` during worker shutdown) and cascading `uncapturederror` /
 * error-scope rejections are counted as normal teardown instead of error overlays (#5942).
 */
export function markDeviceDestroyed(device: GPUDevice | null | undefined): void {
  if (!device || (typeof device !== 'object' && typeof device !== 'function')) return;
  intentionallyDestroyedDevices.add(device as unknown as object);
}

function isDeviceLossRejection(e: unknown): boolean {
  try {
    const message =
      typeof e === 'string'
        ? e
        : typeof (e as { message?: unknown })?.message === 'string'
          ? (e as { message: string }).message
          : '';
    return message.length > 0 && DEVICE_LOSS_MESSAGE.test(message);
  } catch {
    return false;
  }
}

/**
 * Runs `fn` inside validation and out-of-memory error scopes. Errors are reported
 * asynchronously, when the GPU process answers; `fn`'s result is returned at once.
 */
export function gpuErrorScope<T>(device: GPUDevice, label: string, fn: () => T): T {
  const popSafe = (scope: string) => {
    try {
      const p = device.popErrorScope();
      if (p && typeof p.then === 'function') {
        p.then(
          (e) => report(e, label, scope, device),
          (e) => {
            // A dropped or intentionally destroyed device rejects every open scope; the loss
            // itself is handled once by watchDevice, so these are counted, not reported (#5163, #5942).
            if (isDeviceLossRejection(e) || isIntentionallyDestroyed(device)) {
              obs.count('gpu.scope-lost', 1);
            } else {
              obs.error(e, { label, kind: 'gpu.scope' });
            }
          },
        );
      }
    } catch (e) {
      if (isDeviceLossRejection(e) || isIntentionallyDestroyed(device)) {
        obs.count('gpu.scope-lost', 1);
      } else {
        obs.error(e, { label, kind: 'gpu.scope' });
      }
    }
  };
  device.pushErrorScope('out-of-memory');
  try {
    device.pushErrorScope('validation');
  } catch (err) {
    popSafe('out-of-memory');
    throw err;
  }
  let result: T;
  try {
    result = fn();
  } finally {
    popSafe('validation');
    popSafe('out-of-memory');
  }
  return result;
}

function report(e: GPUError | null, label: string, scope: string, device?: GPUDevice): void {
  if (!e) return;
  if (isIntentionallyDestroyed(device)) {
    obs.count('gpu.scope-lost', 1);
    return;
  }
  obs.error(`GPU ${scope}: ${e.message}`, { label, kind: `gpu.${scope}` });
}

/** Reports every uncaptured error and the device's loss. Call once per device. */
export function watchDevice(device: GPUDevice): void {
  if (!device) return;
  // After loss every object is invalid and each further call cascades into another
  // "invalid due to a previous error" (1,677 per session in #5163): count those, don't report.
  let lost = false;
  if (typeof device.addEventListener === 'function') {
    device.addEventListener('uncapturederror', (ev) => {
      if (lost || isIntentionallyDestroyed(device)) {
        obs.count('gpu.uncaptured-after-lost', 1);
        return;
      }
      const e = (ev as GPUUncapturedErrorEvent)?.error;
      let message = 'unknown error';
      let type = 'GPUError';
      try {
        if (typeof e?.message === 'string' && e.message.length > 0) message = e.message;
        if (typeof e?.constructor?.name === 'string' && e.constructor.name.length > 0) {
          type = e.constructor.name;
        }
      } catch {
        // Ignore throwing getters on synthetic error events.
      }
      obs.error(`GPU uncaptured: ${message}`, { kind: 'gpu.uncaptured', type });
    });
  }
  if (device.lost && typeof device.lost.then === 'function') {
    device.lost.then(
      (info) => {
        lost = true;
        // `destroyed` (or an intentionally destroyed device) is our own doing; anything else is a crash worth knowing about.
        if (info?.reason === 'destroyed' || isIntentionallyDestroyed(device)) {
          obs.event('gpu.destroyed');
        } else {
          obs.error('GPU device lost', {
            kind: 'gpu.lost',
            reason: info?.reason ?? 'unknown',
          });
        }
      },
      () => {},
    );
  }
}
