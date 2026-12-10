// Contracts, rate limits, and W3C WebMCP (`navigator.modelContext`) types for `?flags=webmcp`
// (Lens 4 Phase 1B). Pure types & constants — zero DOM/WebGPU runtime dependencies.
import type { RingEnds, RingPos, ShaderDebugProbe } from '@arcward/core';
import type {
  AgentAutopilotRunResult,
  AgentLocalGrid,
  AgentNavMode,
  AgentScoutCandidate,
  AgentScoutGoal,
  AgentSurroundings,
  CraftTier,
  MicrogravityZone,
} from '@arcward/sim';

/** CustomEvent name emitted on `document` whenever WebMCP status changes. */
export const WEBMCP_EVENT = 'arcward:webmcp';

/** Minimum interval (ms) between read-only spatial queries (`<= 2 req/s`). */
export const WEBMCP_OBSERVE_MIN_INTERVAL_MS = 500;
/** Minimum interval (ms) between GPU frame captures (`<= 1 req / 3 s`). */
export const WEBMCP_CAPTURE_MIN_INTERVAL_MS = 3_000;
/** Minimum allowed `capture_view` dimension (px). */
export const WEBMCP_CAPTURE_MIN_DIM = 128;
/** Maximum allowed `capture_view` dimension (px). */
export const WEBMCP_CAPTURE_MAX_DIM = 1024;
/** Default `capture_view` dimension (px). */
export const WEBMCP_CAPTURE_DEFAULT_DIM = 768;
/** Maximum simulated seconds permitted per `arcward_move_to` call. */
export const WEBMCP_MOVE_MAX_DURATION_S = 30;
/** Timeout (ms) waiting for `probeShaderDebug` reply from the render worker. */
export const WEBMCP_PROBE_TIMEOUT_MS = 3_000;

export interface WebMcpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface WebMcpJsonSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface WebMcpContentBlock {
  readonly type: 'text' | 'image';
  readonly text?: string;
  readonly data?: string;
  readonly mimeType?: string;
}

export interface WebMcpToolResult {
  readonly content: readonly WebMcpContentBlock[];
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface WebMcpToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: WebMcpJsonSchema;
  readonly annotations?: WebMcpToolAnnotations;
  execute(
    args: Record<string, unknown>,
    client?: unknown,
  ): Promise<WebMcpToolResult> | WebMcpToolResult;
}

/** Structural subset of W3C WebMCP `navigator.modelContext`. */
export interface ModelContextLike {
  registerTool?(tool: WebMcpToolDefinition, options?: { readonly signal?: AbortSignal }): unknown;
  unregisterTool?(name: string): void;
}

export interface WebMcpStatusDetail {
  readonly active: boolean;
  readonly paused: boolean;
  readonly busyTool: string | null;
  readonly registeredWithBrowser: boolean;
  readonly toolCount: number;
  readonly lastTool: string | null;
  readonly ring: string;
}

export interface WebMcpCapturePayload {
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly dataUrl?: string;
  readonly byteLength: number;
}

export interface WebMcpMoveResponse {
  readonly status: AgentAutopilotRunResult['status'] | 'aborted';
  readonly mode: AgentNavMode;
  readonly keyframesSent: number;
  readonly elapsedSimS: number;
  readonly distanceRemainingM: number;
  readonly recoveryAttempts: number;
  readonly finalPos: RingPos;
  readonly surroundings: AgentSurroundings;
}

export interface WebMcpLocomotionResponse {
  readonly mode: 'walk' | 'fly';
  readonly craftTier?: CraftTier;
  readonly lookApplied?: readonly [number, number];
}

export interface WebMcpScoutResponse {
  readonly goal: AgentScoutGoal;
  readonly count: number;
  readonly candidates: readonly AgentScoutCandidate[];
}

export type WebMcpHabitatStripStatus = 'continuous' | 'land' | 'window';

export interface WebMcpHabitatInfo {
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly isCylinder: boolean;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly nearestEndCapDistM: number | null;
  readonly endCapSide: 'port' | 'starboard' | null;
  readonly stripStatus: WebMcpHabitatStripStatus;
  readonly stripIndex: number;
  readonly windowPairCount: number;
  readonly effectiveGravityG: number;
  readonly microgravityZone: MicrogravityZone;
  readonly zeroGFactor: number;
}

export interface WebMcpObserveSurroundingsResponse extends AgentSurroundings {
  readonly habitat: WebMcpHabitatInfo;
}

export interface WebMcpWorldGeneratorInfo {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly supportsCaps: boolean;
  readonly defaultBands: number;
}

export interface WebMcpWorldPresetInfo {
  readonly id: string;
  readonly label: string;
  readonly ringClass: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly radiusM: number;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly rimSpeedMps: number;
  readonly rotationPeriodS: number;
  readonly urlPath: string;
}

export interface WebMcpActiveWorldSummary {
  readonly ends: RingEnds;
  readonly bands: number;
  readonly generator: string;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
}

export interface WebMcpWorldGeneratorsResponse {
  readonly generators: readonly WebMcpWorldGeneratorInfo[];
  readonly presets: readonly WebMcpWorldPresetInfo[];
  readonly activeWorld?: WebMcpActiveWorldSummary;
}

export interface WebMcpRouteWaypoint {
  readonly index: number;
  readonly pos: RingPos;
  readonly cumulativeDistM: number;
  readonly segmentDistM: number;
  readonly segmentSlopeDeg: number;
  readonly elevDeltaM: number;
  readonly stripStatus: WebMcpHabitatStripStatus;
}

export type WebMcpRouteWarningCode =
  | 'steep_slope'
  | 'very_steep'
  | 'rim_boundary'
  | 'end_cap_boundary'
  | 'window_strip';

export interface WebMcpRouteWarning {
  readonly waypointIndex: number;
  readonly code: WebMcpRouteWarningCode;
  readonly detail: string;
}

export interface WebMcpPlanRouteResponse {
  readonly totalDistanceM: number;
  readonly directBearingDeg: number;
  readonly minHeightM: number;
  readonly maxHeightM: number;
  readonly totalElevationGainM: number;
  readonly totalElevationLossM: number;
  readonly maxSlopeDeg: number;
  readonly recommendedMode: 'walk' | 'flycycle' | 'fly';
  readonly clampedToBounds: boolean;
  readonly reroutedAroundWindowStrip: boolean;
  readonly habitat: WebMcpHabitatInfo;
  readonly waypoints: readonly WebMcpRouteWaypoint[];
  readonly warnings: readonly WebMcpRouteWarning[];
}

export type WebMcpSolarPhase = 'night' | 'dawn' | 'day' | 'dusk';

export interface WebMcpSolarTelemetry {
  readonly timeS: number;
  readonly dayFraction: number;
  readonly daylight: number;
  readonly phase: WebMcpSolarPhase;
}

export interface WebMcpWeatherTelemetry {
  readonly severity: string;
  readonly ringKey: string;
  readonly precipKind: string;
  readonly precipRate: number;
  readonly windSpeedMps: number;
  readonly cloudCover: number;
  readonly visibilityM: number;
  readonly stormCellDistM: number | null;
  readonly forecastSummary: string;
}

export interface WebMcpLiveActivitySnapshot {
  readonly shelter: {
    readonly enclosed: boolean;
    readonly hearthLit: boolean;
    readonly pressurized: boolean;
    readonly enclosure: number;
  } | null;
  readonly flight: {
    readonly regime:
      | 'surface-aero'
      | 'stratosphere-blend'
      | 'exosphere-rcs'
      | 'orbital-handoff'
      | 'oneill-axial-lowg';
    readonly altitudeM: number;
    readonly rcsAuthority: number;
    readonly orbitalHandoffReady: boolean;
    readonly overOptionBWindow: boolean;
  } | null;
  readonly transit: {
    readonly phase: 'boarding' | 'tube-cruise' | 'rim-ascend' | 'rim-cruise' | 'arriving';
    readonly toName: string;
    readonly speedKms: number;
  } | null;
  readonly digging: {
    readonly stratum: string;
    readonly excavatedVolumeM3: number;
    readonly depthBelowSurfaceM: number;
  } | null;
  readonly systemSpace: {
    readonly active: boolean;
    readonly launchArcProgress: number;
    readonly gateApproach01: number;
    readonly mirrorDeploy: number;
  } | null;
  readonly sharedWorld: {
    readonly sharedMode: boolean;
    readonly ringKey: string;
    readonly activeRegionCount: number;
    readonly handoffCount: number;
    readonly rollbackCount: number;
    readonly online: boolean;
  } | null;
}

export interface WebMcpEnvironmentTelemetryResponse {
  readonly ring: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly circumferenceM: number;
  readonly habitat: WebMcpHabitatInfo;
  readonly solar: WebMcpSolarTelemetry;
  readonly weather: WebMcpWeatherTelemetry | null;
  readonly liveActivity?: WebMcpLiveActivitySnapshot;
  readonly activeFlags: readonly string[];
}

export interface WebMcpPreviewWorldGeneratorResponse {
  readonly generator: {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly compatibleEnds: readonly RingEnds[];
    readonly supportsRim: boolean;
    readonly supportsCaps: boolean;
    readonly defaultBands: number;
  };
  readonly config: {
    readonly seed: string;
    readonly ends: RingEnds;
    readonly bands: number;
    readonly radiusM: number;
    readonly circumferenceM: number;
    readonly widthM: number;
    readonly gravityG: number;
  };
  readonly terrain: {
    readonly sampleCount: number;
    readonly minElevationM: number;
    readonly maxElevationM: number;
    readonly meanElevationM: number;
    readonly oceanFraction: number;
  };
  readonly launchUrl: string;
}

export interface WebMcpProbeResponse {
  readonly probe: ShaderDebugProbe;
}

export type WebMcpHabitatClass = 'Ringworld' | 'Island Three' | 'Rama';

export interface WebMcpWorldCatalogGeneratorEntry {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly RingEnds[];
  readonly supportsRim: boolean;
  readonly supportsCaps: boolean;
  readonly defaultBands: number;
}

export interface WebMcpWorldCatalogActiveWorld {
  readonly ring: string;
  readonly habitatClass: WebMcpHabitatClass;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedStripCount: number;
  readonly landStripCount: number;
  readonly windowStripCount: number;
  readonly generator: string;
  readonly radiusM: number;
  readonly interiorDiameterM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly currentStripStatus: WebMcpHabitatStripStatus;
  readonly currentStripIndex: number;
}

export interface WebMcpWorldCatalogResponse {
  readonly generatorCount: number;
  readonly generators: readonly WebMcpWorldCatalogGeneratorEntry[];
  readonly activeWorld: WebMcpWorldCatalogActiveWorld | null;
}

export interface WebMcpNavigateHabitatResponse {
  readonly mode: 'walk' | 'fly';
  readonly pos: RingPos;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly habitatClass: WebMcpHabitatClass;
  readonly stripStatus: WebMcpHabitatStripStatus;
  readonly stripIndex: number;
  readonly landStripIndex: number | null;
  readonly snappedFromWindow: boolean;
  readonly clampedU: boolean;
  readonly clampedAltitude: boolean;
}

export interface WebMcpCompareGeneratorsItem {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly supportsEnds: readonly RingEnds[];
  readonly sampleCount: number;
  readonly minH: number;
  readonly maxH: number;
  readonly meanH: number;
  readonly reliefM: number;
  readonly landFraction: number;
  readonly waterFraction: number;
  readonly safePos: RingPos;
  readonly stripStatus: WebMcpHabitatStripStatus;
  readonly optionBSafe: boolean;
  readonly launchUrl: string;
}

export interface WebMcpCompareGeneratorsResponse {
  readonly ringKey: string;
  readonly requestedEnds: RingEnds | null;
  readonly requestedBands: number | null;
  readonly count: number;
  readonly comparisons: readonly WebMcpCompareGeneratorsItem[];
}

export interface WebMcpExpeditionBriefLandStrip {
  readonly stripNumber: number;
  readonly landStripIndex: number;
  readonly pos: RingPos;
}

export interface WebMcpExpeditionBriefResponse {
  readonly ring: string;
  readonly habitatClass: WebMcpHabitatClass;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedStripCount: number;
  readonly landStripCount: number;
  readonly windowStripCount: number;
  readonly generator: {
    readonly id: string;
    readonly label: string;
    readonly summary: string;
  };
  readonly currentPos: RingPos;
  readonly currentAbsSM: number;
  readonly currentStripStatus: WebMcpHabitatStripStatus;
  readonly currentStripIndex: number;
  readonly avoidWindowStripsRecommended: boolean;
  readonly landStrips: readonly WebMcpExpeditionBriefLandStrip[];
  readonly suggestedCalls: readonly {
    readonly tool: string;
    readonly args: Record<string, unknown>;
  }[];
  readonly briefMarkdown: string;
}

export type WebMcpScenicCircuitMode = 'fly' | 'soar' | 'walk';

export interface WebMcpScenicCircuitWaypoint {
  readonly index: number;
  readonly label: string;
  readonly feature: string;
  readonly pos: RingPos;
  readonly sM: number;
  readonly wM: number;
  readonly groundM: number;
  readonly targetAltM: number;
  readonly legDistanceM: number;
  readonly stripKind: WebMcpHabitatStripStatus;
}

export interface WebMcpScenicCircuitResponse {
  readonly ringKey: string;
  readonly habitatClass: WebMcpHabitatClass;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly mode: WebMcpScenicCircuitMode;
  readonly loop: boolean;
  readonly started: boolean;
  readonly optionBSafe: boolean;
  readonly totalDistanceM: number;
  readonly totalKm: number;
  readonly estimatedDurationS: number;
  readonly waypoints: readonly WebMcpScenicCircuitWaypoint[];
  readonly shareUrl: string;
}

export type WebMcpLandmarkVistaFeature =
  | 'peak'
  | 'shoreline'
  | 'valley'
  | 'ridge'
  | 'option-b-seam';

export interface WebMcpLandmarkVistaPoint {
  readonly rank: number;
  readonly label: string;
  readonly feature: WebMcpLandmarkVistaFeature;
  readonly pos: RingPos;
  readonly lookHeadingDeg: number;
  readonly groundM: number;
  readonly cameraAltM: number;
  readonly localReliefM: number;
  readonly stripKind: WebMcpHabitatStripStatus;
  readonly shareUrl: string;
}

export interface WebMcpLandmarkVistaResponse {
  readonly ringKey: string;
  readonly habitatClass: WebMcpHabitatClass;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly requestedFeature: WebMcpLandmarkVistaFeature;
  readonly optionBSafe: boolean;
  readonly registeredGeneratorsCount: number;
  readonly jumpedToRank: number | null;
  readonly vistas: readonly WebMcpLandmarkVistaPoint[];
  readonly shareUrl: string;
}

export interface WebMcpTerrainProfileSlice {
  readonly index: number;
  readonly sFrac: number;
  readonly sM: number;
  readonly minM: number;
  readonly meanM: number;
  readonly maxM: number;
  readonly stripKind: WebMcpHabitatStripStatus;
}

export interface WebMcpTerrainProfileResponse {
  readonly ringKey: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly registeredGeneratorsCount: number;
  readonly habitatClass: WebMcpHabitatClass;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly isCylinder: boolean;
  readonly dimensions: {
    readonly radiusM: number;
    readonly interiorDiameterM: number;
    readonly widthM: number;
    readonly circumferenceM: number;
  };
  readonly elevationStats: {
    readonly minM: number;
    readonly maxM: number;
    readonly meanM: number;
    readonly reliefM: number;
    readonly oceanFractionPct: number;
    readonly landFractionPct: number;
    readonly sampleCount: number;
  };
  readonly highestPeak: {
    readonly groundM: number;
    readonly pos: RingPos;
    readonly sM: number;
    readonly uM: number;
    readonly stripKind: WebMcpHabitatStripStatus;
  };
  readonly optionBStrips: {
    readonly isOptionB: boolean;
    readonly stripCount: number;
    readonly landStrips: number;
    readonly windowStrips: number;
    readonly stripWidthM: number;
  };
  readonly crossSection: readonly WebMcpTerrainProfileSlice[];
  readonly recommendedRenderFlags: readonly string[];
  readonly shareUrl: string;
}

export interface WebMcpOrbitalLaunchPortSummary {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly rimSide: 'south' | 'north';
  readonly dockingType: 'axial-endcap-hub' | 'rim-wall-gantry';
  readonly hasBuildersGate: boolean;
  readonly pos: RingPos;
  readonly dockPos: RingPos;
  readonly sNorm: number;
  readonly spinSpeedMps: number;
  readonly conditionFactor: number;
  readonly distanceFromProbeM: number;
  readonly stripKind: WebMcpHabitatStripStatus;
}

export interface WebMcpOrbitalLaunchResponse {
  readonly ringKey: string;
  readonly habitatClass: WebMcpHabitatClass;
  readonly generatorId: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly isCylinder: boolean;
  readonly optionBSafe: boolean;
  readonly registeredGeneratorsCount: number;
  readonly port: WebMcpOrbitalLaunchPortSummary;
  readonly allPortsCount: number;
  readonly launchAzimuthDeg: number;
  readonly solarMirrors: {
    readonly mirrorCount: number;
    readonly mirrorTiltDeg: number;
    readonly mirrorDeploy: number;
  };
  readonly buildersJumpGate: {
    readonly bearingDeg: number;
    readonly elevationDeg: number;
    readonly targetRingKey: string | null;
    readonly availableAtNearestPort: boolean;
  };
  readonly shareUrl: string;
}

export interface WebMcpTransitHubDigest {
  readonly index: number;
  readonly id: string;
  readonly kind: string;
  readonly accessibleFromSurface: boolean;
  readonly lineIds: readonly number[];
  readonly pos: RingPos;
  readonly safeApproachPos: RingPos;
  readonly stripKind: WebMcpHabitatStripStatus;
}

export interface WebMcpCaveEntranceDigest {
  readonly id: number;
  readonly kind: string;
  readonly theme: string;
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly depthM: number;
  readonly stripKind: WebMcpHabitatStripStatus;
}

export interface WebMcpTransitAndCavesResponse {
  readonly ringKey: string;
  readonly habitatClass: WebMcpHabitatClass;
  readonly generatorId: string;
  readonly registeredGeneratorsCount: number;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly normalizedBandPairs: number;
  readonly optionBSafe: boolean;
  readonly jumpedToHubIndex: number | null;
  readonly transitSummary: {
    readonly rowCount: number;
    readonly hasRimLines: boolean;
    readonly cellsS: number;
    readonly hubCount: number;
    readonly hubs: readonly WebMcpTransitHubDigest[];
  };
  readonly caveSummary: {
    readonly totalDiscovered: number;
    readonly starwellCount: number;
    readonly entrances: readonly WebMcpCaveEntranceDigest[];
  };
  readonly shareUrl: string;
}

export interface WebMcpGeneratorCapabilityProfile {
  readonly id: string;
  readonly archetype: string;
  readonly wasmAccelerated: boolean;
  readonly curated: boolean;
  readonly recommendedRenderFlags: readonly string[];
  readonly highlight: string;
}

export interface WebMcpHostedHealthMetadata {
  readonly ok: boolean;
  readonly status: 'ok' | 'degraded';
  readonly env: string | null;
  readonly isolation: string | null;
  readonly commit: string | null;
  readonly shortCommit: string | null;
  readonly commitUrl: string | null;
  readonly branch: string | null;
  readonly builtAt: string | null;
}

export interface WebMcpHostedHealthResult {
  readonly available: boolean;
  readonly health: WebMcpHostedHealthMetadata | null;
  readonly reason: string | null;
}

export interface WebMcpLauncherState {
  readonly flag: string;
  readonly mounted: boolean;
  readonly active: boolean;
}

export interface WebMcpSessionCapabilitiesResponse {
  readonly ringKey: string;
  readonly pathname: string;
  readonly activeFlags: readonly string[];
  readonly cleanView: boolean;
  readonly worldgen: {
    readonly registeredGeneratorsCount: number;
    readonly curatedProfileCount: number;
    readonly allRegisteredCurated: boolean;
    readonly wasmAcceleratedCount: number;
    readonly activeGenerator: WebMcpGeneratorCapabilityProfile;
  };
  readonly optionB: {
    readonly habitatClass: WebMcpHabitatClass;
    readonly ends: RingEnds;
    readonly bands: number;
    readonly isOptionB: boolean;
    readonly stripStatus: WebMcpHabitatStripStatus;
    readonly stripIndex: number;
    readonly landStripCount: number;
    readonly windowStripCount: number;
    readonly avoidWindowStripsRecommended: boolean;
  };
  readonly traversal: {
    readonly altitudeM: number;
    readonly flightRegime: string | null;
    readonly transitPhase: string | null;
    readonly autopilotActive: boolean;
    readonly craftActive: boolean;
  };
  readonly launchers: readonly WebMcpLauncherState[];
  readonly share: {
    readonly sharedWorldMode: boolean;
    readonly barMounted: boolean;
    readonly screenshotControlMounted: boolean;
    readonly liveLocationControlMounted: boolean;
    readonly liveActive: boolean;
    readonly canNativeShare: boolean;
  };
  readonly hostedHealth: WebMcpHostedHealthResult;
}

export interface WebMcpToolOutcomeMap {
  arcward_observe_surroundings: WebMcpObserveSurroundingsResponse;
  arcward_sample_local_grid: AgentLocalGrid;
  arcward_scout_for: WebMcpScoutResponse;
  arcward_move_to: WebMcpMoveResponse;
  arcward_set_locomotion: WebMcpLocomotionResponse;
  arcward_capture_view: WebMcpCapturePayload;
  arcward_probe_reticle: WebMcpProbeResponse;
  arcward_list_world_generators: WebMcpWorldGeneratorsResponse;
  arcward_plan_route: WebMcpPlanRouteResponse;
  arcward_get_environment_telemetry: WebMcpEnvironmentTelemetryResponse;
  arcward_preview_world_generator: WebMcpPreviewWorldGeneratorResponse;
  arcward_get_world_catalog: WebMcpWorldCatalogResponse;
  arcward_navigate_habitat: WebMcpNavigateHabitatResponse;
  arcward_compare_generators: WebMcpCompareGeneratorsResponse;
  arcward_get_expedition_brief: WebMcpExpeditionBriefResponse;
  arcward_plan_scenic_circuit: WebMcpScenicCircuitResponse;
  arcward_find_landmark_vista: WebMcpLandmarkVistaResponse;
  arcward_get_terrain_profile: WebMcpTerrainProfileResponse;
  arcward_plan_orbital_launch: WebMcpOrbitalLaunchResponse;
  arcward_get_transit_and_caves: WebMcpTransitAndCavesResponse;
  arcward_get_session_capabilities: WebMcpSessionCapabilitiesResponse;
}

export type WebMcpToolName = keyof WebMcpToolOutcomeMap;

export interface WebMcpController {
  readonly tools: readonly WebMcpToolDefinition[];
  readonly paused: boolean;
  readonly registeredWithBrowser: boolean;
  setPaused(paused: boolean): void;
  invoke(name: string, args?: Record<string, unknown>): Promise<WebMcpToolResult>;
  status(): WebMcpStatusDetail;
  stop(): void;
}
