// Pure deterministic Flight Autopilot session model, kinematics integrator, and hotkey/yield
// guards for `?flags=flight-autopilot` (#331, #2219). Zero DOM or worker side effects.
import {
  absS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  CRUISE_AGL_PRESETS_M,
  CRUISE_SPEED_PRESETS_MPS,
  type CruiseAltitudePreset,
  CYLINDER_MAX_ALTITUDE_FRAC,
  createFlightAutopilotState,
  type FlightAutopilotHeightSampler,
  type FlightAutopilotMode,
  type FlightAutopilotState,
  type FlightAutopilotTarget,
  type FlightAutopilotWaypoint,
  resetFlightAutopilotState,
  stepFlightAutopilot,
} from '@arcward/sim';

/** Collision-free keyboard shortcut code for opening/closing the Flight Autopilot panel (`Alt+Shift+=`). */
export const FLIGHT_AUTOPILOT_HOTKEY_CODE = 'Equal';
/** Human-readable shortcut badge. */
export const FLIGHT_AUTOPILOT_HOTKEY_LABEL = 'Alt+Shift+=';
/** Pointer drag threshold (CSS px) that immediately disengages autopilot for manual camera control. */
export const AUTOPILOT_DRAG_YIELD_PX = 8;
/** Strict closed O'Neill cylinder altitude ceiling fraction (`<= 0.85 * R`). */
export const FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC = CYLINDER_MAX_ALTITUDE_FRAC;
/** Near-axis cruise altitude fraction on closed O'Neill cylinders (`0.72 * R`). */
export const FLIGHT_AUTOPILOT_AXIS_FRAC = 0.72;
/** Open-ring target altitude for the M6 Orbital Climb ascent profile, metres. */
export const FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M = 50_000;
/** Fraction of open-ring orbital climb target altitude at which M6 Orbital Handoff is armed. */
export const FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC = 0.96;
/** Passive DOM CustomEvent name emitted by `?flags=craft` flight-envelope telemetry bridge (`#3410`). */
export const FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';
/** Supported terrain-contour target AGL choices (metres, clamped `<= 0.85 * R` on closed cylinders). */
export const FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS = Object.freeze([
  80, 140, 240, 360, 500,
] as const);
export const FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M = 140;
export const FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M = 80;
export const FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M = 500;
/** Minimum vertical clearance (m) maintained above water (h = 0) and terrain/canopy crests. */
export const FLIGHT_AUTOPILOT_MIN_CLEARANCE_M = 18;
/** Forward lookahead horizon (s) for terrain-clearance crest clamping during autopilot steps. */
const TERRAIN_LOOKAHEAD_S = 1.5;

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const RAD_TO_DEG = 180 / Math.PI;

const MANUAL_OVERRIDE_KEY_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

export type FlightAutopilotPresetId =
  | 'off'
  | 'low-skim'
  | 'scenic'
  | 'horizon'
  | 'orbit'
  | 'circuit'
  | 'orbital-climb';

export type FlightAutopilotOrbitalClimbPhase =
  | 'idle'
  | 'aero-climb'
  | 'rcs-transition'
  | 'orbital-handoff'
  | 'cylinder-ceiling';

export interface FlightAutopilotOrbitalClimbStatus {
  readonly active: boolean;
  readonly phase: FlightAutopilotOrbitalClimbPhase;
  readonly targetAltM: number;
  readonly progress01: number;
  readonly handoffReady: boolean;
  readonly cylinderClamped: boolean;
  readonly statusLabel: string;
}

export type FlightAutopilotCraftRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface FlightAutopilotCraftEnvelopeSnapshot {
  readonly regime: FlightAutopilotCraftRegime;
  readonly altitudeM: number;
  readonly aeroAuthority: number;
  readonly rcsAuthority: number;
  readonly localGravityG: number;
  readonly orbitalHandoffReady: boolean;
  readonly isOneillCylinder: boolean;
  readonly ceilingExceeded: boolean;
  readonly overOptionBWindow: boolean;
  readonly landingSafe: boolean;
  readonly landingWarning: string | null;
}

export type FlightAutopilotAltitudePresetId = 'low-180' | 'vista-650' | 'high-1600' | 'axis-072r';

export type FlightAutopilotHeadingSnapId = 'spinward' | 'rim-plus' | 'anti-spin' | 'rim-minus';

export type FlightAutopilotYieldReason =
  | 'manual-mode'
  | 'manual-key'
  | 'pointer-drag'
  | 'escape'
  | 'ring-change'
  | 'stop';

export interface FlightAutopilotAltitudePresetMeta {
  readonly id: FlightAutopilotAltitudePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly baseAglM: number | null;
  readonly cylinderFrac?: number;
  readonly cylinderOnly?: boolean;
}

export const FLIGHT_AUTOPILOT_ALTITUDE_PRESETS: readonly FlightAutopilotAltitudePresetMeta[] =
  Object.freeze([
    {
      id: 'low-180',
      label: 'Low 180 m',
      shortLabel: 'Low 180 m',
      description: 'Low scenic glide over valleys, rivers & coastlines',
      baseAglM: 180,
    },
    {
      id: 'vista-650',
      label: 'Vista 650 m',
      shortLabel: 'Vista 650 m',
      description: 'Mid-high panoramic altitude across regions & biomes',
      baseAglM: 650,
    },
    {
      id: 'high-1600',
      label: 'High 1,600 m',
      shortLabel: 'High 1,600 m',
      description: 'High-altitude horizon vista (clamped <= 0.85 R on cylinders)',
      baseAglM: 1600,
    },
    {
      id: 'axis-072r',
      label: 'Axis 0.72 R',
      shortLabel: 'Axis 0.72 R',
      description: 'Low-G near-axis cruise inside closed O’Neill cylinders',
      baseAglM: null,
      cylinderFrac: FLIGHT_AUTOPILOT_AXIS_FRAC,
      cylinderOnly: true,
    },
  ]);

export interface FlightAutopilotHeadingSnapMeta {
  readonly id: FlightAutopilotHeadingSnapId;
  readonly label: string;
  readonly shortLabel: string;
  readonly headingDeg: number;
  readonly headingRad: number;
  readonly description: string;
}

export const FLIGHT_AUTOPILOT_HEADING_SNAPS: readonly FlightAutopilotHeadingSnapMeta[] =
  Object.freeze([
    {
      id: 'spinward',
      label: 'Spinward 0°',
      shortLabel: 'Spinward 0°',
      headingDeg: 0,
      headingRad: 0,
      description: 'Cruise spinward (+s) along the ring circumference',
    },
    {
      id: 'rim-plus',
      label: '+Rim 90°',
      shortLabel: '+Rim 90°',
      headingDeg: 90,
      headingRad: Math.PI * 0.5,
      description: 'Cruise cross-ring toward +Rim (+u)',
    },
    {
      id: 'anti-spin',
      label: 'Anti-Spin 180°',
      shortLabel: 'Anti-Spin 180°',
      headingDeg: 180,
      headingRad: Math.PI,
      description: 'Cruise anti-spinward (-s) along the ring circumference',
    },
    {
      id: 'rim-minus',
      label: '-Rim 270°',
      shortLabel: '-Rim 270°',
      headingDeg: 270,
      headingRad: -Math.PI * 0.5,
      description: 'Cruise cross-ring toward -Rim (-u)',
    },
  ]);

export interface FlightAutopilotOneillCorridorStatus {
  readonly supported: boolean;
  readonly bandPairs: number;
  readonly stripKind: 'land' | 'window' | 'open';
  readonly stripIndex: number;
  readonly stripLabel: string;
  readonly layoutLabel: string;
  readonly guardStatus: 'steering' | 'armed' | 'off' | 'n/a';
  readonly guardLabel: string;
}

export interface FlightAutopilotPresetMeta {
  readonly id: FlightAutopilotPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly altitudePreset?: CruiseAltitudePreset;
  readonly targetAglM: number;
  readonly targetSpeedMps: number;
}

export const FLIGHT_AUTOPILOT_PRESETS: readonly FlightAutopilotPresetMeta[] = Object.freeze([
  {
    id: 'off',
    label: 'Off',
    shortLabel: 'Off',
    description: 'Manual flight control',
    targetAglM: 0,
    targetSpeedMps: 0,
  },
  {
    id: 'low-skim',
    label: 'Low Skim (35 m)',
    shortLabel: 'Low Skim 35 m',
    description: 'Terrain-hugging valley & coastline flight with forward cliff avoidance',
    altitudePreset: 'low-skim',
    targetAglM: CRUISE_AGL_PRESETS_M['low-skim'],
    targetSpeedMps: CRUISE_SPEED_PRESETS_MPS['low-skim'],
  },
  {
    id: 'scenic',
    label: 'Scenic Cruise (240 m)',
    shortLabel: 'Scenic 240 m',
    description: 'Balanced mid-altitude terrain-following tour over ridges and oceans',
    altitudePreset: 'scenic',
    targetAglM: CRUISE_AGL_PRESETS_M.scenic,
    targetSpeedMps: CRUISE_SPEED_PRESETS_MPS.scenic,
  },
  {
    id: 'horizon',
    label: 'Horizon Cruise (900 m)',
    shortLabel: 'Horizon 900 m',
    description: 'High-speed panoramic cruise showing the full curving ring or cylinder arch',
    altitudePreset: 'horizon',
    targetAglM: CRUISE_AGL_PRESETS_M.horizon,
    targetSpeedMps: CRUISE_SPEED_PRESETS_MPS.horizon,
  },
  {
    id: 'orbit',
    label: 'Orbit Here',
    shortLabel: 'Orbit Here',
    description: 'Smooth circular sightseeing loiter around your current position',
    targetAglM: 180,
    targetSpeedMps: 65,
  },
  {
    id: 'circuit',
    label: '4-Stop Scenic Circuit',
    shortLabel: 'Circuit 4-Stop',
    description: 'Wrap-safe 4-waypoint generator tour with Option B land-strip safety',
    targetAglM: 180,
    targetSpeedMps: 90,
  },
  {
    id: 'orbital-climb',
    label: 'Orbital Climb (50 km)',
    shortLabel: 'Orbital Climb',
    description:
      'High-rate atmospheric-to-RCS climb to M6 Orbital Handoff (clamped <= 0.85 R on cylinders)',
    targetAglM: FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M,
    targetSpeedMps: 360,
  },
]);

export interface FlightAutopilotCircuitWaypoint extends FlightAutopilotWaypoint {
  readonly label: string;
}

export interface FlightAutopilotCircuitPlan {
  readonly generatorId: string;
  readonly title: string;
  readonly waypoints: readonly FlightAutopilotCircuitWaypoint[];
}

export interface FlightAutopilotCircuitStatus {
  readonly active: boolean;
  readonly generatorId: string;
  readonly title: string;
  readonly stopIndex: number;
  readonly stopNumber: number;
  readonly stopCount: number;
  readonly stopLabel: string;
  readonly lapNumber: number;
  readonly completedLaps: number;
  readonly loop: boolean;
  readonly completed: boolean;
  readonly distanceToStopM: number;
  readonly readoutLabel: string;
}

interface CircuitGeneratorProfile {
  readonly title: string;
  readonly stops: readonly [string, string, string, string];
  readonly defaultAglM: number;
  readonly speedMps: number;
}

const CIRCUIT_GENERATOR_PROFILES: Readonly<Record<string, CircuitGeneratorProfile>> = {
  'ring-v1': {
    title: 'Ringworld 4-Stop Ridge & Bay Circuit',
    stops: ['Coastal Bay Leg', 'Highland Ridge Crest', 'River Valley Sweep', 'Sunlit Arch Return'],
    defaultAglM: 180,
    speedMps: 90,
  },
  'archipelago-v1': {
    title: 'Archipelago Island-Hop Circuit',
    stops: ['Turquoise Lagoon', 'Volcanic Atoll Peak', 'Coral Reef Channel', 'Deep Basin Return'],
    defaultAglM: 140,
    speedMps: 85,
  },
  'canyon-rift-v1': {
    title: 'Canyon Rift Gorge Circuit',
    stops: ['Sandstone Rim', 'Mesa Plateau Crest', 'Tectonic River Gorge', 'Escarpment Return'],
    defaultAglM: 200,
    speedMps: 92,
  },
  'alpine-fjord-v1': {
    title: 'Alpine Fjord & Cirque Circuit',
    stops: [
      'Sapphire Fjord Inlet',
      'Snowy Cirque Ridge',
      'Hanging Tarn Basin',
      'Glacier Wall Return',
    ],
    defaultAglM: 220,
    speedMps: 92,
  },
  'terraced-garden-v1': {
    title: 'Terraced Garden Canal Circuit',
    stops: [
      'Grand Axial Canal',
      'Upper Terrace Steps',
      'Orchard Feeder Run',
      'Pastoral Basin Return',
    ],
    defaultAglM: 150,
    speedMps: 82,
  },
  'volcanic-caldera-v1': {
    title: 'Volcanic Caldera Rim Circuit',
    stops: [
      'Obsidian Crater Rim',
      'Turquoise Caldera Lake',
      'Geothermal Vent Shelf',
      'Basalt Ridge Return',
    ],
    defaultAglM: 210,
    speedMps: 92,
  },
  'coral-atoll-v1': {
    title: 'Coral Atoll Barrier Circuit',
    stops: ['Emerald Shoal Run', 'White-Sand Motu Arc', 'Tidal Reef Pass', 'Lagoon Horizon Return'],
    defaultAglM: 120,
    speedMps: 82,
  },
  'desert-dunes-v1': {
    title: 'Desert Erg & Oasis Circuit',
    stops: ['Barchan Dune Crest', 'Sandstone Yardangs', 'Emerald Oasis Basin', 'Star-Dune Return'],
    defaultAglM: 160,
    speedMps: 88,
  },
  'glacial-icecap-v1': {
    title: 'Glacial Icecap & Nunatak Circuit',
    stops: [
      'Calving Ice-Shelf Bay',
      'Granite Nunatak Peak',
      'Meltwater Outlet Gorge',
      'Polar Dome Return',
    ],
    defaultAglM: 210,
    speedMps: 92,
  },
  'fist-of-god-v1': {
    title: 'Fist-of-God Spire Circuit',
    stops: [
      'Crater Rim Approach',
      'Fist-of-God Spire Flank',
      'Ejecta Fan Valley',
      'Moat Basin Return',
    ],
    defaultAglM: 260,
    speedMps: 100,
  },
  'karst-towers-v1': {
    title: 'Karst Spire & River Circuit',
    stops: [
      'Jade River Bend',
      'Limestone Spire Cluster',
      'Doline Sinkhole Pool',
      'Misty Valley Return',
    ],
    defaultAglM: 190,
    speedMps: 86,
  },
  'braided-delta-v1': {
    title: 'Braided River Delta Circuit',
    stops: ['Sandbar Shoals', 'Interlacing Channels', 'Oxbow Backwater', 'Alluvial Bluff Return'],
    defaultAglM: 140,
    speedMps: 84,
  },
  'mesa-buttes-v1': {
    title: 'Red-Rock Mesa & Butte Circuit',
    stops: [
      'Terracotta Arroyo Wash',
      'Caprock Tableland',
      'Desert Oasis Bend',
      'Monument Rim Return',
    ],
    defaultAglM: 190,
    speedMps: 90,
  },
  'basalt-columns-v1': {
    title: 'Basalt Columns & Sea-Stack Circuit',
    stops: [
      'Hexagonal Sea-Cliff',
      'Causeway Terrace',
      'Tidal Surge Inlet',
      'Headland Stack Return',
    ],
    defaultAglM: 170,
    speedMps: 88,
  },
  'salt-flats-v1': {
    title: 'Salar Salt Flats Mirage Circuit',
    stops: ['Mirror Brine Pan', 'Salt Rim Highland', 'Polygonal Crust Plain', 'Sky-Mirror Return'],
    defaultAglM: 120,
    speedMps: 95,
  },
  'cloud-forest-v1': {
    title: 'Tepui Cloud Forest Circuit',
    stops: [
      'Misty Jungle Valley',
      'Tabletop Tepui Summit',
      'Waterfall Plunge Pool',
      'Canopy Gorge Return',
    ],
    defaultAglM: 210,
    speedMps: 90,
  },
  'badlands-hoodoos-v1': {
    title: 'Painted Badlands & Hoodoos Circuit',
    stops: ['Terracotta Arroyo', 'Fluted Hoodoo Spires', 'Painted Rim Terrace', 'Red-Rock Return'],
    defaultAglM: 190,
    speedMps: 90,
  },
  'glacial-lagoons-v1': {
    title: 'Iceberg Glacial Lagoons Circuit',
    stops: [
      'Proglacial Lagoon',
      'Calving Glacier Wall',
      'Braided Outwash Flat',
      'Barrier Spit Return',
    ],
    defaultAglM: 185,
    speedMps: 90,
  },
  'oneill-habitat-v1': {
    title: "O'Neill Continuous Cylinder Circuit",
    stops: [
      'Valley Floor Glide',
      'Mid-Cylinder Curve',
      'End-Cap Approach',
      'Opposite Ridge Return',
    ],
    defaultAglM: 180,
    speedMps: 85,
  },
  'topopolis-v1': {
    title: "O'Neill Continuous Cylinder Circuit",
    stops: [
      'Valley Floor Glide',
      'Mid-Cylinder Curve',
      'End-Cap Approach',
      'Opposite Ridge Return',
    ],
    defaultAglM: 180,
    speedMps: 85,
  },
  'oneill-banded-v1': {
    title: "O'Neill Option B Land-Strip Circuit",
    stops: ['Land Strip 1 South', 'Land Strip 1 Rim', 'Land Strip 1 North', 'Land Strip 1 Center'],
    defaultAglM: 180,
    speedMps: 85,
  },
  'sea-stacks-v1': {
    title: 'Sea-Stacks & Archway Circuit',
    stops: ['Chalk Stack Pillars', 'Sea-Arch Channel', 'Tidal Surf Shelf', 'Headland Cliff Return'],
    defaultAglM: 150,
    speedMps: 86,
  },
  'limestone-cenotes-v1': {
    title: 'Limestone Cenotes & Sinkhole Circuit',
    stops: [
      'Emerald Cenote Ring',
      'Karst Sinkhole Rim',
      'Canopy Terrace Run',
      'Underground Basin Return',
    ],
    defaultAglM: 165,
    speedMps: 86,
  },
  'mangrove-deltas-v1': {
    title: 'Mangrove Deltas & Tidal Canopy Circuit',
    stops: [
      'Tidal Root-Channel Run',
      'Delta Hammock Ridge',
      'Sheltered Backwater Lagoon',
      'Estuary Canopy Return',
    ],
    defaultAglM: 135,
    speedMps: 82,
  },
  'obsidian-steppes-v1': {
    title: 'Obsidian Steppes & Volcanic Rift Circuit',
    stops: [
      'Black-Glass Terrace Run',
      'Basalt Rift Escarpment',
      'Geothermal Fissure Basin',
      'Obsidian Plateau Return',
    ],
    defaultAglM: 185,
    speedMps: 92,
  },
  'bioluminescent-fjords-v1': {
    title: 'Bioluminescent Fjords & Sea-Glow Circuit',
    stops: [
      'Luminous Fjord Narrows',
      'Hanging Meltwater Bench',
      'Phosphor Twilight Cove',
      'Glacial Sea-Cliff Return',
    ],
    defaultAglM: 175,
    speedMps: 88,
  },
  'redwood-calderas-v1': {
    title: 'Redwood Calderas & Misty Basin Circuit',
    stops: [
      'Giant Redwood Canopy Run',
      'Volcanic Caldera Rim',
      'Thermal Cedar Ravine',
      'Misty Crater Lake Return',
    ],
    defaultAglM: 195,
    speedMps: 86,
  },
};

export const FLIGHT_AUTOPILOT_CIRCUIT_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(CIRCUIT_GENERATOR_PROFILES),
);

/** Returns true when `generatorId` has a bespoke curated autopilot cruise & circuit profile. */
export function hasCuratedAutopilotGenerator(generatorId?: string): boolean {
  const normalized =
    typeof generatorId === 'string' && generatorId.trim().length > 0
      ? generatorId.trim().toLowerCase()
      : DEFAULT_WORLD_GENERATOR;
  return Object.hasOwn(CIRCUIT_GENERATOR_PROFILES, normalized);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Overflow-safe wrapped along-ring coordinate in `[0, circumferenceM)`. */
export function wrapAutopilotAbsS(pos: RingPos, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  const tiles = circumferenceM * INV_TILE_BASE;
  if (tiles > 0 && Number.isFinite(tiles)) {
    const wrapped = floorMod(
      floorMod(pos.ts0, tiles) * TILE_BASE_M + floorMod(pos.s, circumferenceM),
      circumferenceM,
    );
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const raw = absS(pos);
  return Number.isFinite(raw) ? floorMod(raw, circumferenceM) : 0;
}

function safeSampleHeight(
  sampleHeightM: FlightAutopilotHeightSampler | null | undefined,
  ts0: number,
  s: number,
  u: number,
): number {
  if (!sampleHeightM) return 0;
  try {
    const h = sampleHeightM(ts0, s, u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

/** Resolves generator-aware cruise defaults (title, AGL, speed) with deterministic 27+ fallback. */
export function resolveAutopilotGeneratorDefaults(
  spec: { readonly generator?: string } | null | undefined,
): {
  readonly generatorId: string;
  readonly curated: boolean;
  readonly title: string;
  readonly defaultAglM: number;
  readonly speedMps: number;
} {
  const rawGen = (
    typeof spec?.generator === 'string' && spec.generator.trim().length > 0
      ? spec.generator
      : DEFAULT_WORLD_GENERATOR
  )
    .trim()
    .toLowerCase();
  const known = Object.hasOwn(CIRCUIT_GENERATOR_PROFILES, rawGen)
    ? CIRCUIT_GENERATOR_PROFILES[rawGen]
    : undefined;
  if (known) {
    return {
      generatorId: rawGen,
      curated: true,
      title: known.title,
      defaultAglM: known.defaultAglM,
      speedMps: known.speedMps,
    };
  }
  const pretty = rawGen
    .replace(/-v\d+$/i, '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return {
    generatorId: rawGen,
    curated: false,
    title: `${pretty || 'Ringworld'} Scenic Circuit`,
    defaultAglM: 180,
    speedMps: 88,
  };
}

export interface FlightAutopilotKeyEvent {
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly code: string;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export interface FlightAutopilotPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

export interface FlightAutopilotTelemetry {
  readonly preset: FlightAutopilotPresetId;
  readonly active: boolean;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly targetAglM: number;
  readonly altitudePresetId: FlightAutopilotAltitudePresetId | null;
  readonly speedMps: number;
  readonly headingDeg: number;
  readonly headingSnapId: FlightAutopilotHeadingSnapId | null;
  readonly bankDeg: number;
  readonly activeGuards: readonly string[];
  readonly stayOnLandStrip: boolean;
  readonly supportsLandStrip: boolean;
  readonly corridor: FlightAutopilotOneillCorridorStatus;
  readonly contourFollow: boolean;
  readonly contourFollowActive: boolean;
  readonly contourTargetAglM: number;
  readonly contourBadgeLabel: string;
  readonly circuit: FlightAutopilotCircuitStatus;
  readonly orbital: FlightAutopilotOrbitalClimbStatus;
  readonly craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null;
}

export interface FlightAutopilotSession {
  preset: FlightAutopilotPresetId;
  pos: RingPos;
  yawRad: number;
  pitchRad: number;
  speedMps: number;
  verticalSpeedMps: number;
  desiredHeadingRad: number;
  altitudePresetId: FlightAutopilotAltitudePresetId | null;
  targetAglOverrideM: number | null;
  headingSnapId: FlightAutopilotHeadingSnapId | null;
  orbitTarget: FlightAutopilotTarget | null;
  stayOnLandStrip: boolean;
  contourFollow: boolean;
  contourTargetAglM: number;
  contourAglExplicit: boolean;
  circuitLoop: boolean;
  circuitPlan: FlightAutopilotCircuitPlan | null;
  guidance: FlightAutopilotState;
  lastGroundH: number;
  craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function wrapAngleRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= TWO_PI;
  while (x < -Math.PI) x += TWO_PI;
  return x;
}

/** Looks up metadata for a flight autopilot preset ID. */
export function getFlightAutopilotPreset(id: FlightAutopilotPresetId): FlightAutopilotPresetMeta {
  for (const p of FLIGHT_AUTOPILOT_PRESETS) {
    if (p.id === id) return p;
  }
  return FLIGHT_AUTOPILOT_PRESETS[0] as FlightAutopilotPresetMeta;
}

/**
 * Normalizes O'Neill Option B cylinder band pairs so even (`bands: 6`), odd (`bands: 3`),
 * and defaulted `oneill-banded-v1` (omitted `bands`) all resolve consistently to `3` pairs (`3L+3W`),
 * while explicit Option A (`bands < 2`) and open rings (`ends !== 'caps'`) resolve to `0`.
 */
export function resolveOneillBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const fallbackBands =
    typeof spec.generator === 'string' && spec.generator.trim().toLowerCase() === 'oneill-banded-v1'
      ? 6
      : 1;
  const raw =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? spec.bands : fallbackBands;
  if (!Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when the active habitat is a closed O'Neill Option B banded cylinder (`ends === 'caps'` and
 * effective `bands >= 2`, including defaulted `oneill-banded-v1`), where "Stay on Land Strip" applies.
 */
export function supportsLandStripGuard(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): boolean {
  return resolveOneillBandPairs(spec) > 0;
}

/**
 * Computes the live O'Neill Option B strip corridor readout (Land vs Glass Window strip, 1-based
 * strip index, normalized `NL+NW` layout, and corridor-guard status) matching `@arcward/sim`.
 */
export function resolveOneillStripCorridor(
  spec:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & { readonly generator?: string })
    | null
    | undefined,
  pos: RingPos,
  stayOnLandStrip: boolean,
  guardActive: boolean,
): FlightAutopilotOneillCorridorStatus {
  const bandPairs = resolveOneillBandPairs(spec);
  if (bandPairs <= 0 || !spec) {
    return {
      supported: false,
      bandPairs: 0,
      stripKind: 'open',
      stripIndex: 0,
      stripLabel: 'Open Ring',
      layoutLabel: 'Open',
      guardStatus: 'n/a',
      guardLabel: 'Open habitat',
    };
  }
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 20_480;
  const f = wrapAutopilotAbsS(pos, C) / C;
  const pairFloat = f * bandPairs;
  const pairIdx = Math.floor(pairFloat) % bandPairs;
  const phase = pairFloat - Math.floor(pairFloat);
  const stripKind: 'land' | 'window' = phase < 0.5 ? 'land' : 'window';
  const stripIndex = pairIdx + 1;
  const layoutLabel = `${bandPairs}L+${bandPairs}W`;
  const stripLabel =
    stripKind === 'land'
      ? `Land Strip ${stripIndex}/${bandPairs}`
      : `Glass Window Strip ${stripIndex}/${bandPairs}`;

  let guardStatus: 'steering' | 'armed' | 'off';
  let guardLabel: string;
  if (!stayOnLandStrip) {
    guardStatus = 'off';
    guardLabel = 'Corridor guard off (free window flight)';
  } else if (guardActive) {
    guardStatus = 'steering';
    guardLabel = 'Corridor guard steering back to Land Strip';
  } else if (stripKind === 'window') {
    guardStatus = 'armed';
    guardLabel = 'Corridor guard armed (will steer into Land Strip)';
  } else {
    guardStatus = 'armed';
    guardLabel = 'Corridor guard armed (inside habitable Land Strip)';
  }

  return {
    supported: true,
    bandPairs,
    stripKind,
    stripIndex,
    stripLabel,
    layoutLabel,
    guardStatus,
    guardLabel,
  };
}

/** Looks up metadata for a 1-click altitude preset ID. */
export function getFlightAutopilotAltitudePreset(
  id: FlightAutopilotAltitudePresetId,
): FlightAutopilotAltitudePresetMeta {
  for (const preset of FLIGHT_AUTOPILOT_ALTITUDE_PRESETS) {
    if (preset.id === id) return preset;
  }
  return FLIGHT_AUTOPILOT_ALTITUDE_PRESETS[0] as FlightAutopilotAltitudePresetMeta;
}

/** Looks up metadata for a cardinal heading snap ID. */
export function getFlightAutopilotHeadingSnap(
  id: FlightAutopilotHeadingSnapId,
): FlightAutopilotHeadingSnapMeta {
  for (const snap of FLIGHT_AUTOPILOT_HEADING_SNAPS) {
    if (snap.id === id) return snap;
  }
  return FLIGHT_AUTOPILOT_HEADING_SNAPS[0] as FlightAutopilotHeadingSnapMeta;
}

/** Clamps a target autopilot altitude safely (`<= 0.85 * R` on closed O'Neill cylinders). */
export function clampAutopilotAltitudeM(
  targetM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const safeTarget = Number.isFinite(targetM) ? Math.max(10, targetM) : 180;
  if (spec?.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderM = Math.max(
      10,
      Math.floor(spec.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC),
    );
    return Math.min(safeTarget, maxCylinderM);
  }
  return safeTarget;
}

/**
 * Resolves the target altitude for the M6 `orbital-climb` ascent profile: `50,000 m` on open
 * Ringworlds, strictly clamped `<= 0.85 * R` on closed O'Neill cylinders.
 */
export function resolveOrbitalClimbTargetAltM(
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  return clampAutopilotAltitudeM(FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M, spec);
}

const VALID_CRAFT_REGIMES = new Set<FlightAutopilotCraftRegime>([
  'surface-aero',
  'stratosphere-blend',
  'exosphere-rcs',
  'orbital-handoff',
  'oneill-axial-lowg',
]);

/**
 * Validates and normalizes an incoming `arcward:craft-flight-envelope` event detail (`#3410`)
 * into a safe immutable snapshot, returning `null` for malformed payloads.
 */
export function sanitizeCraftEnvelopeSnapshot(
  detail: unknown,
): FlightAutopilotCraftEnvelopeSnapshot | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const regime = ownProp(d, 'regime');
  if (
    typeof regime !== 'string' ||
    !VALID_CRAFT_REGIMES.has(regime as FlightAutopilotCraftRegime)
  ) {
    return null;
  }
  const rawAltitude = ownProp(d, 'altitudeM');
  const rawAero = ownProp(d, 'aeroAuthority');
  const rawRcs = ownProp(d, 'rcsAuthority');
  const rawGrav = ownProp(d, 'localGravityG');
  const rawWarn = ownProp(d, 'landingWarning');
  const altitudeM =
    typeof rawAltitude === 'number' && Number.isFinite(rawAltitude) ? Math.max(0, rawAltitude) : 0;
  const aeroAuthority =
    typeof rawAero === 'number' && Number.isFinite(rawAero) ? clamp(rawAero, 0, 1) : 0;
  const rcsAuthority =
    typeof rawRcs === 'number' && Number.isFinite(rawRcs)
      ? clamp(rawRcs, 0, 1)
      : clamp(1 - aeroAuthority, 0, 1);
  const localGravityG =
    typeof rawGrav === 'number' && Number.isFinite(rawGrav) ? clamp(rawGrav, 0, 5) : 1;
  const landingWarning =
    typeof rawWarn === 'string' && rawWarn.trim().length > 0 ? rawWarn.trim() : null;

  return {
    regime: regime as FlightAutopilotCraftRegime,
    altitudeM,
    aeroAuthority,
    rcsAuthority,
    localGravityG,
    orbitalHandoffReady: ownProp(d, 'orbitalHandoffReady') === true,
    isOneillCylinder: ownProp(d, 'isOneillCylinder') === true,
    ceilingExceeded: ownProp(d, 'ceilingExceeded') === true,
    overOptionBWindow: ownProp(d, 'overOptionBWindow') === true,
    landingSafe: ownProp(d, 'landingSafe') !== false,
    landingWarning,
  };
}

/**
 * Formats a compact, human-readable label for a craft flight-envelope regime (`#3410`).
 */
export function formatCraftRegimeLabel(regime: FlightAutopilotCraftRegime): string {
  switch (regime) {
    case 'surface-aero':
      return 'Surface Aero';
    case 'stratosphere-blend':
      return 'Aero/RCS Blend';
    case 'exosphere-rcs':
      return 'Exosphere RCS';
    case 'orbital-handoff':
      return 'Orbital Handoff';
    case 'oneill-axial-lowg':
      return 'Axial Low-G';
  }
}

/** Computes live M6 Orbital Climb ascent phase, progress, and cylinder ceiling status. */
export function resolveOrbitalClimbStatus(
  active: boolean,
  altitudeM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
  craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null = null,
): FlightAutopilotOrbitalClimbStatus {
  const isCylinder = spec?.ends === 'caps';
  const targetAltM = resolveOrbitalClimbTargetAltM(spec);
  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const progress01 = clamp(safeAlt / Math.max(1, targetAltM), 0, 1);
  const handoffReady =
    !isCylinder &&
    (Boolean(craftEnvelope?.orbitalHandoffReady) ||
      progress01 >= FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC);

  if (!active) {
    return {
      active: false,
      phase: 'idle',
      targetAltM,
      progress01,
      handoffReady,
      cylinderClamped: isCylinder,
      statusLabel: isCylinder
        ? `Closed Cylinder Cap · <= ${targetAltM.toLocaleString('en-US')} m (0.85 R)`
        : `Standby · M6 Handoff Target ${(targetAltM / 1000).toFixed(0)} km`,
    };
  }

  if (isCylinder) {
    const atCeiling = progress01 >= 0.96;
    return {
      active: true,
      phase: atCeiling ? 'cylinder-ceiling' : 'aero-climb',
      targetAltM,
      progress01,
      handoffReady: false,
      cylinderClamped: true,
      statusLabel: atCeiling
        ? `Cylinder Ceiling 0.85 R · ${Math.round(safeAlt).toLocaleString('en-US')} / ${targetAltM.toLocaleString('en-US')} m`
        : `Interior Climb · ${Math.round(safeAlt).toLocaleString('en-US')} / ${targetAltM.toLocaleString('en-US')} m (0.85 R cap)`,
    };
  }

  if (handoffReady) {
    return {
      active: true,
      phase: 'orbital-handoff',
      targetAltM,
      progress01,
      handoffReady: true,
      cylinderClamped: false,
      statusLabel: `Orbital Handoff Ready · ${(safeAlt / 1000).toFixed(1)} km (M6 Launch Window)`,
    };
  }

  const inRcsTransition =
    progress01 >= 0.45 ||
    craftEnvelope?.regime === 'stratosphere-blend' ||
    craftEnvelope?.regime === 'exosphere-rcs';
  return {
    active: true,
    phase: inRcsTransition ? 'rcs-transition' : 'aero-climb',
    targetAltM,
    progress01,
    handoffReady: false,
    cylinderClamped: false,
    statusLabel: inRcsTransition
      ? `RCS Transition · ${(safeAlt / 1000).toFixed(1)} / ${(targetAltM / 1000).toFixed(0)} km`
      : `Aero Ascent · ${(safeAlt / 1000).toFixed(1)} / ${(targetAltM / 1000).toFixed(0)} km`,
  };
}

/** Resolves a 1-click altitude preset to target meters, clamped strictly `<= 0.85 * R` on cylinders. */
export function resolveAutopilotAltitudePresetM(
  id: FlightAutopilotAltitudePresetId,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const meta = getFlightAutopilotAltitudePreset(id);
  if (meta.cylinderFrac !== undefined) {
    if (spec?.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
      return clampAutopilotAltitudeM(Math.round(spec.radiusM * meta.cylinderFrac), spec);
    }
    return clampAutopilotAltitudeM(1600, spec);
  }
  return clampAutopilotAltitudeM(meta.baseAglM ?? 180, spec);
}

/** Returns the altitude presets visible for the active habitat (`Axis 0.72 R` on closed cylinders only). */
export function getVisibleAltitudePresets(
  spec: Pick<RingSpec, 'ends'> | null | undefined,
): readonly FlightAutopilotAltitudePresetMeta[] {
  const isCylinder = spec?.ends === 'caps';
  return FLIGHT_AUTOPILOT_ALTITUDE_PRESETS.filter((p) => !p.cylinderOnly || isCylinder);
}

/** Applies a 1-click altitude preset to an autopilot session, returning the clamped target meters. */
export function applyAutopilotAltitudePreset(
  session: FlightAutopilotSession,
  id: FlightAutopilotAltitudePresetId,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const targetM = resolveAutopilotAltitudePresetM(id, spec);
  session.altitudePresetId = id;
  session.targetAglOverrideM = targetM;
  if (session.orbitTarget) {
    session.orbitTarget = {
      ...session.orbitTarget,
      pos: {
        ...session.orbitTarget.pos,
        h: targetM,
      },
    };
  }
  return targetM;
}

/** Snaps an autopilot session's desired cruise heading to a cardinal ring direction (`0°/90°/180°/270°`). */
export function applyAutopilotHeadingSnap(
  session: FlightAutopilotSession,
  id: FlightAutopilotHeadingSnapId,
): FlightAutopilotHeadingSnapMeta {
  const snap = getFlightAutopilotHeadingSnap(id);
  session.headingSnapId = snap.id;
  session.desiredHeadingRad = snap.headingRad;
  return snap;
}

/**
 * Collision-free hotkey guard: strictly `Alt+Shift+=` (`Equal`), rejecting bare `Equal`,
 * `Shift+Equal`, `Ctrl/Meta` chords, repeats, and IME composition.
 */
export function shouldToggleFlightAutopilotKey(e: FlightAutopilotKeyEvent): boolean {
  if (e.repeat || e.isComposing || e.keyCode === 229) return false;
  return (
    e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === FLIGHT_AUTOPILOT_HOTKEY_CODE
  );
}

/**
 * True when a manual flight navigation key (`WASD` or Arrow keys, unmodified) is pressed,
 * signalling immediate manual yield from autopilot control.
 */
export function isAutopilotManualOverrideKey(e: FlightAutopilotKeyEvent): boolean {
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.altKey || e.ctrlKey || e.metaKey) return false;
  return MANUAL_OVERRIDE_KEY_CODES.has(e.code);
}

/** True when a canvas pointer drag exceeds the manual-override threshold. */
export function isPointerDragOverThreshold(dx: number, dy: number): boolean {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  return Math.hypot(dx, dy) >= AUTOPILOT_DRAG_YIELD_PX;
}

/** Clamps a terrain-contour AGL target into `[80, 500] m` and `<= 0.85 * R` on closed cylinders. */
export function clampContourAglM(
  aglM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
): number {
  const safe = Number.isFinite(aglM)
    ? clamp(
        Math.round(aglM),
        FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M,
        FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M,
      )
    : FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M;
  return clampAutopilotAltitudeM(safe, spec);
}

/**
 * Builds a deterministic wrap-safe 4-stop scenic circuit tailored to the active generator.
 * On O'Neill Option B cylinders (`bands >= 2`, normalizing even `6` & odd `3` -> `3L+3W`), all 4
 * waypoints sit strictly inside habitable Land Strips (`phase in [0.15, 0.35]`, `|u| <= 0.38 * W`)
 * and altitude targets clamp strictly `<= 0.85 * R`.
 */
export function buildAutopilotScenicCircuit(
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  originPos: RingPos,
  opts: {
    readonly sampleHeightM?: FlightAutopilotHeightSampler | null;
    readonly aglM?: number;
  } = {},
): FlightAutopilotCircuitPlan {
  const rawGen = (
    typeof spec.generator === 'string' && spec.generator.trim().length > 0
      ? spec.generator
      : DEFAULT_WORLD_GENERATOR
  )
    .trim()
    .toLowerCase();
  const profile = (Object.hasOwn(CIRCUIT_GENERATOR_PROFILES, rawGen)
    ? CIRCUIT_GENERATOR_PROFILES[rawGen]
    : undefined) ?? {
    title: `${rawGen.replace(/-v\d+$/i, '').replace(/[-_]+/g, ' ')} 4-Stop Circuit`,
    stops: ['Origin Leg', 'Ridge Crest', 'Valley Sweep', 'Horizon Return'] as const,
    defaultAglM: 180,
    speedMps: 90,
  };
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > TILE_BASE_M
      ? spec.circumferenceM
      : 20_480;
  const halfW = Math.max(400, (Number.isFinite(spec.widthM) ? spec.widthM : 4_000) * 0.5);
  const maxU = spec.ends === 'caps' ? halfW * 0.72 : halfW * 0.84;
  const targetAglM = clampAutopilotAltitudeM(opts.aglM ?? profile.defaultAglM, spec);
  const bandPairs = resolveOneillBandPairs(spec);
  const sampleH = (ts0: number, s: number, u: number): number => {
    if (!opts.sampleHeightM) return 0;
    try {
      const h = opts.sampleHeightM(ts0, s, u);
      return Number.isFinite(h) ? h : 0;
    } catch {
      return 0;
    }
  };

  const makeStop = (
    rawS: number,
    rawU: number,
    label: string,
    aglScale: number,
  ): FlightAutopilotCircuitWaypoint => {
    const wrappedS = floorMod(rawS, C);
    const ts0 = Math.floor(wrappedS * INV_TILE_BASE);
    const s = wrappedS - ts0 * TILE_BASE_M;
    const u = clamp(rawU, -maxU, maxU);
    const groundH = Math.max(0, sampleH(ts0, s, u));
    const legAglM = clampAutopilotAltitudeM(Math.round(targetAglM * aglScale), spec);
    const h = clampAutopilotAltitudeM(groundH + legAglM, spec);
    return {
      label,
      pos: normalisePos({ ts0, s, u, h }, C),
      targetAglM: legAglM,
      targetSpeedMps: profile.speedMps,
      arrivalRadiusM: 180,
    };
  };

  if (bandPairs > 0) {
    // Keep all 4 waypoints strictly inside the nearest habitable Land Strip (`phase in [0.16, 0.34]`)
    // forming a crisp axial-and-circumferential loop along the land corridor.
    const originS = wrapAutopilotAbsS(originPos, C);
    const pairIdx = Math.floor((originS / C) * bandPairs) % bandPairs;
    const stripWidthS = C / bandPairs;
    const baseStripS = pairIdx * stripWidthS;
    const uSpan = Math.min(2_600, maxU * 0.55);
    const baseU = clamp(Number.isFinite(originPos.u) ? originPos.u : 0, -maxU * 0.4, maxU * 0.4);
    const stripNum = pairIdx + 1;
    const waypoints: readonly FlightAutopilotCircuitWaypoint[] = [
      makeStop(
        baseStripS + stripWidthS * 0.2,
        baseU + uSpan * 0.45,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[0]}`,
        0.95,
      ),
      makeStop(
        baseStripS + stripWidthS * 0.34,
        baseU + uSpan * 0.75,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[1]}`,
        1.1,
      ),
      makeStop(
        baseStripS + stripWidthS * 0.32,
        baseU - uSpan * 0.45,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[2]}`,
        1.05,
      ),
      makeStop(
        baseStripS + stripWidthS * 0.18,
        baseU - uSpan * 0.15,
        `Land Strip ${stripNum}/${bandPairs} · ${profile.stops[3]}`,
        1.0,
      ),
    ];
    return { generatorId: rawGen, title: profile.title, waypoints };
  }

  const originS = wrapAutopilotAbsS(originPos, C);
  const safeOriginU = Number.isFinite(originPos.u) ? originPos.u : 0;
  const legS = Math.min(2_200, C * 0.08);
  const legU = Math.min(1_200, maxU * 0.45);
  const waypoints: readonly FlightAutopilotCircuitWaypoint[] = [
    makeStop(originS + legS * 0.55, safeOriginU + legU * 0.35, profile.stops[0], 0.9),
    makeStop(originS + legS * 1.15, safeOriginU + legU * 0.85, profile.stops[1], 1.15),
    makeStop(originS + legS * 1.7, safeOriginU - legU * 0.45, profile.stops[2], 1.05),
    makeStop(originS + legS * 0.35, safeOriginU - legU * 0.65, profile.stops[3], 1.0),
  ];
  return { generatorId: rawGen, title: profile.title, waypoints };
}

/** Builds a shareable Arcward URL capturing active Flight Autopilot circuit & contour settings. */
export function buildAutopilotCircuitShareUrl(
  spec: Pick<RingSpec, 'generator'> & { readonly circumferenceM?: number },
  pos: RingPos,
  opts: {
    readonly baseHref?: string;
    readonly pathname?: string;
    readonly loop?: boolean;
    readonly contourFollow?: boolean;
    readonly contourTargetAglM?: number;
    readonly stopNumber?: number;
  } = {},
): string {
  let url: URL;
  try {
    const candidate = new URL(opts.baseHref ?? 'https://arcward.app/r/');
    url =
      candidate.protocol === 'http:' || candidate.protocol === 'https:'
        ? candidate
        : new URL('https://arcward.app/r/');
  } catch {
    url = new URL('https://arcward.app/r/');
  }
  if (
    typeof opts.pathname === 'string' &&
    opts.pathname.startsWith('/') &&
    !opts.pathname.startsWith('//')
  ) {
    url.pathname = opts.pathname;
  }
  const flags = (url.searchParams.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (!flags.includes('flight-autopilot')) flags.push('flight-autopilot');
  url.searchParams.set('flags', flags.join(','));
  const rawS = absS(pos);
  const safeS = Number.isFinite(rawS)
    ? rawS
    : typeof spec.circumferenceM === 'number' &&
        Number.isFinite(spec.circumferenceM) &&
        spec.circumferenceM > 0
      ? wrapAutopilotAbsS(pos, spec.circumferenceM)
      : 0;
  url.searchParams.set('s', String(Math.round(safeS)));
  url.searchParams.set('u', String(Math.round(Number.isFinite(pos.u) ? pos.u : 0)));
  url.searchParams.set('alt', String(Math.round(Number.isFinite(pos.h) ? pos.h : 0)));
  if (spec.generator && spec.generator !== DEFAULT_WORLD_GENERATOR) {
    url.searchParams.set('generator', spec.generator);
  }
  url.searchParams.set('apMode', 'circuit');
  url.searchParams.set('apLoop', opts.loop === false ? '0' : '1');
  url.searchParams.set('apContour', opts.contourFollow === false ? '0' : '1');
  if (typeof opts.contourTargetAglM === 'number' && Number.isFinite(opts.contourTargetAglM)) {
    url.searchParams.set('apAgl', String(Math.round(opts.contourTargetAglM)));
  }
  if (typeof opts.stopNumber === 'number' && Number.isFinite(opts.stopNumber)) {
    url.searchParams.set('apStop', String(Math.max(1, Math.floor(opts.stopNumber))));
  }
  return url.toString();
}

/** Creates an idle flight autopilot session anchored at the given initial pose. */
export function createFlightAutopilotSession(
  initialPose?: FlightAutopilotPose,
  stayOnLandStrip = true,
): FlightAutopilotSession {
  const pos: RingPos = initialPose?.pos ? { ...initialPose.pos } : { ts0: 0, s: 0, u: 0, h: 40 };
  const yawRad = Number.isFinite(initialPose?.look[0]) ? (initialPose?.look[0] ?? 0) : 0;
  const pitchRad = clamp(
    Number.isFinite(initialPose?.look[1]) ? (initialPose?.look[1] ?? 0) : 0,
    -1.2,
    1.2,
  );
  return {
    preset: 'off',
    pos,
    yawRad,
    pitchRad,
    speedMps: 0,
    verticalSpeedMps: 0,
    desiredHeadingRad: yawRad,
    altitudePresetId: null,
    targetAglOverrideM: null,
    headingSnapId: null,
    orbitTarget: null,
    stayOnLandStrip,
    contourFollow: true,
    contourTargetAglM: FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M,
    contourAglExplicit: false,
    circuitLoop: true,
    circuitPlan: null,
    guidance: createFlightAutopilotState('cruise'),
    lastGroundH: 0,
    craftEnvelope: null,
  };
}

/**
 * Engages (or disengages) an autopilot preset from the player's current pose, computing an
 * orbit center when `'orbit'` is selected, a 4-stop generator circuit when `'circuit'` is
 * selected, and seeding realistic initial cruise airspeed.
 */
export function engageAutopilotPreset(
  session: FlightAutopilotSession,
  preset: FlightAutopilotPresetId,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  currentPose: FlightAutopilotPose,
  sampleHeightM?: FlightAutopilotHeightSampler | null,
): FlightAutopilotSession {
  session.pos = { ...currentPose.pos };
  session.yawRad = wrapAngleRad(Number.isFinite(currentPose.look[0]) ? currentPose.look[0] : 0);
  session.pitchRad = clamp(
    Number.isFinite(currentPose.look[1]) ? currentPose.look[1] : 0,
    -1.2,
    1.2,
  );
  session.desiredHeadingRad = session.yawRad;
  session.altitudePresetId = null;
  session.targetAglOverrideM = null;
  session.headingSnapId = null;
  session.preset = preset;
  session.verticalSpeedMps = 0;

  if (preset === 'off') {
    session.speedMps = 0;
    session.orbitTarget = null;
    session.circuitPlan = null;
    resetFlightAutopilotState(session.guidance, 'cruise');
    return session;
  }

  const meta = getFlightAutopilotPreset(preset);
  session.speedMps = Math.max(24, meta.targetSpeedMps * 0.72);

  if (preset === 'orbit') {
    const orbitRadiusM = clamp(Math.min(320, spec.widthM * 0.14), 120, 420);
    // Place the orbit center slightly to the port side so the craft smoothly enters CCW orbit
    // along its current heading instead of snapping across the center.
    const centerYaw = session.yawRad + Math.PI * 0.5;
    const rawS = floorMod(
      wrapAutopilotAbsS(currentPose.pos, spec.circumferenceM) + Math.cos(centerYaw) * orbitRadiusM,
      spec.circumferenceM,
    );
    const ts0 = Math.floor(rawS * INV_TILE_BASE);
    const s = rawS - ts0 * TILE_BASE_M;
    const halfW = spec.widthM * 0.5;
    const maxU = spec.ends === 'caps' ? halfW * 0.72 : halfW * 0.88;
    const u = clamp(currentPose.pos.u + Math.sin(centerYaw) * orbitRadiusM, -maxU, maxU);
    const orbitH = Math.max(currentPose.pos.h, meta.targetAglM);
    session.orbitTarget = {
      pos: { ts0, s, u, h: orbitH },
      orbitRadiusM,
      orbitDirection: 1,
    };
    session.circuitPlan = null;
    resetFlightAutopilotState(session.guidance, 'orbit');
  } else if (preset === 'circuit') {
    session.orbitTarget = null;
    session.circuitPlan = buildAutopilotScenicCircuit(spec, currentPose.pos, {
      sampleHeightM,
      aglM: session.contourAglExplicit ? session.contourTargetAglM : undefined,
    });
    resetFlightAutopilotState(session.guidance, 'circuit');
  } else {
    session.orbitTarget = null;
    session.circuitPlan = null;
    resetFlightAutopilotState(session.guidance, 'cruise');
  }

  return session;
}

/**
 * Advances an engaged autopilot session by `dtS` seconds using `@arcward/sim`'s
 * `stepFlightAutopilot`, returning the updated `FlightAutopilotPose` (or `null` when `'off'`).
 */
export function stepAutopilotSession(
  session: FlightAutopilotSession,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  dtS: number,
  sampleHeightM: FlightAutopilotHeightSampler | null | undefined,
  reducedMotion = false,
): FlightAutopilotPose | null {
  if (session.preset === 'off') return null;

  const safeDt = clamp(Number.isFinite(dtS) ? dtS : 1 / 60, 0.001, 0.2);
  const meta = getFlightAutopilotPreset(session.preset);
  const targetSpeed = meta.targetSpeedMps * (reducedMotion ? 0.65 : 1);
  const isOrbitalClimb = session.preset === 'orbital-climb';
  const baseAgl =
    session.targetAglOverrideM !== null
      ? session.targetAglOverrideM
      : isOrbitalClimb
        ? resolveOrbitalClimbTargetAltM(spec)
        : session.contourFollow && session.contourAglExplicit
          ? session.contourTargetAglM
          : meta.targetAglM;
  const effectiveTargetAglM = clampAutopilotAltitudeM(baseAgl, spec);
  const mode: FlightAutopilotMode =
    session.preset === 'orbit' ? 'orbit' : session.preset === 'circuit' ? 'circuit' : 'cruise';
  const stripGuard = session.stayOnLandStrip && supportsLandStripGuard(spec);
  const effectivePairs = resolveOneillBandPairs(spec);
  const guidanceSpec =
    effectivePairs > 0 && !(typeof spec.bands === 'number' && Number.isFinite(spec.bands))
      ? { ...spec, bands: effectivePairs * 2 }
      : spec;

  const guardedSampler: FlightAutopilotHeightSampler | null = sampleHeightM
    ? (ts0, s, u) => safeSampleHeight(sampleHeightM, ts0, s, u)
    : null;
  const wrappedOriginS = wrapAutopilotAbsS(session.pos, spec.circumferenceM);
  const guidancePos: RingPos =
    Math.abs(session.pos.ts0) < 1e11
      ? session.pos
      : {
          ts0: Math.floor(wrappedOriginS * INV_TILE_BASE),
          s: wrappedOriginS - Math.floor(wrappedOriginS * INV_TILE_BASE) * TILE_BASE_M,
          u: Number.isFinite(session.pos.u) ? session.pos.u : 0,
          h: Number.isFinite(session.pos.h) ? session.pos.h : 0,
        };

  const guidance = stepFlightAutopilot(
    session.guidance,
    {
      spec: guidanceSpec,
      pos: guidancePos,
      yawRad: session.yawRad,
      speedMps: Math.max(12, session.speedMps),
      verticalSpeedMps: session.verticalSpeedMps,
      mode,
      altitudePreset:
        !isOrbitalClimb &&
        session.targetAglOverrideM === null &&
        !(session.contourFollow && session.contourAglExplicit)
          ? meta.altitudePreset
          : undefined,
      targetAglM: effectiveTargetAglM,
      targetSpeedMps: targetSpeed,
      desiredHeadingRad: session.desiredHeadingRad,
      target: session.orbitTarget,
      waypoints: mode === 'circuit' ? (session.circuitPlan?.waypoints ?? null) : null,
      loop: session.circuitLoop,
      contourFollow: isOrbitalClimb ? false : session.contourFollow,
      stayOnLandStrip: stripGuard,
      reducedMotion,
      sampleHeightM: guardedSampler,
    },
    safeDt,
  );

  // Smooth airspeed toward target cruise speed modulated by throttle command.
  const speedAlpha = clamp(safeDt * 2.2, 0, 1);
  const throttleScale = clamp(0.75 + guidance.commandedThrottle01 * 0.45, 0.7, 1.2);
  const desiredSpeed = targetSpeed * throttleScale;
  session.speedMps = clamp(
    session.speedMps + (desiredSpeed - session.speedMps) * speedAlpha,
    18,
    meta.targetSpeedMps * 1.25,
  );

  // Integrate heading yaw smoothly.
  session.yawRad = wrapAngleRad(session.yawRad + guidance.commandedYawRateRadS * safeDt);
  // Keep desiredHeadingRad anchored unless a corridor safety guard is turning us back inside;
  // when an end-cap or land-strip guard finishes banking us inward, keep cruising cleanly along
  // the new safe heading so we don't oscillate straight back into the cap/window.
  if (guidance.cylinderCapGuardActive || guidance.landStripGuardActive) {
    session.desiredHeadingRad = session.yawRad;
    session.headingSnapId = null;
  }

  // Integrate horizontal (s, u) wrap-safely around circumference C.
  const distM = session.speedMps * safeDt;
  const ds = Math.cos(session.yawRad) * distM;
  const du = Math.sin(session.yawRad) * distM;
  const rawS = floorMod(
    wrapAutopilotAbsS(session.pos, spec.circumferenceM) + ds,
    spec.circumferenceM,
  );
  const ts0 = Math.floor(rawS * INV_TILE_BASE);
  const s = rawS - ts0 * TILE_BASE_M;

  const halfW = spec.widthM * 0.5;
  const maxU = spec.ends === 'caps' ? halfW * 0.94 : halfW * 0.96;
  const u = clamp(session.pos.u + du, -maxU, maxU);

  // Integrate vertical climb with ground-floor & cylinder-ceiling safety.
  if (isOrbitalClimb) {
    const orbitalMaxClimbMps = reducedMotion ? 160 : 480;
    const altErr = effectiveTargetAglM - session.pos.h;
    const desiredOrbitalClimb = clamp(altErr * 0.55, -32, orbitalMaxClimbMps);
    const climbAlpha = clamp(safeDt * (reducedMotion ? 2.5 : 4.5), 0, 1);
    session.verticalSpeedMps += (desiredOrbitalClimb - session.verticalSpeedMps) * climbAlpha;
  } else {
    session.verticalSpeedMps = guidance.commandedClimbMps;
  }
  const safeGroundH = safeSampleHeight(sampleHeightM, ts0, s, u);
  session.lastGroundH = safeGroundH;

  let peakGroundH = safeGroundH;
  if (sampleHeightM) {
    const lookDistM = Math.max(24, session.speedMps * TERRAIN_LOOKAHEAD_S);
    const lookRawS = floorMod(rawS + Math.cos(session.yawRad) * lookDistM, spec.circumferenceM);
    const lookTs0 = Math.floor(lookRawS * INV_TILE_BASE);
    const lookS = lookRawS - lookTs0 * TILE_BASE_M;
    const lookU = clamp(u + Math.sin(session.yawRad) * lookDistM, -maxU, maxU);
    const lookH = safeSampleHeight(sampleHeightM, lookTs0, lookS, lookU);
    if (lookH > peakGroundH) {
      peakGroundH = lookH;
    }
  }

  let nextH = session.pos.h + session.verticalSpeedMps * safeDt;
  const minFloorH = Math.max(0, peakGroundH) + FLIGHT_AUTOPILOT_MIN_CLEARANCE_M;
  if (nextH < minFloorH) {
    nextH = minFloorH;
    if (session.verticalSpeedMps < 0) session.verticalSpeedMps = 0;
  }
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderH = Math.floor(spec.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC);
    if (nextH > maxCylinderH) {
      nextH = maxCylinderH;
      if (session.verticalSpeedMps > 0) session.verticalSpeedMps = 0;
    }
  }

  const nextPos = normalisePos({ ts0, s, u, h: nextH }, spec.circumferenceM);
  session.pos = nextPos;

  // Gentle scenic horizon pitch (or smooth nose-up ascent during orbital climb).
  const targetLookPitch = isOrbitalClimb
    ? clamp(Math.atan2(session.verticalSpeedMps, Math.max(30, session.speedMps)) * 0.65, -0.2, 0.42)
    : clamp(guidance.commandedPitchRad * 0.5 - 0.06, -0.36, 0.34);
  session.pitchRad += (targetLookPitch - session.pitchRad) * clamp(safeDt * 4.5, 0, 1);

  return {
    pos: nextPos,
    look: [session.yawRad, session.pitchRad],
  };
}

/** Builds a clean, display-ready telemetry snapshot for the autopilot HUD and dialog. */
export function buildAutopilotTelemetry(
  session: FlightAutopilotSession,
  spec:
    | Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends' | 'bands' | 'generator'>
    | null
    | undefined,
): FlightAutopilotTelemetry {
  const active = session.preset !== 'off';
  const orbital = resolveOrbitalClimbStatus(
    session.preset === 'orbital-climb',
    session.pos.h,
    spec,
    session.craftEnvelope,
  );
  const activeGuards: string[] = [];
  if (active) {
    if (session.guidance.contourFollowActive) activeGuards.push('Contour AGL');
    if (session.guidance.cliffAvoidanceActive) activeGuards.push('Cliff Avoid');
    if (session.guidance.cylinderCapGuardActive) activeGuards.push('End-Cap Turn');
    if (
      session.guidance.cylinderCeilingGuardActive ||
      (orbital.active && orbital.phase === 'cylinder-ceiling')
    ) {
      activeGuards.push('Axis Ceiling');
    }
    if (session.guidance.landStripGuardActive) activeGuards.push('Land Strip');
    if (orbital.active) {
      activeGuards.push(orbital.handoffReady ? 'Orbital Handoff' : 'Orbital Climb');
    }
  }
  const headingDeg = Math.round(floorMod(session.yawRad * RAD_TO_DEG, 360));
  const bankDeg = Math.round(session.guidance.commandedBankRad * RAD_TO_DEG);
  const aglM = Math.max(0, session.pos.h - Math.max(0, session.lastGroundH));
  const meta = getFlightAutopilotPreset(session.preset);
  const clampedContourAgl = clampContourAglM(session.contourTargetAglM, spec);
  const effectiveBaseAgl =
    session.targetAglOverrideM !== null
      ? session.targetAglOverrideM
      : session.contourFollow && session.contourAglExplicit
        ? clampedContourAgl
        : meta.targetAglM;
  const targetAglM = active ? Math.round(clampAutopilotAltitudeM(effectiveBaseAgl, spec)) : 0;
  const corridor = resolveOneillStripCorridor(
    spec,
    session.pos,
    session.stayOnLandStrip,
    active && session.guidance.landStripGuardActive,
  );

  const contourBadgeLabel = session.contourFollow
    ? `Contour · +${clampedContourAgl} m AGL`
    : 'Contour · Off';

  const circuitActive = session.preset === 'circuit' && Boolean(session.circuitPlan);
  const rawGen = (
    typeof spec?.generator === 'string' && spec.generator.trim().length > 0
      ? spec.generator
      : DEFAULT_WORLD_GENERATOR
  )
    .trim()
    .toLowerCase();
  const plan = session.circuitPlan;
  const stopCount = plan?.waypoints.length ?? 4;
  const stopIndex = circuitActive
    ? Math.max(0, Math.min(stopCount - 1, session.guidance.waypointIndex))
    : 0;
  const stopNumber = stopIndex + 1;
  const lapNumber = Math.max(1, session.guidance.completedLaps + 1);
  const stopLabel = plan?.waypoints[stopIndex]?.label ?? 'Ready';
  const circuitTitle =
    plan?.title ??
    (Object.hasOwn(CIRCUIT_GENERATOR_PROFILES, rawGen)
      ? CIRCUIT_GENERATOR_PROFILES[rawGen]?.title
      : undefined) ??
    '4-Stop Scenic Circuit';
  const circuit: FlightAutopilotCircuitStatus = {
    active: circuitActive,
    generatorId: plan?.generatorId ?? rawGen,
    title: circuitTitle,
    stopIndex,
    stopNumber,
    stopCount,
    stopLabel,
    lapNumber,
    completedLaps: session.guidance.completedLaps,
    loop: session.circuitLoop,
    completed: session.guidance.circuitCompleted,
    distanceToStopM: circuitActive ? Math.round(session.guidance.distanceToTargetM) : 0,
    readoutLabel: circuitActive
      ? session.guidance.circuitCompleted
        ? `Circuit Complete · Orbiting Stop ${stopNumber}/${stopCount}`
        : `Stop ${stopNumber}/${stopCount} · Lap ${lapNumber}`
      : `Standby · ${circuitTitle}`,
  };

  return {
    preset: session.preset,
    active,
    altitudeM: Math.round(session.pos.h),
    aglM: Math.round(aglM),
    targetAglM,
    altitudePresetId: session.altitudePresetId,
    speedMps: Math.round(active ? session.speedMps : 0),
    headingDeg,
    headingSnapId: session.headingSnapId,
    bankDeg,
    activeGuards,
    stayOnLandStrip: session.stayOnLandStrip,
    supportsLandStrip: corridor.supported,
    corridor,
    contourFollow: session.contourFollow,
    contourFollowActive: active && session.guidance.contourFollowActive,
    contourTargetAglM: clampedContourAgl,
    contourBadgeLabel,
    circuit,
    orbital,
    craftEnvelope: session.craftEnvelope,
  };
}
