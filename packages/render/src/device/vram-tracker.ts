// GPUDevice VRAM allocation tracker & rate-limited `mem.gpu.est` telemetry (#190).
import { obs } from '@arcward/obs';
import {
  classifyVramSubsystem,
  estimateBufferBytes,
  estimateTextureBytes,
  VRAM_METRIC,
  VRAM_SUBSYSTEMS,
  type VramSubsystem,
} from './vram-estimate.ts';

const SUBSYSTEM_INDEX: Readonly<Record<VramSubsystem, number>> = {
  targets: 0,
  terrain: 1,
  shadows: 2,
  assets: 3,
  atmosphere: 4,
  other: 5,
};

export interface VramSnapshot {
  readonly totalBytes: number;
  readonly peakBytes: number;
  readonly liveTextures: number;
  readonly liveBuffers: number;
  readonly totalAllocations: number;
  readonly totalDestroys: number;
  readonly bySubsystem: Readonly<Record<VramSubsystem, number>>;
}

export interface VramTrackerOptions {
  /** Minimum interval (ms) between `obs.count('mem.gpu.est', bytes)` emissions (default 1500 ms). */
  reportIntervalMs?: number;
  /** Clock provider (defaults to `() => performance.now()`). */
  now?: () => number;
}

const MIN_REPORT_INTERVAL_MS = 1000;
const DEFAULT_REPORT_INTERVAL_MS = 1500;

/**
 * Tracks estimated GPU VRAM allocated on a single `GPUDevice` by wrapping `createTexture`,
 * `createBuffer`, `destroy`, and each created resource's `.destroy()`.
 */
export class VramTracker {
  readonly #device: GPUDevice;
  readonly #bySubsystem = new Float64Array(VRAM_SUBSYSTEMS.length);
  readonly #reportIntervalMs: number;
  readonly #now: () => number;

  readonly #origCreateTexture: GPUDevice['createTexture'];
  readonly #origCreateBuffer: GPUDevice['createBuffer'];
  readonly #origDestroy: GPUDevice['destroy'];
  readonly #hadOwnCreateTexture: boolean;
  readonly #hadOwnCreateBuffer: boolean;
  readonly #hadOwnDestroy: boolean;

  #totalBytes = 0;
  #peakBytes = 0;
  #liveTextures = 0;
  #liveBuffers = 0;
  #totalAllocations = 0;
  #totalDestroys = 0;
  #lastReportMs = Number.NEGATIVE_INFINITY;
  #detached = false;
  #wrappedCreateTexture = false;
  #wrappedCreateBuffer = false;
  #wrappedDestroy = false;

  constructor(device: GPUDevice, opts: VramTrackerOptions = {}) {
    this.#device = device;
    const rawInterval = opts.reportIntervalMs;
    this.#reportIntervalMs =
      rawInterval !== undefined && Number.isFinite(rawInterval)
        ? Math.max(MIN_REPORT_INTERVAL_MS, rawInterval)
        : DEFAULT_REPORT_INTERVAL_MS;
    this.#now = opts.now ?? (() => performance.now());

    this.#origCreateTexture = device.createTexture;
    this.#origCreateBuffer = device.createBuffer;
    this.#origDestroy = device.destroy;
    this.#hadOwnCreateTexture = Object.hasOwn(device, 'createTexture');
    this.#hadOwnCreateBuffer = Object.hasOwn(device, 'createBuffer');
    this.#hadOwnDestroy = Object.hasOwn(device, 'destroy');

    const tracker = this;
    const wrappedCreateTexture: GPUDevice['createTexture'] = function (
      this: GPUDevice,
      descriptor: GPUTextureDescriptor,
    ): GPUTexture {
      const tex = tracker.#origCreateTexture.call(this, descriptor);
      try {
        tracker.#recordAllocation(
          tex,
          estimateTextureBytes(descriptor),
          classifyVramSubsystem(descriptor?.label),
          true,
        );
      } catch {
        // Telemetry/accounting must never hide a freshly allocated GPU texture.
      }
      return tex;
    };

    const wrappedCreateBuffer: GPUDevice['createBuffer'] = function (
      this: GPUDevice,
      descriptor: GPUBufferDescriptor,
    ): GPUBuffer {
      const buf = tracker.#origCreateBuffer.call(this, descriptor);
      try {
        tracker.#recordAllocation(
          buf,
          estimateBufferBytes(descriptor),
          classifyVramSubsystem(descriptor?.label),
          false,
        );
      } catch {
        // Telemetry/accounting must never hide a freshly allocated GPU buffer.
      }
      return buf;
    };

    const wrappedDestroy = function (this: GPUDevice): undefined {
      try {
        tracker.detach();
      } finally {
        tracker.#origDestroy.call(this);
      }
      return undefined;
    };

    try {
      Object.defineProperty(device, 'createTexture', {
        value: wrappedCreateTexture,
        configurable: true,
        writable: true,
      });
      this.#wrappedCreateTexture = true;
      Object.defineProperty(device, 'createBuffer', {
        value: wrappedCreateBuffer,
        configurable: true,
        writable: true,
      });
      this.#wrappedCreateBuffer = true;
      Object.defineProperty(device, 'destroy', {
        value: wrappedDestroy,
        configurable: true,
        writable: true,
      });
      this.#wrappedDestroy = true;
    } catch {
      // Roll back any partial property installs on frozen/non-configurable mock devices.
      this.#restoreDeviceMethods();
    }

    if (device.lost && typeof device.lost.then === 'function') {
      void device.lost.then(
        () => {
          this.detach();
        },
        () => {
          this.detach();
        },
      );
    }
  }

  get totalBytes(): number {
    return this.#totalBytes;
  }

  get peakBytes(): number {
    return this.#peakBytes;
  }

  get liveTextures(): number {
    return this.#liveTextures;
  }

  get liveBuffers(): number {
    return this.#liveBuffers;
  }

  get totalAllocations(): number {
    return this.#totalAllocations;
  }

  get totalDestroys(): number {
    return this.#totalDestroys;
  }

  get detached(): boolean {
    return this.#detached;
  }

  /** Zero-allocation lookup of live bytes currently held by a subsystem. */
  subsystemBytes(subsystem: VramSubsystem): number {
    if (!Object.hasOwn(SUBSYSTEM_INDEX, subsystem)) return 0;
    return this.#bySubsystem[SUBSYSTEM_INDEX[subsystem]] ?? 0;
  }

  /** Returns a fresh diagnostic snapshot (call off the hot render path). */
  snapshot(): VramSnapshot {
    return {
      totalBytes: this.#totalBytes,
      peakBytes: this.#peakBytes,
      liveTextures: this.#liveTextures,
      liveBuffers: this.#liveBuffers,
      totalAllocations: this.#totalAllocations,
      totalDestroys: this.#totalDestroys,
      bySubsystem: {
        targets: this.#bySubsystem[0] ?? 0,
        terrain: this.#bySubsystem[1] ?? 0,
        shadows: this.#bySubsystem[2] ?? 0,
        assets: this.#bySubsystem[3] ?? 0,
        atmosphere: this.#bySubsystem[4] ?? 0,
        other: this.#bySubsystem[5] ?? 0,
      },
    };
  }

  /**
   * Emits `obs.count('mem.gpu.est', bytes)` if at least `reportIntervalMs` has elapsed
   * since the previous report (preventing multi-count summing inside `obs`'s 1 s flush window).
   */
  maybeReport(nowMs: number = this.#now()): boolean {
    if (!Number.isFinite(nowMs)) return false;
    if (nowMs < this.#lastReportMs) {
      // Non-monotonic clock jump backward: rebase throttle timestamp so reporting does not stall.
      this.#lastReportMs = nowMs;
      return false;
    }
    if (nowMs - this.#lastReportMs < this.#reportIntervalMs) return false;
    this.#lastReportMs = nowMs;
    obs.count(VRAM_METRIC, Math.round(this.#totalBytes));
    return true;
  }

  /** Immediately emits `obs.count('mem.gpu.est', bytes)` and resets the throttle timer. */
  forceReport(nowMs: number = this.#now()): void {
    if (Number.isFinite(nowMs)) {
      this.#lastReportMs = nowMs;
    }
    obs.count(VRAM_METRIC, Math.round(this.#totalBytes));
  }

  /** Restores original `GPUDevice` methods and zeros live counters (preserving high-water peak). */
  detach(): void {
    if (this.#detached) return;
    this.#detached = true;
    this.#totalBytes = 0;
    this.#bySubsystem.fill(0);
    this.#liveTextures = 0;
    this.#liveBuffers = 0;
    this.#restoreDeviceMethods();
  }

  #restoreDeviceMethods(): void {
    try {
      const dev = this.#device as unknown as Record<string, unknown>;
      if (this.#wrappedCreateTexture) {
        this.#wrappedCreateTexture = false;
        if (this.#hadOwnCreateTexture) {
          Object.defineProperty(this.#device, 'createTexture', {
            value: this.#origCreateTexture,
            configurable: true,
            writable: true,
          });
        } else {
          delete dev.createTexture;
        }
      }
      if (this.#wrappedCreateBuffer) {
        this.#wrappedCreateBuffer = false;
        if (this.#hadOwnCreateBuffer) {
          Object.defineProperty(this.#device, 'createBuffer', {
            value: this.#origCreateBuffer,
            configurable: true,
            writable: true,
          });
        } else {
          delete dev.createBuffer;
        }
      }
      if (this.#wrappedDestroy) {
        this.#wrappedDestroy = false;
        if (this.#hadOwnDestroy) {
          Object.defineProperty(this.#device, 'destroy', {
            value: this.#origDestroy,
            configurable: true,
            writable: true,
          });
        } else {
          delete dev.destroy;
        }
      }
    } catch {
      // Ignore on frozen mock devices.
    }
  }

  #recordAllocation(
    resource: GPUTexture | GPUBuffer,
    bytes: number,
    subsystem: VramSubsystem,
    isTexture: boolean,
  ): void {
    if (this.#detached) return;
    const safeBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    const idx = SUBSYSTEM_INDEX[subsystem];
    this.#totalBytes += safeBytes;
    this.#bySubsystem[idx] = (this.#bySubsystem[idx] ?? 0) + safeBytes;
    if (this.#totalBytes > this.#peakBytes) this.#peakBytes = this.#totalBytes;
    if (isTexture) this.#liveTextures++;
    else this.#liveBuffers++;
    this.#totalAllocations++;

    const origDestroy =
      resource && (typeof resource === 'object' || typeof resource === 'function')
        ? resource.destroy
        : undefined;
    let released = false;
    const tracker = this;
    if (typeof origDestroy === 'function') {
      const wrappedDestroy = function (this: GPUTexture | GPUBuffer): void {
        try {
          if (!released) {
            released = true;
            tracker.#releaseAllocation(safeBytes, idx, isTexture);
          }
        } finally {
          origDestroy.call(this);
        }
      };
      try {
        Object.defineProperty(resource, 'destroy', {
          value: wrappedDestroy,
          configurable: true,
          writable: true,
        });
      } catch {
        // Ignore on frozen mock resources.
      }
    }

    try {
      this.maybeReport();
    } catch {
      // Telemetry failures must not break resource creation.
    }
  }

  #releaseAllocation(bytes: number, idx: number, isTexture: boolean): void {
    if (this.#detached) return;
    this.#totalBytes = Math.max(0, this.#totalBytes - bytes);
    this.#bySubsystem[idx] = Math.max(0, (this.#bySubsystem[idx] ?? 0) - bytes);
    if (isTexture) this.#liveTextures = Math.max(0, this.#liveTextures - 1);
    else this.#liveBuffers = Math.max(0, this.#liveBuffers - 1);
    this.#totalDestroys++;
    try {
      this.maybeReport();
    } catch {
      // Telemetry failures must not break resource destruction.
    }
  }
}

const deviceTrackers = new WeakMap<GPUDevice, VramTracker>();

/** Attaches (or returns the existing) `VramTracker` for `device`. Strictly idempotent. */
export function attachVramTracker(device: GPUDevice, opts?: VramTrackerOptions): VramTracker {
  const existing = deviceTrackers.get(device);
  if (existing && !existing.detached) return existing;
  const tracker = new VramTracker(device, opts);
  deviceTrackers.set(device, tracker);
  return tracker;
}

/** Returns the `VramTracker` attached to `device`, or `null` if untracked. */
export function vramTrackerFor(device: GPUDevice): VramTracker | null {
  return deviceTrackers.get(device) ?? null;
}
