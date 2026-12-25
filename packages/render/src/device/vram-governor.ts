// Hysteresis-guarded GPU VRAM pressure governor (#190, mem.gpu.est).
import { QUALITY_LEVEL_OF, type Quality, type QualityLevel } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { FrameHooks } from '../frame/hifi-hooks.ts';
import { VRAM_CEILING_BYTES, type VramPressure } from './vram-estimate.ts';
import type { VramTracker } from './vram-tracker.ts';

const PRESSURE_RANK: Readonly<Record<VramPressure, number>> = {
  nominal: 0,
  elevated: 1,
  high: 2,
  critical: 3,
};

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
    this.#quality = quality;
  }

  /** Evaluates current VRAM pressure and updates the reused `VramGuidance` object with zero allocations. */
  evaluate(
    nowMs: number = this.#now(),
    quality: Quality | QualityLevel = this.#quality,
  ): Readonly<VramGuidance> {
    this.#quality = quality;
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
    if (base?.recordSize) hooks.recordSize = base.recordSize;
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
