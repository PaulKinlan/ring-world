// Types and constants for `?flags=topopolis-sim` (`order: 54`), coupling frame-sliced
// multi-segment topopolis macro dynamics, EcologyGrid stress, and 96-slot SoA local entities.
import type { TopopolisBiosphereState, TopopolisBiosphereSummary } from '@arcward/worldgen';

export const TOPOPOLIS_SIM_FLAG = 'topopolis-sim';
export const TOPOPOLIS_SIM_ORDER = 54;
export const TOPOPOLIS_SIM_MAX_LOCAL_ENTITIES = 96;
export const TOPOPOLIS_SIM_LOCAL_RADIUS_M = 600;

export const TOPOPOLIS_LOCAL_ENTITY_KINDS = [
  'amphibious-cohort',
  'catamaran',
  'paddle-barge',
  'apex-predator',
  'enforcement-patrol',
  'maintenance-drone',
  'landmark-node',
] as const;

export type TopopolisLocalEntityKind = (typeof TOPOPOLIS_LOCAL_ENTITY_KINDS)[number];

/** Zero-allocation fixed-capacity 96-slot SoA local entity buffer within 600 m of view. */
export interface TopopolisLocalEntityBuffer {
  readonly capacity: number;
  count: number;
  originAbsSM: number;
  originUM: number;
  readonly kind: Uint8Array;
  readonly lane: Int8Array;
  readonly active: Uint8Array;
  readonly isNightActive: Uint8Array;
  readonly sM: Float64Array;
  readonly uM: Float32Array;
  readonly speedMS: Float32Array;
  readonly headingRad: Float32Array;
  readonly thermalLoad: Float32Array;
}

export interface TopopolisSimSnapshot {
  readonly active: boolean;
  readonly generatorId: string;
  readonly summary: TopopolisBiosphereSummary;
  readonly state: TopopolisBiosphereState;
  readonly localCount: number;
  readonly pendingMacroSteps: number;
  readonly ecologyCoupledDrops: number;
}
