// Public types and tuning constants for `@arcward/sim` fast-travel runtime
// (docs/tasks/sim-transit.md, docs/design/13-fast-travel.md, Refs #1303).
// Local mirror of `@arcward/worldgen` transit topology types until #1287 lands on main.
import type { RingPos, RingSpec } from '@arcward/core';

/** Feature flag gating fast-travel runtime & HUD mechanics (`?flags=transit`). */
export const TRANSIT_FLAG = 'transit';

/** Auto-discovered system execution order (after `thermals` 125, before `survey` 200). */
export const TRANSIT_SYSTEM_ORDER = 128;

/** Horizontal + vertical discovery radius around surface station entrances, metres. */
export const SURFACE_DISCOVER_RADIUS_M = 140;

/** Underground breach radius around buried builder undercroft vaults, metres. */
export const UNDERCROFT_DISCOVER_RADIUS_M = 16;

/** Discovery radius around rim-wall terminal ledges, metres. */
export const RIM_DISCOVER_RADIUS_M = 180;

/** Spatial query radius cached per movement cell to avoid standing queries, metres. */
export const DISCOVERY_QUERY_RADIUS_M = 512;

/** Minimum camera move before refreshing nearby transit stations, metres. */
export const DISCOVERY_RESCAN_DISTANCE_M = 64;

/** Vertical eye height offset above destination ground on station arrival, metres. */
export const TRANSIT_DEFAULT_EYE_HEIGHT_M = 1.7;

/** WCAG 2.3.1 visual flash ceiling (Hz) for compressed day/night band flicker. */
export const TRANSIT_WCAG_MAX_FLICKER_HZ = 3;

/** Physical classification of a generated transit node (mirrors `worldgen-transit`). */
export type TransitStationKind = 'surface-hub' | 'buried-undercroft' | 'rim-terminal';

/** Structural state of one tube or rim-track segment linking two stations. */
export type TransitSegmentState = 'intact' | 'degraded' | 'broken';

/** One deterministic station / undercroft hub / rim terminal in the ring network. */
export interface TransitStation {
  readonly id: string;
  readonly kind: TransitStationKind;
  readonly nameSeed: number;
  readonly surfacePos: RingPos;
  readonly vaultPos: RingPos;
  readonly lineIds: readonly number[];
  readonly accessibleFromSurface: boolean;
}

/** One directed traversal hop along a transit segment in a route. */
export interface TransitHop {
  readonly fromId: string;
  readonly toId: string;
  readonly lineId: number;
  readonly state: TransitSegmentState;
  readonly distanceM: number;
  readonly durationS: number;
}

/** Complete deterministic transit route between two stations. */
export interface TransitRoute {
  readonly fromId: string;
  readonly toId: string;
  readonly hops: readonly TransitHop[];
  readonly stationIds: readonly string[];
  readonly distanceM: number;
  readonly compressedRideS: number;
  readonly brokenHops: number;
}

/** Options controlling route search in `findTransitRoute`. */
export interface TransitRouteOptions {
  readonly allowBroken?: boolean;
}

/** Injectable station/routing boundary matching `@arcward/worldgen` transit exports. */
export interface TransitNetworkSource {
  stationsNear(spec: RingSpec, centre: RingPos, radiusM: number): readonly TransitStation[];
  stationById(spec: RingSpec, id: string): TransitStation | null;
  findTransitRoute(
    spec: RingSpec,
    fromId: string,
    toId: string,
    opts?: TransitRouteOptions,
  ): TransitRoute | null;
}

/** How a transit station was unlocked for fast travel. */
export type TransitDiscoveryMethod =
  | 'surface-proximity'
  | 'undercroft-breach'
  | 'survey'
  | 'manual';

/** Lifecycle phase of the compressed transit ride runtime. */
export type TransitRidePhase = 'idle' | 'riding';

/** Primary ring-coordinate direction of an active transit hop. */
export type TransitRideDirection = 'spinward' | 'anti-spinward' | 'cross-ring';

/** Live shadow-square & light-scheme band crossing telemetry during a compressed ride. */
export interface TransitFlickerSample {
  /** Sun visibility fraction `[0, 1]` at current ring position and time. */
  sunVisible: number;
  /** Visual day/night transitions crossed per second at current compressed speed. */
  dayNightTransitionsPerS: number;
  /** Full dark-light cycle frequency, Hz. */
  flickerHz: number;
  /** Normalized `[0, 1)` periodic phase within the active ring light cycle. */
  bandPhase: number;
  /** Multiplier `[0, 1]` clamping visual flash intensity to `<= 3 Hz` (or `1.5 Hz` reduced motion). */
  safePulseGain: number;
  /** True when raw compressed crossing speed exceeds the WCAG safe pulse cap. */
  epilepsySafeClamped: boolean;
}

/** Live compressed-ride kinematics, weightlessness, and flicker telemetry. */
export interface TransitRideTelemetry {
  phase: TransitRidePhase;
  fromId: string;
  toId: string;
  lineId: number;
  hopIndex: number;
  hopCount: number;
  direction: TransitRideDirection;
  isRimExpress: boolean;
  elapsedS: number;
  totalDurationS: number;
  progress: number;
  distanceM: number;
  traveledM: number;
  visualSpeedMps: number;
  physicalSpeedMps: number;
  effectiveG: number;
  minEffectiveG: number;
  weightless: boolean;
  altitudeM: number;
  flicker: TransitFlickerSample;
  discontinuity: boolean;
}

/** Read-only snapshot returned by `getTransitState` / `peekTransitState`. */
export interface TransitStateSnapshot {
  readonly enabled: boolean;
  readonly discoveredIds: readonly string[];
  readonly discoveredCount: number;
  readonly repairedSegments: readonly string[];
  readonly nearestStation: TransitStation | null;
  readonly nearestDistanceM: number;
  readonly ride: TransitRideTelemetry;
}

/** Serializable snapshot for deterministic transit progression save/restore. */
export interface TransitSnapshot {
  readonly version: 1;
  readonly ringSeed: string;
  readonly gen: string;
  readonly discoveredIds: readonly string[];
  readonly repairedSegments: readonly string[];
}

/** Options controlling `startTransitRide`. */
export interface StartTransitRideOptions {
  /** Require destination station discovery before boarding (default `true`). */
  readonly requireDiscovered?: boolean;
  /** Allow riding across unrepaired `'broken'` segments (default `true`). */
  readonly allowBroken?: boolean;
  /** Align view yaw/pitch along the instantaneous trajectory tangent (default `true`). */
  readonly lockCamera?: boolean;
  /** Eye height above destination surface elevation upon arrival (default `1.7 m`). */
  readonly eyeHeightM?: number;
  /** Lower visual pulse cap for `prefers-reduced-motion` (default `false`). */
  readonly reducedMotion?: boolean;
}

/** Reason a ride request could not begin. */
export type StartTransitRideFailureReason =
  | 'disabled'
  | 'no-ring'
  | 'already-riding'
  | 'same-station'
  | 'unknown-station'
  | 'not-discovered'
  | 'no-route'
  | 'broken-route';

/** Result of `startTransitRide`. */
export interface StartTransitRideResult {
  readonly ok: boolean;
  readonly reason?: StartTransitRideFailureReason;
  readonly route: TransitRoute | null;
}
