// Lock-free SharedArrayBuffer transport for `UnifiedMixerProcessor`:
// 1. Cache-line-aligned parameter seqlock (ARM64 release-acquire `Atomics.add` / `Atomics.or`,
//    signed int32 wraparound skipping `0` so `seq === 0` always distinguishes virgin memory).
// 2. Lock-free SPSC (single-producer single-consumer) trigger ring-buffer (`64` slots × `6` f32s)
//    allowing main-thread cue triggers with zero `postMessage` allocations on COOP/COEP hosts.
import {
  cueVoiceCodeToKind,
  cueVoiceKindToCode,
  sanitizeUnifiedMixerParams,
  sanitizeUnifiedVoiceTriggerInto,
  type UnifiedMixerParams,
  type UnifiedVoiceTrigger,
} from './types.ts';

/** Int32 index of the even/odd seqlock sequence counter. */
export const UNIFIED_SEQ_INDEX = 0;

// Parameter float32 slots (indices 1..15, within the first 64-byte cache line).
const P_MASTER_GAIN = 1;
const P_WIND_STRENGTH = 2;
const P_WIND_GAIN = 3;
const P_AMBIENT_GAIN = 4;
const P_WATER_PROXIMITY = 5;
const P_WATER_FLOW = 6;
const P_WATER_PAN = 7;
const P_WATER_GAIN = 8;
const P_AIR_DENSITY = 9;
const P_AIR_THICKNESS_M = 10;
const P_HEIGHT_M = 11;
const P_SHELTER = 12;
const P_SUBMERGED = 13;
const P_DUCK = 14;
const P_MONO = 15;

// Separate second 64-byte cache line for SPSC ring-buffer head/tail counters (avoid false sharing).
export const UNIFIED_RING_WRITE_INDEX = 16;
export const UNIFIED_RING_READ_INDEX = 24;
export const UNIFIED_RING_DROPPED_INDEX = 25;

/** Power-of-two capacity of the SPSC trigger ring-buffer. */
export const UNIFIED_TRIGGER_RING_CAPACITY = 64;
const RING_MASK = UNIFIED_TRIGGER_RING_CAPACITY - 1;
const TRIGGER_FLOATS = 6;
/** Float32 base index where the trigger ring-buffer begins (byte offset 128). */
const TRIGGER_DATA_F32_BASE = 32;

/** Total cache-line-aligned byte length of the unified SAB (`128 + 64 * 24 = 1664`, padded to `1792`). */
export const UNIFIED_SHARED_BYTES = 1792;

export interface UnifiedSharedViews {
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
  readonly isShared: boolean;
}

export type UnifiedSeqlockReadResult = 'ok' | 'empty' | 'torn';

/** Returns `true` when `SharedArrayBuffer` can safely back cross-thread lock-free transport. */
export function canUseUnifiedSharedBuffer(): boolean {
  if (typeof SharedArrayBuffer === 'undefined') return false;
  if (typeof globalThis.crossOriginIsolated === 'boolean') {
    return globalThis.crossOriginIsolated;
  }
  return true;
}

/** Allocates a fresh cache-line-aligned `SharedArrayBuffer` (or `ArrayBuffer` fallback). */
export function createUnifiedSharedBuffer(
  preferShared = canUseUnifiedSharedBuffer(),
): SharedArrayBuffer | ArrayBuffer {
  if (preferShared && typeof SharedArrayBuffer !== 'undefined') {
    return new SharedArrayBuffer(UNIFIED_SHARED_BYTES);
  }
  return new ArrayBuffer(UNIFIED_SHARED_BYTES);
}

/** Wraps a validated buffer in typed `Int32Array` / `Float32Array` views (`null` if undersized). */
export function unifiedSharedViews(
  buffer: SharedArrayBuffer | ArrayBuffer | null | undefined,
): UnifiedSharedViews | null {
  if (
    !buffer ||
    typeof buffer.byteLength !== 'number' ||
    buffer.byteLength < UNIFIED_SHARED_BYTES
  ) {
    return null;
  }
  const isShared = typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer;
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
    isShared,
  };
}

/** Reads the raw seqlock sequence word (even non-zero = published, odd = write in progress). */
export function readUnifiedSeqlockSeq(views: UnifiedSharedViews): number {
  return views.isShared
    ? Atomics.load(views.i32, UNIFIED_SEQ_INDEX)
    : (views.i32[UNIFIED_SEQ_INDEX] ?? 0);
}

/** Publishes sanitized `params` into `views` under a lock-free release-acquire seqlock fence. */
export function writeUnifiedParams(
  views: UnifiedSharedViews,
  params: Readonly<Partial<UnifiedMixerParams>>,
  base?: UnifiedMixerParams,
): void {
  const safe = sanitizeUnifiedMixerParams(params, base);
  const { i32, f32, isShared } = views;

  let prevEven = 0;
  if (isShared) {
    prevEven = Atomics.add(i32, UNIFIED_SEQ_INDEX, 1); // odd: write in progress
  } else {
    prevEven = i32[UNIFIED_SEQ_INDEX] ?? 0;
    i32[UNIFIED_SEQ_INDEX] = (prevEven + 1) | 0;
  }

  f32[P_MASTER_GAIN] = safe.masterGain;
  f32[P_WIND_STRENGTH] = safe.windStrength;
  f32[P_WIND_GAIN] = safe.windGain;
  f32[P_AMBIENT_GAIN] = safe.ambientGain;
  f32[P_WATER_PROXIMITY] = safe.waterProximity;
  f32[P_WATER_FLOW] = safe.waterFlow;
  f32[P_WATER_PAN] = safe.waterPan;
  f32[P_WATER_GAIN] = safe.waterGain;
  f32[P_AIR_DENSITY] = safe.airDensity;
  f32[P_AIR_THICKNESS_M] = safe.airThicknessM;
  f32[P_HEIGHT_M] = safe.heightM;
  f32[P_SHELTER] = safe.shelter;
  f32[P_SUBMERGED] = safe.submerged;
  f32[P_DUCK] = safe.duck;
  f32[P_MONO] = safe.mono ? 1 : 0;

  // Single atomic jump -1 -> +2 when prevEven === -2 so seq never transiently reads 0.
  const finishDelta = prevEven === -2 ? 3 : 1;
  if (isShared) {
    Atomics.add(i32, UNIFIED_SEQ_INDEX, finishDelta);
  } else {
    i32[UNIFIED_SEQ_INDEX] = ((i32[UNIFIED_SEQ_INDEX] ?? 0) + finishDelta) | 0;
  }
}

/**
 * Allocation-free seqlock read into `out`. Retries up to `maxAttempts` times on contention;
 * leaves `out` untouched on `'empty'` (virgin `seq === 0`) or `'torn'` (writer contended).
 */
export function readUnifiedParamsInto(
  views: UnifiedSharedViews,
  out: UnifiedMixerParams,
  maxAttempts = 3,
  seqOut?: Int32Array,
): UnifiedSeqlockReadResult {
  const { i32, f32, isShared } = views;
  let sawContention = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const before = isShared ? Atomics.load(i32, UNIFIED_SEQ_INDEX) : (i32[UNIFIED_SEQ_INDEX] ?? 0);
    if (before === 0) return 'empty';
    if ((before & 1) !== 0) {
      sawContention = true;
      continue;
    }

    const masterGain = f32[P_MASTER_GAIN] ?? 0.85;
    const windStrength = f32[P_WIND_STRENGTH] ?? 0.2;
    const windGain = f32[P_WIND_GAIN] ?? 0.7;
    const ambientGain = f32[P_AMBIENT_GAIN] ?? 0.45;
    const waterProximity = f32[P_WATER_PROXIMITY] ?? 0;
    const waterFlow = f32[P_WATER_FLOW] ?? 0.25;
    const waterPan = f32[P_WATER_PAN] ?? 0;
    const waterGain = f32[P_WATER_GAIN] ?? 0.75;
    const airDensity = f32[P_AIR_DENSITY] ?? 1;
    const airThicknessM = f32[P_AIR_THICKNESS_M] ?? 12_000;
    const heightM = f32[P_HEIGHT_M] ?? 0;
    const shelter = f32[P_SHELTER] ?? 0;
    const submerged = f32[P_SUBMERGED] ?? 0;
    const duck = f32[P_DUCK] ?? 0;
    const monoFlag = f32[P_MONO] ?? 0;

    // Release-acquire RMW fence (`Atomics.or(..., 0)`) prevents ARM64 load reordering past the check.
    const after = isShared ? Atomics.or(i32, UNIFIED_SEQ_INDEX, 0) : (i32[UNIFIED_SEQ_INDEX] ?? 0);
    if (after !== before) {
      sawContention = true;
      continue;
    }

    out.masterGain = Number.isFinite(masterGain)
      ? Math.max(0, Math.min(2, masterGain))
      : out.masterGain;
    out.windStrength = Number.isFinite(windStrength)
      ? Math.max(0, Math.min(1, windStrength))
      : out.windStrength;
    out.windGain = Number.isFinite(windGain) ? Math.max(0, Math.min(2, windGain)) : out.windGain;
    out.ambientGain = Number.isFinite(ambientGain)
      ? Math.max(0, Math.min(2, ambientGain))
      : out.ambientGain;
    out.waterProximity = Number.isFinite(waterProximity)
      ? Math.max(0, Math.min(1, waterProximity))
      : out.waterProximity;
    out.waterFlow = Number.isFinite(waterFlow)
      ? Math.max(0, Math.min(1, waterFlow))
      : out.waterFlow;
    out.waterPan = Number.isFinite(waterPan) ? Math.max(-1, Math.min(1, waterPan)) : out.waterPan;
    out.waterGain = Number.isFinite(waterGain)
      ? Math.max(0, Math.min(2, waterGain))
      : out.waterGain;
    out.airDensity = Number.isFinite(airDensity)
      ? Math.max(0, Math.min(4, airDensity))
      : out.airDensity;
    out.airThicknessM = Number.isFinite(airThicknessM)
      ? Math.max(0, Math.min(500_000, airThicknessM))
      : out.airThicknessM;
    out.heightM = Number.isFinite(heightM)
      ? Math.max(-50_000, Math.min(1_000_000, heightM))
      : out.heightM;
    out.shelter = Number.isFinite(shelter) ? Math.max(0, Math.min(1, shelter)) : out.shelter;
    out.submerged = Number.isFinite(submerged)
      ? Math.max(0, Math.min(1, submerged))
      : out.submerged;
    out.duck = Number.isFinite(duck) ? Math.max(0, Math.min(1, duck)) : out.duck;
    out.mono = monoFlag >= 0.5;
    if (seqOut && seqOut.length > 0) seqOut[0] = before;
    return 'ok';
  }

  return sawContention ? 'torn' : 'empty';
}

/**
 * Lock-free SPSC producer push onto the trigger ring-buffer.
 * Returns `false` (and increments the ring drop counter) when the ring is full (`64` unread).
 */
export function pushUnifiedTrigger(
  views: UnifiedSharedViews,
  trigger: Readonly<Partial<UnifiedVoiceTrigger>>,
  scratch: UnifiedVoiceTrigger,
): boolean {
  const { i32, f32, isShared } = views;
  const write = isShared
    ? Atomics.load(i32, UNIFIED_RING_WRITE_INDEX)
    : (i32[UNIFIED_RING_WRITE_INDEX] ?? 0);
  const read = isShared
    ? Atomics.load(i32, UNIFIED_RING_READ_INDEX)
    : (i32[UNIFIED_RING_READ_INDEX] ?? 0);

  if (((write - read) | 0) >= UNIFIED_TRIGGER_RING_CAPACITY) {
    if (isShared) {
      Atomics.add(i32, UNIFIED_RING_DROPPED_INDEX, 1);
    } else {
      i32[UNIFIED_RING_DROPPED_INDEX] = ((i32[UNIFIED_RING_DROPPED_INDEX] ?? 0) + 1) | 0;
    }
    return false;
  }

  const safe = sanitizeUnifiedVoiceTriggerInto(trigger, scratch);
  const base = TRIGGER_DATA_F32_BASE + (write & RING_MASK) * TRIGGER_FLOATS;
  f32[base] = cueVoiceKindToCode(safe.kind);
  f32[base + 1] = safe.freqHz;
  f32[base + 2] = safe.gain;
  f32[base + 3] = safe.pan;
  f32[base + 4] = safe.decayS;
  f32[base + 5] = safe.priority;

  const nextWrite = (write + 1) | 0;
  if (isShared) {
    Atomics.store(i32, UNIFIED_RING_WRITE_INDEX, nextWrite);
  } else {
    i32[UNIFIED_RING_WRITE_INDEX] = nextWrite;
  }
  return true;
}

/**
 * Lock-free SPSC consumer drain executed on the audio thread (`0` heap allocations).
 * Returns the number of triggers drained into `onTrigger`.
 */
export function drainUnifiedTriggers(
  views: UnifiedSharedViews,
  scratch: UnifiedVoiceTrigger,
  onTrigger: (trigger: UnifiedVoiceTrigger) => void,
  maxDrain = UNIFIED_TRIGGER_RING_CAPACITY,
): number {
  const { i32, f32, isShared } = views;
  let read = isShared
    ? Atomics.load(i32, UNIFIED_RING_READ_INDEX)
    : (i32[UNIFIED_RING_READ_INDEX] ?? 0);
  const write = isShared
    ? Atomics.load(i32, UNIFIED_RING_WRITE_INDEX)
    : (i32[UNIFIED_RING_WRITE_INDEX] ?? 0);

  let available = (write - read) | 0;
  if (available <= 0) return 0;
  if (available > UNIFIED_TRIGGER_RING_CAPACITY) {
    // Recover defensively if external memory corruption ever advanced head past capacity.
    read = (write - UNIFIED_TRIGGER_RING_CAPACITY) | 0;
    available = UNIFIED_TRIGGER_RING_CAPACITY;
  }
  const limit = Math.min(available, maxDrain);

  for (let i = 0; i < limit; i++) {
    const base = TRIGGER_DATA_F32_BASE + (read & RING_MASK) * TRIGGER_FLOATS;
    scratch.kind = cueVoiceCodeToKind(f32[base] ?? 0);
    const freqHz = f32[base + 1] ?? 440;
    const gain = f32[base + 2] ?? 0.5;
    const pan = f32[base + 3] ?? 0;
    const decayS = f32[base + 4] ?? 0.8;
    const priority = f32[base + 5] ?? 5;

    scratch.freqHz = Number.isFinite(freqHz) ? Math.max(40, Math.min(8_000, freqHz)) : 440;
    scratch.gain = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 0.5;
    scratch.pan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    scratch.decayS = Number.isFinite(decayS) ? Math.max(0.03, Math.min(6.0, decayS)) : 0.8;
    scratch.priority = Number.isFinite(priority) ? Math.max(0, Math.min(10, priority)) : 5;

    read = (read + 1) | 0;
    onTrigger(scratch);
  }

  if (isShared) {
    Atomics.store(i32, UNIFIED_RING_READ_INDEX, read);
  } else {
    i32[UNIFIED_RING_READ_INDEX] = read;
  }
  return limit;
}

/** Reads the cumulative count of triggers dropped due to SPSC ring saturation. */
export function readUnifiedDroppedTriggers(views: UnifiedSharedViews): number {
  const raw = views.isShared
    ? Atomics.load(views.i32, UNIFIED_RING_DROPPED_INDEX)
    : (views.i32[UNIFIED_RING_DROPPED_INDEX] ?? 0);
  return Math.max(raw, 0);
}
