// Deterministic GPU VRAM budget estimator & pressure governor (#190, mem.gpu.est).
// Tracks exact estimated texture and buffer allocations by subsystem on a GPUDevice,
// emits rate-limited `mem.gpu.est` counters through `@arcward/obs`, and computes
// hysteresis-guarded step-down guidance (`internalScaleCap`, `tilePoolScale`,
// `surfaceTierCap`, `csmResolutionScale`) with zero per-frame heap allocations.
import { memMetric, QUALITY_LEVEL_OF, type Quality, type QualityLevel } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { FrameHooks } from '../frame/hifi-hooks.ts';

export type VramSubsystem = 'targets' | 'terrain' | 'shadows' | 'assets' | 'atmosphere' | 'other';

export const VRAM_SUBSYSTEMS: readonly VramSubsystem[] = [
  'targets',
  'terrain',
  'shadows',
  'assets',
  'atmosphere',
  'other',
] as const;

const SUBSYSTEM_INDEX: Readonly<Record<VramSubsystem, number>> = {
  targets: 0,
  terrain: 1,
  shadows: 2,
  assets: 3,
  atmosphere: 4,
  other: 5,
};

/** Shared `@arcward/obs` byte counter name (`mem.gpu.est`). */
export const VRAM_METRIC = memMetric('gpu.est');

/** Default per-tier VRAM ceilings in bytes (`low`: 512 MiB, `high`: 1200 MiB). */
export const VRAM_CEILING_BYTES: Readonly<Record<Quality, number>> = {
  low: 512 * 1024 * 1024,
  high: 1200 * 1024 * 1024,
};

export type VramPressure = 'nominal' | 'elevated' | 'high' | 'critical';

const PRESSURE_RANK: Readonly<Record<VramPressure, number>> = {
  nominal: 0,
  elevated: 1,
  high: 2,
  critical: 3,
};

export interface VramFormatBlock {
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly bytesPerBlock: number;
}

const UNCOMPRESSED_BYTES: Readonly<Record<string, number>> = {
  // 8-bit formats
  r8unorm: 1,
  r8snorm: 1,
  r8uint: 1,
  r8sint: 1,
  stencil8: 1,
  // 16-bit formats
  r16unorm: 2,
  r16snorm: 2,
  r16uint: 2,
  r16sint: 2,
  r16float: 2,
  rg8unorm: 2,
  rg8snorm: 2,
  rg8uint: 2,
  rg8sint: 2,
  depth16unorm: 2,
  // 32-bit formats
  r32uint: 4,
  r32sint: 4,
  r32float: 4,
  rg16unorm: 4,
  rg16snorm: 4,
  rg16uint: 4,
  rg16sint: 4,
  rg16float: 4,
  rgba8unorm: 4,
  'rgba8unorm-srgb': 4,
  rgba8snorm: 4,
  rgba8uint: 4,
  rgba8sint: 4,
  bgra8unorm: 4,
  'bgra8unorm-srgb': 4,
  rgb9e5ufloat: 4,
  rgb10a2uint: 4,
  rgb10a2unorm: 4,
  rg11b10ufloat: 4,
  depth24plus: 4,
  'depth24plus-stencil8': 4,
  depth32float: 4,
  // 64-bit formats
  rg32uint: 8,
  rg32sint: 8,
  rg32float: 8,
  rgba16unorm: 8,
  rgba16snorm: 8,
  rgba16uint: 8,
  rgba16sint: 8,
  rgba16float: 8,
  'depth32float-stencil8': 8,
  // 128-bit formats
  rgba32uint: 16,
  rgba32sint: 16,
  rgba32float: 16,
};

const BLOCK_1X1_1: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 1 };
const BLOCK_1X1_2: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 2 };
const BLOCK_1X1_4: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 4 };
const BLOCK_1X1_8: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 8 };
const BLOCK_1X1_16: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 16 };
const BLOCK_4X4_8: VramFormatBlock = { blockWidth: 4, blockHeight: 4, bytesPerBlock: 8 };
const BLOCK_4X4_16: VramFormatBlock = { blockWidth: 4, blockHeight: 4, bytesPerBlock: 16 };

const ASTC_BLOCKS: Readonly<Record<string, VramFormatBlock>> = {
  '4x4': BLOCK_4X4_16,
  '5x4': { blockWidth: 5, blockHeight: 4, bytesPerBlock: 16 },
  '5x5': { blockWidth: 5, blockHeight: 5, bytesPerBlock: 16 },
  '6x5': { blockWidth: 6, blockHeight: 5, bytesPerBlock: 16 },
  '6x6': { blockWidth: 6, blockHeight: 6, bytesPerBlock: 16 },
  '8x5': { blockWidth: 8, blockHeight: 5, bytesPerBlock: 16 },
  '8x6': { blockWidth: 8, blockHeight: 6, bytesPerBlock: 16 },
  '8x8': { blockWidth: 8, blockHeight: 8, bytesPerBlock: 16 },
  '10x5': { blockWidth: 10, blockHeight: 5, bytesPerBlock: 16 },
  '10x6': { blockWidth: 10, blockHeight: 6, bytesPerBlock: 16 },
  '10x8': { blockWidth: 10, blockHeight: 8, bytesPerBlock: 16 },
  '10x10': { blockWidth: 10, blockHeight: 10, bytesPerBlock: 16 },
  '12x10': { blockWidth: 12, blockHeight: 10, bytesPerBlock: 16 },
  '12x12': { blockWidth: 12, blockHeight: 12, bytesPerBlock: 16 },
};

/** Returns the texel/block footprint for any standard WebGPU texture format. */
export function formatBlockLayout(format: GPUTextureFormat | string): VramFormatBlock {
  if (typeof format !== 'string') return BLOCK_1X1_4;
  const bpp = Object.hasOwn(UNCOMPRESSED_BYTES, format) ? UNCOMPRESSED_BYTES[format] : undefined;
  if (bpp === 1) return BLOCK_1X1_1;
  if (bpp === 2) return BLOCK_1X1_2;
  if (bpp === 4) return BLOCK_1X1_4;
  if (bpp === 8) return BLOCK_1X1_8;
  if (bpp === 16) return BLOCK_1X1_16;

  if (
    format.startsWith('bc1-') ||
    format.startsWith('bc4-') ||
    format.startsWith('etc2-rgb8') ||
    format.startsWith('eac-r11')
  ) {
    return BLOCK_4X4_8;
  }
  if (
    format.startsWith('bc2-') ||
    format.startsWith('bc3-') ||
    format.startsWith('bc5-') ||
    format.startsWith('bc6h-') ||
    format.startsWith('bc7-') ||
    format.startsWith('etc2-rgba8') ||
    format.startsWith('eac-rg11')
  ) {
    return BLOCK_4X4_16;
  }
  if (format.startsWith('astc-')) {
    const rest = format.slice(5);
    const dash = rest.indexOf('-');
    const dim = dash > 0 ? rest.slice(0, dash) : rest;
    return Object.hasOwn(ASTC_BLOCKS, dim) ? (ASTC_BLOCKS[dim] ?? BLOCK_4X4_16) : BLOCK_4X4_16;
  }
  return BLOCK_1X1_4;
}

function positiveInt(raw: unknown, fallback = 1): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

function readExtent3D(size: GPUExtent3D): [number, number, number] {
  if (!size || typeof size !== 'object') {
    return [1, 1, 1];
  }
  if (Array.isArray(size)) {
    return [positiveInt(size[0]), positiveInt(size[1]), positiveInt(size[2])];
  }
  const dict = size as GPUExtent3DDict;
  return [
    positiveInt(dict.width),
    positiveInt(dict.height ?? 1),
    positiveInt(dict.depthOrArrayLayers ?? 1),
  ];
}

function mipExtent(base: number, level: number): number {
  if (level <= 0) return Math.max(1, base);
  if (base <= 0xffff_ffff) {
    if (level >= 32) return 1;
    return Math.max(1, base >>> level);
  }
  if (level >= 53) return 1;
  return Math.max(1, Math.floor(base / 2 ** level));
}

/** Estimates exact GPU VRAM bytes for a WebGPU texture descriptor (including mips, arrays, and MSAA). */
export function estimateTextureBytes(desc: GPUTextureDescriptor): number {
  if (!desc || typeof desc !== 'object' || !desc.size || typeof desc.size !== 'object') {
    return 0;
  }
  const [rawW, rawH, rawD] = readExtent3D(desc.size);
  const dim = desc.dimension ?? '2d';
  const is1D = dim === '1d';
  const is3D = dim === '3d';
  const baseH = is1D ? 1 : rawH;
  const baseD = is1D ? 1 : rawD;
  const maxMips = Math.floor(Math.log2(Math.max(rawW, baseH, is3D ? baseD : 1))) + 1;
  const mips = Math.min(maxMips, positiveInt(desc.mipLevelCount ?? 1));
  const samples = positiveInt(desc.sampleCount ?? 1);
  const block = formatBlockLayout(desc.format);

  let total = 0;
  for (let level = 0; level < mips; level++) {
    const w = mipExtent(rawW, level);
    const h = is1D ? 1 : mipExtent(baseH, level);
    const d = is3D ? mipExtent(baseD, level) : baseD;
    const bx = Math.ceil(w / block.blockWidth);
    const by = Math.ceil(h / block.blockHeight);
    total += bx * by * block.bytesPerBlock * d;
  }
  const result = total * samples;
  return Number.isFinite(result) ? result : 0;
}

/** Estimates exact GPU VRAM bytes for a WebGPU buffer descriptor (4-byte aligned). */
export function estimateBufferBytes(desc: GPUBufferDescriptor): number {
  if (!desc || typeof desc !== 'object') return 0;
  const raw = Number.isFinite(desc.size) && desc.size > 0 ? desc.size : 0;
  const aligned = Math.ceil(raw / 4) * 4;
  return Number.isFinite(aligned) ? aligned : 0;
}

/** Maps a WebGPU resource label to its VRAM accounting subsystem. */
export function classifyVramSubsystem(label: string | undefined): VramSubsystem {
  if (typeof label !== 'string' || !label) return 'other';
  const s = label.toLowerCase();

  if (s.includes('shadow') || s.includes('csm')) return 'shadows';

  if (
    s.includes('hifi') ||
    s.includes('target') ||
    s.includes('scene') ||
    s.includes('tonemap') ||
    s.includes('resolve') ||
    s === 'taa' ||
    s.startsWith('taa.') ||
    s.startsWith('taa-') ||
    s.includes('.taa') ||
    s === 'post' ||
    s.startsWith('post.') ||
    s.startsWith('post-') ||
    s.includes('.post') ||
    s === 'ssr' ||
    s.startsWith('ssr.') ||
    s.startsWith('ssr-') ||
    s.includes('.ssr') ||
    s.includes('reflection') ||
    s.includes('bloom') ||
    s.includes('waterdepth') ||
    s.includes('watersurface') ||
    s.includes('depthcopy') ||
    s.includes('history') ||
    s.includes('motion') ||
    s.includes('prepass')
  ) {
    return 'targets';
  }

  if (
    s.includes('sky') ||
    s.includes('atmo') ||
    s.includes('froxel') ||
    s.includes('cloud') ||
    s.includes('ambient') ||
    s.includes('gtao') ||
    s.includes('probe')
  ) {
    return 'atmosphere';
  }

  if (
    s.includes('surfaces') ||
    s.includes('tree') ||
    s.includes('impostor') ||
    s.includes('gltf') ||
    s.includes('asset') ||
    s.includes('atlas') ||
    s.includes('material') ||
    s.includes('canopy') ||
    s.includes('foliage')
  ) {
    return 'assets';
  }

  if (
    s.includes('terrain') ||
    s.includes('water') ||
    s.includes('groundcover') ||
    s.includes('grass') ||
    s.includes('digging') ||
    s.includes('tile') ||
    s.includes('height') ||
    s.includes('river') ||
    s.includes('waterfall')
  ) {
    return 'terrain';
  }

  return 'other';
}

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
  if (!device || (typeof device !== 'object' && typeof device !== 'function')) {
    throw new TypeError('attachVramTracker requires a GPUDevice');
  }
  const existing = deviceTrackers.get(device);
  if (existing && !existing.detached) return existing;
  const tracker = new VramTracker(device, opts);
  deviceTrackers.set(device, tracker);
  return tracker;
}

/** Returns the `VramTracker` attached to `device`, or `null` if untracked. */
export function vramTrackerFor(device: GPUDevice): VramTracker | null {
  if (!device || (typeof device !== 'object' && typeof device !== 'function')) return null;
  return deviceTrackers.get(device) ?? null;
}

/** Resolves the VRAM ceiling (bytes) for either `Quality` (`'low'|'high'`) or `QualityLevel`. */
export function vramCeilingForQuality(quality: Quality | QualityLevel): number {
  const level: QualityLevel =
    quality === 'laptop' || quality === 'hero'
      ? quality
      : Object.hasOwn(QUALITY_LEVEL_OF, quality)
        ? QUALITY_LEVEL_OF[quality]
        : 'laptop';
  return level === 'hero' ? VRAM_CEILING_BYTES.high : VRAM_CEILING_BYTES.low;
}

export interface VramGuidance {
  pressure: VramPressure;
  ratio: number;
  usedBytes: number;
  ceilingBytes: number;
  /** Cap applied to dynamic internal resolution scale (`[0.60, 1.0]`). */
  internalScaleCap: number;
  /** Suggested multiplier on resident tile pool capacity (`[0.50, 1.0]`). */
  tilePoolScale: number;
  /** Maximum surface texture mip tier (`'2k'` or `'1k'`). */
  surfaceTierCap: '1k' | '2k';
  /** Suggested CSM shadow cascade resolution multiplier (`1.0` or `0.5`). */
  csmResolutionScale: number;
}

export interface VramGovernorOptions {
  readonly tracker: VramTracker;
  /** Initial quality tier (defaults to `'high'`). */
  readonly quality?: Quality | QualityLevel;
  /** Explicit ceiling override in bytes (defaults to `vramCeilingForQuality(quality)`). */
  readonly ceilingBytes?: number;
  /** Sustained low-usage dwell window (ms) required before stepping back down (default 3000 ms). */
  readonly dwellMs?: number;
  /** Optional transition callback fired only when `pressure` changes. */
  readonly onPressureChange?: (guidance: Readonly<VramGuidance>) => void;
  readonly now?: () => number;
}

const ELEVATED_UP = 0.7;
const HIGH_UP = 0.85;
const CRITICAL_UP = 0.95;

const ELEVATED_DOWN = 0.6;
const HIGH_DOWN = 0.75;
const CRITICAL_DOWN = 0.85;

/**
 * Hysteresis-guarded VRAM pressure governor: immediately steps down internal resolution,
 * tile pool capacity, surface mip tier, and CSM resolution when live `mem.gpu.est` climbs
 * toward the tier ceiling, and steps back up only after sustained headroom.
 */
export class VramGovernor {
  readonly #tracker: VramTracker;
  readonly #ceilingOverride: number | undefined;
  readonly #dwellMs: number;
  readonly #onPressureChange: ((guidance: Readonly<VramGuidance>) => void) | undefined;
  readonly #now: () => number;

  #quality: Quality | QualityLevel;
  #pressure: VramPressure = 'nominal';
  #recoverySinceMs = Number.NEGATIVE_INFINITY;

  readonly #guidance: VramGuidance = {
    pressure: 'nominal',
    ratio: 0,
    usedBytes: 0,
    ceilingBytes: VRAM_CEILING_BYTES.high,
    internalScaleCap: 1,
    tilePoolScale: 1,
    surfaceTierCap: '2k',
    csmResolutionScale: 1,
  };

  constructor(opts: VramGovernorOptions) {
    this.#tracker = opts.tracker;
    this.#quality = opts.quality ?? 'high';
    this.#ceilingOverride =
      opts.ceilingBytes !== undefined && Number.isFinite(opts.ceilingBytes) && opts.ceilingBytes > 0
        ? opts.ceilingBytes
        : undefined;
    this.#dwellMs =
      opts.dwellMs !== undefined && Number.isFinite(opts.dwellMs)
        ? Math.max(0, opts.dwellMs)
        : 3000;
    this.#onPressureChange = opts.onPressureChange;
    this.#now = opts.now ?? (() => performance.now());
    this.#guidance.ceilingBytes = this.ceilingBytes;
  }

  get pressure(): VramPressure {
    return this.#pressure;
  }

  get ceilingBytes(): number {
    if (this.#ceilingOverride !== undefined && this.#ceilingOverride > 0) {
      return this.#ceilingOverride;
    }
    return vramCeilingForQuality(this.#quality);
  }

  setQuality(quality: Quality | QualityLevel): void {
    if (quality === 'laptop' || quality === 'hero' || Object.hasOwn(QUALITY_LEVEL_OF, quality)) {
      this.#quality = quality;
    }
  }

  /** Evaluates current VRAM pressure and updates the reused `VramGuidance` object with zero allocations. */
  evaluate(
    nowMs: number = this.#now(),
    quality: Quality | QualityLevel = this.#quality,
  ): Readonly<VramGuidance> {
    if (quality === 'laptop' || quality === 'hero' || Object.hasOwn(QUALITY_LEVEL_OF, quality)) {
      this.#quality = quality;
    }
    const ceiling = this.ceilingBytes;
    const rawUsed = this.#tracker.totalBytes;
    const used = Number.isFinite(rawUsed) && rawUsed > 0 ? rawUsed : 0;
    const ratio = ceiling > 0 ? used / ceiling : 0;

    const prev = this.#pressure;
    const targetUp = pressureForRatioUp(ratio);
    let next = prev;

    if (PRESSURE_RANK[targetUp] > PRESSURE_RANK[prev]) {
      // Escalate immediately to avert silent OOM device loss.
      next = targetUp;
      this.#recoverySinceMs = Number.NEGATIVE_INFINITY;
    } else if (prev !== 'nominal') {
      const belowRecovery =
        (prev === 'critical' && ratio < CRITICAL_DOWN) ||
        (prev === 'high' && ratio < HIGH_DOWN) ||
        (prev === 'elevated' && ratio < ELEVATED_DOWN);
      if (belowRecovery && Number.isFinite(nowMs)) {
        if (!Number.isFinite(this.#recoverySinceMs) || nowMs < this.#recoverySinceMs) {
          this.#recoverySinceMs = nowMs;
        }
        if (nowMs - this.#recoverySinceMs >= this.#dwellMs) {
          next = stepDownPressure(prev);
          this.#recoverySinceMs = Number.NEGATIVE_INFINITY;
        }
      } else if (!belowRecovery) {
        this.#recoverySinceMs = Number.NEGATIVE_INFINITY;
      }
    }

    this.#pressure = next;
    const isLow =
      quality === 'low' ||
      quality === 'laptop' ||
      (quality !== 'hero' &&
        (!Object.hasOwn(QUALITY_LEVEL_OF, quality) || QUALITY_LEVEL_OF[quality] === 'laptop'));

    const g = this.#guidance;
    g.pressure = next;
    g.ratio = ratio;
    g.usedBytes = used;
    g.ceilingBytes = ceiling;
    if (next === 'critical') {
      g.internalScaleCap = 0.6;
      g.tilePoolScale = 0.5;
      g.surfaceTierCap = '1k';
      g.csmResolutionScale = 0.5;
    } else if (next === 'high') {
      g.internalScaleCap = 0.72;
      g.tilePoolScale = 0.65;
      g.surfaceTierCap = '1k';
      g.csmResolutionScale = 0.5;
    } else if (next === 'elevated') {
      g.internalScaleCap = 0.85;
      g.tilePoolScale = 0.8;
      g.surfaceTierCap = isLow ? '1k' : '2k';
      g.csmResolutionScale = 1.0;
    } else {
      g.internalScaleCap = 1.0;
      g.tilePoolScale = 1.0;
      g.surfaceTierCap = isLow ? '1k' : '2k';
      g.csmResolutionScale = 1.0;
    }

    if (next !== prev) {
      obs.event('gpu.vram.pressure', {
        from: prev,
        to: next,
        usedBytes: Math.round(used),
        ceilingBytes: Math.round(ceiling),
        ratio: Math.round(ratio * 1000) / 1000,
        internalScaleCap: g.internalScaleCap,
      });
      this.#onPressureChange?.(g);
    }
    return g;
  }

  /**
   * Produces a zero-allocation `FrameHooks` wrapper that reports `mem.gpu.est` on cadence
   * and clamps `internalScale` whenever VRAM pressure rises.
   */
  wrapFrameHooks(base?: FrameHooks | null): FrameHooks {
    const tracker = this.#tracker;
    const nowFn = this.#now;
    const hooks: FrameHooks = {
      internalScale: (quality, rafDeltaMs) => {
        const now = nowFn();
        tracker.maybeReport(now);
        const guidance = this.evaluate(now, quality);
        const requested = base?.internalScale ? base.internalScale(quality, rafDeltaMs) : 1;
        return Number.isFinite(requested)
          ? Math.min(requested, guidance.internalScaleCap)
          : guidance.internalScaleCap;
      },
    };
    if (base?.jitter) hooks.jitter = base.jitter;
    if (base?.gpuSample) hooks.gpuSample = base.gpuSample;
    return hooks;
  }
}

function pressureForRatioUp(ratio: number): VramPressure {
  if (ratio >= CRITICAL_UP) return 'critical';
  if (ratio >= HIGH_UP) return 'high';
  if (ratio >= ELEVATED_UP) return 'elevated';
  return 'nominal';
}

function stepDownPressure(p: VramPressure): VramPressure {
  if (p === 'critical') return 'high';
  if (p === 'high') return 'elevated';
  return 'nominal';
}
