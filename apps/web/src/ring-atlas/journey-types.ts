// Pure data contracts for `#5989` Ring Atlas Journey Planner (Direct vs. Scenic comparison,
// terrain/water/slope/boundary hazards, weather & daylight arrival checks, active route tracking).
import type { RingPos, RingSpec, WaterKind, WorldAddress } from '@arcward/core';
import type { GameClock, WhenFormat } from '../upcoming/model.ts';
import type { WaypointRecord } from '../waypoints/model.ts';
import type { AtlasLandmarkEntry, AtlasPathKind, RingAtlasBookmark } from './types.ts';

export type JourneyVehicleMode = 'walk' | 'suit' | 'fly' | 'flycycle' | 'ship';

export type JourneyPlaceSource =
  | 'landmark'
  | 'curated'
  | 'hero'
  | 'bookmark'
  | 'pin'
  | 'watched'
  | 'custom';

export type JourneyLightState = 'daylight' | 'twilight' | 'night-or-eclipse' | 'unknown';

export type JourneyForecastStatus = 'available' | 'beyond-horizon' | 'missing';

export type JourneySafetyStatus = 'passable' | 'caution' | 'unverified' | 'blocked';

export type JourneyVerifiedCoverage = 'complete' | 'sampled-coarse' | 'unavailable';

export type JourneyWarningCode =
  | 'steep_slope'
  | 'cliff_blocked'
  | 'water_barrier'
  | 'window_strip'
  | 'rim_boundary'
  | 'end_cap_boundary'
  | 'storm'
  | 'wind_visibility'
  | 'dusk_arrival'
  | 'night_eclipse'
  | 'unsampled_stretch'
  | 'beyond_horizon'
  | 'forecast_missing'
  | 'clock_paused'
  | 'no_usable_vehicle'
  | 'far_fast_travel';

export interface JourneyWarning {
  readonly code: JourneyWarningCode;
  readonly severity: 'info' | 'caution' | 'danger';
  readonly locationName: string;
  readonly detail: string;
}

export interface JourneyVehicleAvailability {
  readonly unlockedModes: readonly JourneyVehicleMode[];
  readonly lockedModes: readonly { readonly mode: JourneyVehicleMode; readonly reason: string }[];
}

export interface JourneyPlaceCandidate {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly source: JourneyPlaceSource;
  readonly pos: RingPos;
  readonly summary: string;
  readonly addressUrl: string;
  readonly attractionScore?: number;
}

export interface JourneyStop {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly source: JourneyPlaceSource;
  readonly pos: RingPos;
  readonly addressUrl: string;
  readonly attractionReason: string;
  readonly arrivalEtaMinS: number | null;
  readonly arrivalEtaMaxS: number | null;
  readonly arrivalLight: JourneyLightState;
  readonly weatherNote: string;
}

export interface JourneyLeg {
  readonly fromName: string;
  readonly toName: string;
  readonly fromPos: RingPos;
  readonly toPos: RingPos;
  readonly samplePath: readonly RingPos[];
  readonly straightLineM: number;
  readonly travelledM: number;
  readonly sampleCount: number;
  readonly sampleSpacingM: number;
  readonly hasUnsampledGap: boolean;
  readonly minHeightM: number;
  readonly maxHeightM: number;
  readonly maxSlopeDeg: number;
  readonly waterKinds: readonly WaterKind[];
  readonly crossesDeepWater: boolean;
  readonly crossesWindowStrip: boolean;
  readonly touchesBoundary: boolean;
  readonly blockedReasons: readonly string[];
  readonly warnings: readonly JourneyWarning[];
}

export interface JourneyOption {
  readonly id: 'direct' | 'scenic';
  readonly kind: 'direct' | 'scenic';
  readonly title: string;
  readonly vehicleMode: JourneyVehicleMode | null;
  readonly speedMps: number | null;
  readonly feasible: boolean;
  readonly safety: JourneySafetyStatus;
  readonly blockedReason: string | null;
  readonly straightLineM: number;
  readonly travelledM: number;
  readonly detourExtraM: number;
  readonly bearingDeg: number;
  readonly cardinal: string;
  readonly etaMinS: number | null;
  readonly etaMaxS: number | null;
  readonly etaText: string;
  readonly wallArrivalText: string;
  readonly arrivalLight: JourneyLightState;
  readonly forecastStatus: JourneyForecastStatus;
  readonly verifiedCoverage: JourneyVerifiedCoverage;
  readonly sampleCount: number;
  readonly destinationAddress: string;
  readonly stops: readonly JourneyStop[];
  readonly legs: readonly JourneyLeg[];
  readonly tradeoffSummary: string;
  readonly warnings: readonly JourneyWarning[];
}

export interface JourneyTerrainWaterSample {
  readonly available: boolean;
  readonly heightM: number;
  readonly waterKind: WaterKind;
  readonly waterSurfaceM: number;
}

export interface JourneyWeatherSample {
  readonly precipKind: 'none' | 'rain' | 'snow' | 'dust';
  readonly precipRate: number;
  readonly windSpeedMps: number;
  readonly visibilityM: number;
  readonly stormDue?: {
    readonly kind: string;
    readonly startS: number;
    readonly endS: number;
  } | null;
}

export interface JourneyEnvironmentAdapter {
  sampleTerrainAndWater(pos: RingPos): JourneyTerrainWaterSample;
  sampleLight?(
    pos: RingPos,
    timeS: number,
  ): { readonly sunVisible: number; readonly skyLight: number };
  readonly weatherAvailable: boolean;
  readonly forecastHorizonS: number;
  sampleWeather?(pos: RingPos, timeS: number, horizonEndS: number): JourneyWeatherSample | null;
}

export interface JourneyPlanInput {
  readonly spec: RingSpec;
  readonly address?: WorldAddress;
  readonly pathKind?: AtlasPathKind;
  readonly origin?: string;
  readonly ringKey?: string;
  readonly originPos: RingPos;
  readonly destination: JourneyPlaceCandidate;
  readonly clock?: GameClock | null;
  readonly whenFormat?: WhenFormat;
  readonly flags?: readonly string[];
  readonly availability?: JourneyVehicleAvailability;
  readonly requestedMode?: JourneyVehicleMode | null;
  readonly liveSpeedMps?: number;
  readonly landmarks?: readonly AtlasLandmarkEntry[];
  readonly curatedWaypoints?: readonly WaypointRecord[];
  readonly bookmarks?: readonly RingAtlasBookmark[];
  readonly customPins?: readonly WaypointRecord[];
  readonly extraCandidates?: readonly JourneyPlaceCandidate[];
  readonly env?: JourneyEnvironmentAdapter;
  readonly nowMs?: () => number;
  readonly requestId?: number;
}

export interface JourneyPlanResult {
  readonly requestId: number;
  readonly ringKey: string;
  readonly originPos: RingPos;
  readonly destination: JourneyPlaceCandidate;
  readonly atDestination: boolean;
  readonly availableModes: readonly JourneyVehicleMode[];
  readonly lockedModes: readonly { readonly mode: JourneyVehicleMode; readonly reason: string }[];
  readonly selectedMode: JourneyVehicleMode | null;
  readonly options: readonly JourneyOption[];
  readonly scenicOmittedReason: string | null;
  readonly sampleCount: number;
  readonly computeTimeMs: number;
  readonly fastTravelNote: string | null;
}

export interface ActiveJourneyState {
  readonly optionId: 'direct' | 'scenic';
  readonly ringKey: string;
  readonly destinationName: string;
  readonly stops: readonly JourneyStop[];
  readonly currentStopIndex: number;
  readonly skippedStopIds: readonly string[];
  readonly activeWaypointLabel: string;
  readonly activeWaypointId: number | null;
}
