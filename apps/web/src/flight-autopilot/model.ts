// Pure deterministic Flight Autopilot session model, kinematics integrator, and hotkey/yield
// guards for `?flags=flight-autopilot` (#331, #2219). Zero DOM or worker side effects.
import { DEFAULT_WORLD_GENERATOR, type RingPos, type RingSpec } from '@arcward/core';
import type { FlightAutopilotHeightSampler } from '@arcward/sim';
import { hasByLineage, lineageKeys } from '@arcward/worldgen';
import { lineageEntry } from '../shared/generator-lineage.ts';
import { buildAutopilotCircuitShareUrl, buildScenicCircuitFromProfile } from './model/circuit.ts';
import {
  resolveOneillBandPairs,
  resolveOneillStripCorridor,
  supportsLandStripGuard,
} from './model/corridor.ts';
import {
  formatCraftRegimeLabel,
  resolveOrbitalClimbStatus,
  sanitizeCraftEnvelopeSnapshot,
} from './model/envelope.ts';
import {
  AUTOPILOT_DRAG_YIELD_PX,
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  clampAutopilotAltitudeM,
  clampContourAglM,
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_AXIS_FRAC,
  FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS,
  FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT,
  FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
  FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_CODE,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_MIN_CLEARANCE_M,
  FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC,
  FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M,
  FLIGHT_AUTOPILOT_PRESETS,
  getFlightAutopilotAltitudePreset,
  getFlightAutopilotHeadingSnap,
  getFlightAutopilotPreset,
  getVisibleAltitudePresets,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  resolveAutopilotAltitudePresetM,
  resolveOrbitalClimbTargetAltM,
  shouldToggleFlightAutopilotKey,
  wrapAutopilotAbsS,
} from './model/presets.ts';
import {
  createFlightAutopilotSession,
  engageAutopilotPresetWithCircuit,
  stepAutopilotSession,
} from './model/session.ts';
import { buildAutopilotTelemetryWithTitle } from './model/telemetry.ts';
import type {
  CircuitGeneratorProfile,
  FlightAutopilotAltitudePresetId,
  FlightAutopilotAltitudePresetMeta,
  FlightAutopilotCircuitPlan,
  FlightAutopilotCircuitStatus,
  FlightAutopilotCircuitWaypoint,
  FlightAutopilotCraftEnvelopeSnapshot,
  FlightAutopilotCraftRegime,
  FlightAutopilotHeadingSnapId,
  FlightAutopilotHeadingSnapMeta,
  FlightAutopilotKeyEvent,
  FlightAutopilotOneillCorridorStatus,
  FlightAutopilotOrbitalClimbPhase,
  FlightAutopilotOrbitalClimbStatus,
  FlightAutopilotPose,
  FlightAutopilotPresetId,
  FlightAutopilotPresetMeta,
  FlightAutopilotSession,
  FlightAutopilotTelemetry,
  FlightAutopilotYieldReason,
} from './model/types.ts';

export type {
  FlightAutopilotAltitudePresetId,
  FlightAutopilotAltitudePresetMeta,
  FlightAutopilotCircuitPlan,
  FlightAutopilotCircuitStatus,
  FlightAutopilotCircuitWaypoint,
  FlightAutopilotCraftEnvelopeSnapshot,
  FlightAutopilotCraftRegime,
  FlightAutopilotHeadingSnapId,
  FlightAutopilotHeadingSnapMeta,
  FlightAutopilotKeyEvent,
  FlightAutopilotOneillCorridorStatus,
  FlightAutopilotOrbitalClimbPhase,
  FlightAutopilotOrbitalClimbStatus,
  FlightAutopilotPose,
  FlightAutopilotPresetId,
  FlightAutopilotPresetMeta,
  FlightAutopilotSession,
  FlightAutopilotTelemetry,
  FlightAutopilotYieldReason,
};
export {
  AUTOPILOT_DRAG_YIELD_PX,
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  buildAutopilotCircuitShareUrl,
  clampAutopilotAltitudeM,
  clampContourAglM,
  createFlightAutopilotSession,
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_AXIS_FRAC,
  FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS,
  FLIGHT_AUTOPILOT_CRAFT_ENVELOPE_EVENT,
  FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
  FLIGHT_AUTOPILOT_DEFAULT_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_CODE,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  FLIGHT_AUTOPILOT_MAX_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_MIN_CLEARANCE_M,
  FLIGHT_AUTOPILOT_MIN_CONTOUR_AGL_M,
  FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC,
  FLIGHT_AUTOPILOT_ORBITAL_TARGET_ALT_M,
  FLIGHT_AUTOPILOT_PRESETS,
  formatCraftRegimeLabel,
  getFlightAutopilotAltitudePreset,
  getFlightAutopilotHeadingSnap,
  getFlightAutopilotPreset,
  getVisibleAltitudePresets,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  resolveAutopilotAltitudePresetM,
  resolveOneillBandPairs,
  resolveOneillStripCorridor,
  resolveOrbitalClimbStatus,
  resolveOrbitalClimbTargetAltM,
  sanitizeCraftEnvelopeSnapshot,
  shouldToggleFlightAutopilotKey,
  stepAutopilotSession,
  supportsLandStripGuard,
  wrapAutopilotAbsS,
};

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
  lineageKeys(CIRCUIT_GENERATOR_PROFILES),
);

function normalizeGeneratorId(generator?: string): string {
  return (
    typeof generator === 'string' && generator.trim().length > 0
      ? generator
      : DEFAULT_WORLD_GENERATOR
  )
    .trim()
    .toLowerCase();
}

/** Returns true when `generatorId` has a bespoke curated autopilot cruise & circuit profile. */
export function hasCuratedAutopilotGenerator(generatorId?: string): boolean {
  return hasByLineage(CIRCUIT_GENERATOR_PROFILES, normalizeGeneratorId(generatorId));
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
  const rawGen = normalizeGeneratorId(spec?.generator);
  const known = lineageEntry(CIRCUIT_GENERATOR_PROFILES, rawGen);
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
  const rawGen = normalizeGeneratorId(spec.generator);
  const known = lineageEntry(CIRCUIT_GENERATOR_PROFILES, rawGen);
  return buildScenicCircuitFromProfile(rawGen, known, spec, originPos, opts);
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
  return engageAutopilotPresetWithCircuit(
    session,
    preset,
    spec,
    currentPose,
    sampleHeightM,
    (aglM) => buildAutopilotScenicCircuit(spec, currentPose.pos, { sampleHeightM, aglM }),
  );
}

/** Builds a clean, display-ready telemetry snapshot for the autopilot HUD and dialog. */
export function buildAutopilotTelemetry(
  session: FlightAutopilotSession,
  spec:
    | Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends' | 'bands' | 'generator'>
    | null
    | undefined,
): FlightAutopilotTelemetry {
  const rawGen = normalizeGeneratorId(spec?.generator);
  const curatedTitle = lineageEntry(CIRCUIT_GENERATOR_PROFILES, rawGen)?.title;
  return buildAutopilotTelemetryWithTitle(session, spec, rawGen, curatedTitle);
}
