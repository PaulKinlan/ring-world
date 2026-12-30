import {
  FRAME_INTERVAL_METRIC,
  isQualityPreset,
  type ObsRecord,
  QUALITY_LEVEL_OF,
  QUALITY_PRESET_BASE,
  type Quality,
  type QualityPreset,
  stepDownQualityPreset,
  stepUpQualityPreset,
} from '@arcward/core';
import type { WebGpuAdapterProbeInfo } from '../quality.ts';
import { LEARNED_KEY, learnedStart, type QualityPresetStorageLike } from './storage.ts';

/** Render-worker event emitted when `DynamicResolution` steps internal scale (#4573). */
export const RENDER_DYNRES_EVENT = 'render.dynres';
/**
 * Render-worker event emitted when `DynamicResolution` reaches its `min` scale floor and remains
 * over budget across consecutive decisions (#4573).
 */
export const RENDER_TIER_HEAVY_EVENT = 'render.tier-heavy';

export interface TierHeavySignal {
  readonly tier: string;
  readonly scale: number;
  readonly gpuMs: number;
  readonly statMs: number;
  readonly budgetMs: number;
  readonly usesGpuTime: boolean;
  readonly streak: number;
}

function ownRecordField(obj: object, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/**
 * Validates and extracts a `render.tier-heavy` event from an incoming `ObsRecord` emitted by the
 * render worker. Returns `undefined` for unrelated or malformed records.
 */
export function parseTierHeavyRecord(record: unknown): TierHeavySignal | undefined {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return undefined;
  if (
    ownRecordField(record, 'k') !== 'event' ||
    ownRecordField(record, 'n') !== RENDER_TIER_HEAVY_EVENT ||
    ownRecordField(record, 'th') !== 'render'
  ) {
    return undefined;
  }
  const d = ownRecordField(record, 'd');
  if (!d || typeof d !== 'object' || Array.isArray(d)) return undefined;
  const tier = ownRecordField(d, 'tier');
  const scale = ownRecordField(d, 'scale');
  const gpuMs = ownRecordField(d, 'gpuMs');
  const statMs = ownRecordField(d, 'statMs');
  const budgetMs = ownRecordField(d, 'budgetMs');
  const usesGpuTime = ownRecordField(d, 'usesGpuTime');
  const streak = ownRecordField(d, 'streak');
  if (
    typeof tier !== 'string' ||
    tier.length === 0 ||
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    !(scale > 0) ||
    typeof gpuMs !== 'number' ||
    !Number.isFinite(gpuMs) ||
    gpuMs < 0 ||
    typeof statMs !== 'number' ||
    !Number.isFinite(statMs) ||
    statMs < 0 ||
    typeof budgetMs !== 'number' ||
    !Number.isFinite(budgetMs) ||
    !(budgetMs > 0) ||
    typeof usesGpuTime !== 'boolean' ||
    typeof streak !== 'number' ||
    !Number.isFinite(streak) ||
    streak < 1
  ) {
    return undefined;
  }
  return {
    tier,
    scale,
    gpuMs,
    statMs,
    budgetMs,
    usesGpuTime,
    streak: Math.round(streak),
  };
}

/**
 * True when a device running on `low` quality has exhausted `DynamicResolution` at the `low` /
 * `laptop` floor and should engage the backing DPR resolution governor (#4573).
 */
export function shouldEngageLowTierGovernor(
  quality: Quality,
  signal: TierHeavySignal | undefined,
): boolean {
  if (quality !== 'low' || !signal) return false;
  return signal.tier === 'low' || signal.tier === 'laptop';
}

/** Safely probes `GPU.requestAdapter()` metadata for smart GPU tier refinement (`null` when unavailable). */
export async function probeWebGpuAdapterInfo(
  gpu?: Pick<GPU, 'requestAdapter'> | null,
): Promise<WebGpuAdapterProbeInfo | null> {
  try {
    const target =
      gpu === undefined
        ? (globalThis.navigator as { gpu?: Pick<GPU, 'requestAdapter'> } | undefined)?.gpu
        : gpu;
    if (!target || typeof target.requestAdapter !== 'function') return null;
    const adapter = await target.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const info = (adapter as { info?: WebGpuAdapterProbeInfo; isFallbackAdapter?: boolean }).info;
    const isFallbackAdapter =
      info?.isFallbackAdapter === true ||
      (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter === true;
    return {
      ...(typeof info?.vendor === 'string' && info.vendor ? { vendor: info.vendor } : {}),
      ...(typeof info?.architecture === 'string' && info.architecture
        ? { architecture: info.architecture }
        : {}),
      ...(typeof info?.description === 'string' && info.description
        ? { description: info.description }
        : {}),
      ...(isFallbackAdapter ? { isFallbackAdapter: true } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Returns the next lighter `QualityPreset` (`ultra -> high -> medium -> low`) when `signal`
 * confirms `DynamicResolution` is saturated at the floor of `preset`, or `null` at `'low'`.
 */
export function shouldStepDownPresetOnTierHeavy(
  preset: QualityPreset,
  signal: TierHeavySignal | undefined,
): QualityPreset | null {
  if (!isQualityPreset(preset) || !signal) return null;
  const next = stepDownQualityPreset(preset);
  if (next === null) return null;
  const expectedBaseLevel = QUALITY_LEVEL_OF[QUALITY_PRESET_BASE[preset]];
  if (
    signal.tier !== preset &&
    signal.tier !== expectedBaseLevel &&
    signal.tier !== QUALITY_PRESET_BASE[preset]
  ) {
    return null;
  }
  return signal.usesGpuTime && signal.gpuMs > 2 * signal.budgetMs
    ? (stepDownQualityPreset(next) ?? next)
    : next;
}

/** Render windows (5 s each) a level must hold without an overload report before the next try. */
export const TRIAL_WINDOWS = 5;
/** Windows with fewer frames are a pause (hidden tab, stalled loop), not a measure. */
const TRIAL_MIN_FRAMES = 10;

/** A Low output snapshot survives the governor being disarmed during a Medium try. */
interface GovernedOutput {
  readonly dpr: number;
  restore(dpr: number): void;
}
const governedOutput = new WeakMap<object, GovernedOutput>();

export function setGovernedOutput(app: object, output: GovernedOutput | undefined): void {
  if (output === undefined) governedOutput.delete(app);
  else governedOutput.set(app, output);
}

function writeLearned(
  preset: QualityPreset,
  dpr: number | undefined,
  at: number,
  storage?: QualityPresetStorageLike | null,
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem?.(LEARNED_KEY, JSON.stringify({ preset, dpr, at }));
  } catch {
    // Storage can be blocked or full.
  }
}

/** Updates the output DPR of a remembered Low start. Its age is kept, so it still expires. */
export function updateLearnedDpr(
  dpr: number,
  storage?: QualityPresetStorageLike | null,
  choseLow = false,
): void {
  const learned = learnedStart(storage);
  if (learned?.preset === 'low') writeLearned('low', dpr, learned.at, storage);
  else if (choseLow) writeLearned('low', dpr, Date.now(), storage);
}

/**
 * Tells a machine that needs a lower level from one that had a brief overload. Once a downshift
 * has held, each level is tried again, one step at a time, up to where the machine started. An
 * overload during a try puts the lower level back and remembers it for the next visit; a try that
 * holds is kept and nothing is remembered. Trying ends at the first failure, so a visit has at
 * most one failed try.
 */
export function createQualityTrial(
  app: object,
  storage?: QualityPresetStorageLike | null,
  recoveryTarget?: QualityPreset,
) {
  let start = recoveryTarget;
  let trying:
    | { readonly from: QualityPreset; readonly output: GovernedOutput | undefined }
    | undefined;
  let held = 0;
  let done = false;
  return {
    /** The level to go to for an overload report, given the one the step-down rule picked. */
    overloaded(current: QualityPreset, next: QualityPreset): QualityPreset {
      held = 0;
      if (done) return next;
      if (trying) {
        const { from, output } = trying;
        trying = undefined;
        done = true;
        // setQualityPreset sends the new size before notifying quality listeners.
        output?.restore(output.dpr);
        writeLearned(from, output?.dpr, Date.now(), storage);
        return from;
      }
      start ??= current;
      return next;
    },
    /** The next level to try, once `current` has held for `TRIAL_WINDOWS` render windows. */
    observe(record: ObsRecord, current: QualityPreset): QualityPreset | undefined {
      if (done || start === undefined) return undefined;
      if (record?.k !== 'hist' || record.n !== FRAME_INTERVAL_METRIC || record.th !== 'render') {
        return undefined;
      }
      if (!(record.count >= TRIAL_MIN_FRAMES) || ++held < TRIAL_WINDOWS) return undefined;
      held = 0;
      const up = current === start ? null : stepUpQualityPreset(current);
      if (up === null) {
        done = true;
        return undefined;
      }
      trying = { from: current, output: current === 'low' ? governedOutput.get(app) : undefined };
      return up;
    },
  };
}
