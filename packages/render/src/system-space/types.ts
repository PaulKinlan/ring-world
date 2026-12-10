// Types and GPU uniform layout for whole-ring system-space reveal (`?flags=system-space`, #1394, M6).
import { PASS_ORDER, type RingPos } from '@arcward/core';

/** Feature flag gating outside-the-ring system-space rendering (`?flags=system-space`). */
export const SYSTEM_SPACE_FLAG = 'system-space';

/**
 * Coalesces inside `[PASS_ORDER.water, PASS_ORDER.resolve)` right after `clouds` (310)
 * so deep-space whole-ring visuals compose cleanly into HDR scene targets before TAA & tone mapping.
 */
export const SYSTEM_SPACE_PASS_ORDER = PASS_ORDER.clouds + 25; // 335

/** `17 * vec4<f32>` = `68` floats = `272` bytes packed uniform buffer for star-centered view. */
export const SYSTEM_SPACE_UNIFORM_FLOATS = 68;
export const SYSTEM_SPACE_UNIFORM_BYTES = SYSTEM_SPACE_UNIFORM_FLOATS * 4;

/** Maximum Builders' Gate beacons rendered around the system ring. */
export const MAX_SYSTEM_GATE_BEACONS = 4;

/** Habitat exterior rendering geometry class selected from `RingSpec`. */
export type SystemSpaceHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

/** Pure Float64 surface-to-space launch crossfade envelope returned by `computeSystemSpaceTransition`. */
export interface SystemSpaceTransitionState {
  readonly active: boolean;
  readonly blendAlpha: number;
  readonly altitudeFrac: number;
  readonly mode: SystemSpaceHabitatMode;
}

/** Snapshot consumed by `SystemSpacePass.setSystemState(...)` (compatible with `sim-system-space`). */
export interface SystemSpaceSnapshot {
  readonly active: boolean;
  /** Optional smooth alpha crossfade `[0, 1]` during ascent above rim walls (default `1`). */
  readonly blendAlpha?: number;
  /** Explicit heliocentric star-centered position in metres (overrides `ringPos` if provided). */
  readonly camStarPosM?: readonly [number, number, number];
  /** Explicit star-centered camera forward unit vector (derived from `view` if omitted). */
  readonly camForward?: readonly [number, number, number];
  /** Explicit star-centered camera right unit vector. */
  readonly camRight?: readonly [number, number, number];
  /** Explicit star-centered camera up unit vector. */
  readonly camUp?: readonly [number, number, number];
  /** Ring-space position override (defaults to `ctx.view`). */
  readonly ringPos?: RingPos;
  /** Field of view override in radians (defaults to `ctx.view.fovRad`). */
  readonly fovRad?: number;
  /** Normalized launch trajectory progress `[0, 1]` along spinward rim-port escape arc. */
  readonly launchArcProgress?: number;
  /** Azimuth angles (rad) of up to 4 active Builders' Gate beacons along rim / gate orbit. */
  readonly gateAnglesRad?: readonly number[];
  /** Optional shadow-square ring rotation override (rad). */
  readonly shadowPhaseRad?: number;
  /** Optional O'Neill Option B 45° exterior solar mirror deployment `[0, 1]` (default `1` on Option B). */
  readonly mirrorDeploy?: number;
  /** Optional central star coronal helmet-streamer prominence `[0, 1]` (default `1`). */
  readonly coronalStreamers?: number;
}

export interface SystemSpacePassStats {
  lastActive: boolean;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastBindGroupRebuilds: number;
  lastHabitatMode: SystemSpaceHabitatMode | null;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}
