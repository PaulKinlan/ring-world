// Public types and constants for `?flags=sky-patrol` (Sky Patrol & Soaring Ring-Sky Fauna, Refs #736).
import type { RingKey, RingPos, RingSpec } from '@arcward/core';

/** Feature flag enabling procedural soaring flocks and distant sky-patrol traffic. */
export const SKY_PATROL_FLAG = 'sky-patrol';

/** CustomEvent dispatched on `window` whenever sky-patrol traffic updates. */
export const SKY_PATROL_EVENT = 'arcward:sky-patrol';

/** Collision-free `Shift+Y` hotkey toggling sky-patrol overlay & telemetry HUD visibility. */
export const SKY_PATROL_TOGGLE_KEY = 'KeyY';

/** Default telemetry & SVG frame step period (20 Hz = 50 ms). */
export const SKY_PATROL_DEFAULT_STEP_MS = 50;

/** Maximum atmospheric horizontal horizon for soaring sky traffic (metres). */
export const SKY_PATROL_HORIZON_M = 9_200;

/** Fixed maximum pre-allocated flyers tracked simultaneously (flocks + patrol flights). */
export const SKY_PATROL_MAX_FLYERS = 36;

export type SkyPatrolTrafficKind = 'flock' | 'patrol';

export type SkyPatrolWingArchetype =
  | 'ring-kite'
  | 'arch-mantle'
  | 'sky-leviathan'
  | 'kzin-wing'
  | 'rim-cutter';

export interface SkyPatrolObserverPose {
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly fovYRad?: number;
}

export interface SkyPatrolThermalCore {
  readonly id: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly peakLiftMps: number;
  readonly source: 'spire' | 'terminator' | 'ridge';
}

export interface SkyPatrolFlyerSample {
  readonly id: string;
  readonly kind: SkyPatrolTrafficKind;
  readonly archetype: SkyPatrolWingArchetype;
  readonly label: string;
  readonly flockId: string;
  readonly speciesKey: string;
  readonly pos: RingPos;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly yawRad: number;
  readonly bankRad: number;
  readonly wingSpanM: number;
  readonly glintStrength: number;
  readonly thermalLiftMps: number;
  readonly distanceM: number;
  readonly bearingDeg: number;
  readonly elevationDeg: number;
  readonly isFocused: boolean;
}

export interface SkyPatrolTelemetry {
  readonly activeCount: number;
  readonly flockCount: number;
  readonly patrolCount: number;
  readonly glintCount: number;
  readonly maxThermalLiftMps: number;
  readonly leadSighting: SkyPatrolFlyerSample | null;
}

export interface SkyPatrolSnapshot {
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly timeS: number;
  readonly daylight: number;
  readonly sunVisible: number;
  readonly reducedMotion: boolean;
  readonly focusedIndex: number;
  readonly thermals: readonly SkyPatrolThermalCore[];
  readonly flyers: readonly SkyPatrolFlyerSample[];
  readonly telemetry: SkyPatrolTelemetry;
}

export interface SkyPatrolController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): boolean;
  cycleSighting(): SkyPatrolFlyerSample | null;
  getSnapshot(): SkyPatrolSnapshot | null;
  stepNow(): SkyPatrolSnapshot | null;
  stop(): void;
}

export interface SkyPatrolConfigInput {
  readonly spec: RingSpec;
  readonly observer: SkyPatrolObserverPose;
  readonly timeS: number;
  readonly reducedMotion: boolean;
}
