import type { RepairSet, RingFault } from './ring-faults.ts';
import type { RingSpec } from './ring-spec.ts';

/** How lit a place is (09 in the plan). Local frame: x = +s (spin), y = +u (across), z = up (toward the axis). */
export interface LightSample {
  sunDirLocal: [number, number, number];
  /** 0 = star fully hidden, 1 = fully visible; partial during plate eclipses. */
  sunVisible: number;
  /** Diffuse sky light, 0..1. */
  skyLight: number;
}

/**
 * Optional fault and repair state accepted wherever light is evaluated (design 55, idea G5).
 * Absent `repairs` and an empty `RepairSet` are equivalent; absent `faults` (or all faults
 * repaired) means exactly today's light behaviour.
 */
export interface LightFaultOptions {
  /** Deterministic faults on the ring. Absent or empty means no active faults. */
  readonly faults?: readonly RingFault[];
  /** Compact set of repaired fault ids. Absent or empty means none repaired. */
  readonly repairs?: RepairSet;
}

/**
 * Structured input for evaluating light at a ring point and time, with optional faults/repairs.
 * Strictly additive: existing positional light callers remain unchanged.
 */
export interface LightEvalInput extends LightFaultOptions {
  readonly spec: RingSpec;
  /** Absolute distance along the ring in metres (`absS`). */
  readonly absS: number;
  /** Distance across the ring from the centre line in metres. */
  readonly u: number;
  /** Ring time in seconds. */
  readonly timeS: number;
}

/**
 * Structured input for packing frame-level light uniforms, with optional faults/repairs.
 * Strictly additive: existing positional callers remain unchanged.
 */
export interface LightUniformsInput extends LightFaultOptions {
  readonly spec: RingSpec;
  /** Ring time in seconds. */
  readonly timeS: number;
}
