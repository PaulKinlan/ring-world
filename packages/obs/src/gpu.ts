// WebGPU error reporting (08): validation and out-of-memory errors inside a scope,
// uncaptured errors, and device loss with its reason.
import { obs } from './recorder.ts';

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
          (e) => report(e, label, scope),
          (e) => obs.error(e, { label, kind: 'gpu.scope' }),
        );
      }
    } catch (e) {
      obs.error(e, { label, kind: 'gpu.scope' });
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

function report(e: GPUError | null, label: string, scope: string): void {
  if (e) obs.error(`GPU ${scope}: ${e.message}`, { label, kind: `gpu.${scope}` });
}

/** Reports every uncaptured error and the device's loss. Call once per device. */
export function watchDevice(device: GPUDevice): void {
  if (!device) return;
  if (typeof device.addEventListener === 'function') {
    device.addEventListener('uncapturederror', (ev) => {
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
        // `destroyed` is our own doing; anything else is a crash worth knowing about.
        if (info?.reason === 'destroyed') obs.event('gpu.destroyed');
        else {
          obs.error(`GPU device lost: ${info?.message ?? 'unknown reason'}`, {
            kind: 'gpu.lost',
            reason: info?.reason ?? 'unknown',
          });
        }
      },
      () => {},
    );
  }
}
