// Mission personas, 24-generator commentary, 4-stop wrap-safe Scenic Circuit builder,
// live perception formatting, Agent Log export, and 1-click MCP Mission Prompt builder
// for `?flags=agent-explorer` v5.
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import type { AgentLocalGrid } from '@arcward/sim';
import { formatWorldSignalsSummary } from './signals.ts';
import type {
  AgentExplorerPersona,
  AgentExplorerPersonaId,
  AgentExplorerSnapshot,
  AgentHabitatStripStatus,
  AgentScenicCircuitStop,
} from './types.ts';

export const DEFAULT_AGENT_PERSONA_ID: AgentExplorerPersonaId = 'scenic_surveyor';

export const AGENT_EXPLORER_PERSONAS: readonly AgentExplorerPersona[] = [
  {
    id: 'scenic_surveyor',
    label: 'Scenic Surveyor',
    shortLabel: 'Scenic',
    summary: 'Balanced landmark & overlook exploration tuned to each world generator.',
    defaultGoal: 'landmark',
    preferredAltitudeBand: 'Surface & ridges (0–45 m AGL)',
    speedScale: 1.0,
    altitudeOffsetM: 0,
    waypointCadenceS: 120,
    waypointHopScale: 1.0,
  },
  {
    id: 'coastal_scout',
    label: 'Coastal Scout',
    shortLabel: 'Coastal',
    summary: 'Hugs shorelines, shallows, lagoons, and coastal bluffs at low altitude.',
    defaultGoal: 'landmark',
    preferredAltitudeBand: 'Shoreline & shallows (0–24 m AGL)',
    speedScale: 0.92,
    altitudeOffsetM: 6,
    waypointCadenceS: 90,
    waypointHopScale: 0.85,
  },
  {
    id: 'oneill_strip_patrol',
    label: "O'Neill Strip Patrol",
    shortLabel: 'Strip Patrol',
    summary: "Patrols O'Neill Land Strip interiors and rim corridors while avoiding glass strips.",
    defaultGoal: 'landmark',
    preferredAltitudeBand: 'Land Strip corridor (0–36 m AGL)',
    speedScale: 1.05,
    altitudeOffsetM: 12,
    waypointCadenceS: 105,
    waypointHopScale: 1.15,
  },
  {
    id: 'high_soarer',
    label: 'High Soarer',
    shortLabel: 'High Soarer',
    summary: 'Climbs high thermals and ridge crests for wide panoramic vistas.',
    defaultGoal: 'high_peak',
    preferredAltitudeBand: 'High thermal vista (65–140 m AGL)',
    speedScale: 1.25,
    altitudeOffsetM: 65,
    waypointCadenceS: 150,
    waypointHopScale: 1.45,
  },
];

export function getAgentPersona(id?: AgentExplorerPersonaId | null): AgentExplorerPersona {
  if (id) {
    const found = AGENT_EXPLORER_PERSONAS.find((p) => p.id === id);
    if (found) return found;
  }
  return AGENT_EXPLORER_PERSONAS[0] as AgentExplorerPersona;
}

export interface GeneratorCommentaryProfile {
  readonly id: string;
  readonly label: string;
  readonly scenicCue: string;
  readonly coastalCue: string;
  readonly patrolCue: string;
  readonly highVistaCue: string;
}

const GENERATOR_COMMENTARY_PROFILES: Readonly<Record<string, GeneratorCommentaryProfile>> = {
  'ring-v1': {
    id: 'ring-v1',
    label: 'Standard Open Ring',
    scenicCue: 'tracking continental ridges and river valleys across the ring',
    coastalCue: 'tracing wide sea shelves and sunlit beaches',
    patrolCue: 'sweeping longitudinal rim corridors',
    highVistaCue: 'climbing above the curvature horizon for an arch vista',
  },
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    label: "O'Neill Habitat",
    scenicCue: 'surveying terraced cylinder valleys and curved endcap slopes',
    coastalCue: 'following axial canals and basin shorelines',
    patrolCue: 'running continuous-cylinder interior rim patrol',
    highVistaCue: 'ascending toward lower-gravity axial vistas',
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    label: 'Topopolis',
    scenicCue: 'surveying terraced cylinder valleys and curved endcap slopes',
    coastalCue: 'following axial canals and basin shorelines',
    patrolCue: 'running continuous-cylinder interior rim patrol',
    highVistaCue: 'ascending toward lower-gravity axial vistas',
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    label: "O'Neill Island Three",
    scenicCue: 'surveying alternating 3+3 land strips beneath overhead mirrors',
    coastalCue: 'tracing strip-center water channels clear of window borders',
    patrolCue: 'holding Option B Land Strip centerline clear of glass windows',
    highVistaCue: 'soaring beneath the zero-G spin axis across banded strips',
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    label: 'Archipelago',
    scenicCue: 'island-hopping across chains of volcanic peaks and coves',
    coastalCue: 'skimming surf-ringed islets and sheltered channels',
    patrolCue: 'linking outer reef corridors across the island arc',
    highVistaCue: 'gaining altitude over the scattered sea-mount archipelago',
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    label: 'Canyon Rift',
    scenicCue: 'charting layered sandstone mesas and winding chasm floors',
    coastalCue: 'tracking sunken canyon riverbanks and flooded gorges',
    patrolCue: 'sweeping parallel rim-rock mesa corridors',
    highVistaCue: 'soaring high over carved rift plateaus',
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    label: 'Alpine Fjord',
    scenicCue: 'navigating glacially carved peaks and emerald fjord walls',
    coastalCue: 'tracing steep fjord coastlines and tidewater coves',
    patrolCue: 'patrolling glacier-fed valley corridors',
    highVistaCue: 'riding ridge thermals above snow-capped alpine spires',
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    label: 'Terraced Garden',
    scenicCue: 'surveying sculpted agricultural tiers and stepped aqueducts',
    coastalCue: 'following reflective irrigation basins and canal banks',
    patrolCue: 'patrolling terraced promenade contours',
    highVistaCue: 'lifting above the geometric garden amphitheater',
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    label: 'Volcanic Caldera',
    scenicCue: 'mapping basalt crater rims and obsidian ridge spurs',
    coastalCue: 'tracing black-sand caldera lagoons and steaming coves',
    patrolCue: 'sweeping caldera rim-crest corridors',
    highVistaCue: 'circling high above the smoking caldera crown',
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    label: 'Coral Atoll',
    scenicCue: 'surveying turquoise ring lagoons and outer reef motus',
    coastalCue: 'gliding along shallow coral sandbars and tidal passes',
    patrolCue: 'patrolling the perimeter reef-ring corridor',
    highVistaCue: 'climbing for an aerial reef-mosaic panorama',
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    label: 'Desert Dunes',
    scenicCue: 'charting wind-carved star dunes and oasis basins',
    coastalCue: 'tracking shimmering salt-flat edges and desert oasis shores',
    patrolCue: 'running windward erg-ridge corridors',
    highVistaCue: 'soaring over golden dune seas in crisp desert thermals',
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    label: 'Glacial Icecap',
    scenicCue: 'surveying nunatak shoulders, crevasse shelves, and frost ridges',
    coastalCue: 'tracing sub-polar ice shelves and meltwater leads',
    patrolCue: 'patrolling smooth ice-sheet divide corridors',
    highVistaCue: 'climbing above sunlit glacial domes',
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    label: 'Karst Towers',
    scenicCue: 'weaving between limestone spire pillars and mist-filled valleys',
    coastalCue: 'following emerald river-bend reflections beneath karst cliffs',
    patrolCue: 'navigating safe valley corridors between stone spires',
    highVistaCue: 'soaring above the limestone tower canopy',
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    label: 'Braided Delta',
    scenicCue: 'mapping shifting alluvial sandbars and woven river channels',
    coastalCue: 'tracing estuary shoals and tidal delta islands',
    patrolCue: 'sweeping braided levee corridors',
    highVistaCue: 'rising high to read the branching river-delta fan',
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    label: 'Fist-of-God Spire',
    scenicCue: 'circling the underside-meteor impact spire and six radiating glacial canyons',
    coastalCue: 'tracing meltwater caldera lakes beneath sheer impact walls',
    patrolCue: 'sweeping terraced caldera rim corridors around the central peak',
    highVistaCue: 'climbing into thin stratospheric air alongside the colossal spire',
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    label: 'Mesa Buttes',
    scenicCue: 'weaving between stratified red-rock mesas and flat-topped sandstone buttes',
    coastalCue: 'tracing sheltered desert oasis basins and braided dry arroyos',
    patrolCue: 'patrolling canyon rim corridors above monument escarpments',
    highVistaCue: 'riding red-rock ridge thermals over the plateau skyline',
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    label: 'Basalt Columns',
    scenicCue: 'surveying stepped hexagonal basalt headlands and coastal sea-stacks',
    coastalCue: 'gliding along emerald coves and columnar surf causeways',
    patrolCue: 'sweeping cliff-crest basalt promontory corridors',
    highVistaCue: 'soaring above sea-stack spires in brisk ocean sea-breezes',
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    label: 'Mirror Salt Flats',
    scenicCue: 'skimming polygonal halite salar crusts and shallow sky-mirror brine pools',
    coastalCue: 'tracing crystalline brine shorelines and shimmering mirage margins',
    patrolCue: 'running level salar flats clear of rim benches',
    highVistaCue: 'climbing above sunlit salt-flat mirages for a horizon reflection vista',
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    label: 'Cloud Forest',
    scenicCue: 'navigating sheer flat-topped tepui mesas and misty emerald valley floors',
    coastalCue: 'tracing cascading tepui waterfalls and mossy cloud-basin streams',
    patrolCue: 'sweeping mossy highland shelves above valley radiation fog',
    highVistaCue: 'soaring above the cloud deck between towering tepui plateaus',
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    label: 'Badlands Hoodoos',
    scenicCue: 'threading sculpted sandstone hoodoo spires and painted terracotta slot canyons',
    coastalCue: 'tracing dry desert arroyos and mineral-rimmed tinaja basin pools',
    patrolCue: 'sweeping banded badlands caprock benches above eroded amphitheaters',
    highVistaCue: 'riding desert thermals over layered ochre hoodoo ridges',
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    label: 'Glacial Lagoons',
    scenicCue: 'gliding across milky turquoise meltwater lagoons and drifting blue icebergs',
    coastalCue: 'tracing dark basalt moraine spits and braided glacial outwash channels',
    patrolCue: 'sweeping calving tidewater glacier faces and coastal lagoon rims',
    highVistaCue: 'climbing above glacial tongues for a sweeping iceberg-lagoon panorama',
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    label: 'Sea-Stack Headland Coast',
    scenicCue: 'weaving past surf-carved limestone sea stacks and dramatic headland arches',
    coastalCue: 'skimming emerald tidal coves, cliff caves, and foaming shoal channels',
    patrolCue: 'sweeping outer headland cliff crests and sheltered sea-stack corridors',
    highVistaCue: 'soaring above towering coastal stacks for a sweeping ocean-cliff vista',
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    label: 'Limestone Cenotes',
    scenicCue: 'charting emerald sinkhole cenotes and sun-dappled karst limestone shelves',
    coastalCue: 'tracing crystal-clear cenote rims, subterranean spring pools, and mossy ledges',
    patrolCue: 'linking dry karst ridge bridges clear of collapsed sinkhole rims',
    highVistaCue: 'rising above the jungle-draped karst plateau to map glowing cenote rings',
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    label: 'Mangrove Deltas',
    scenicCue: 'gliding over labyrinthine mangrove root archipelagos and warm tidal waterways',
    coastalCue: 'tracing calm estuary channels, tidal sandbars, and bioluminescent coves',
    patrolCue: 'sweeping elevated delta levee corridors above flooded mangrove flats',
    highVistaCue: 'climbing high to trace the woven emerald mangrove-delta fan',
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    label: 'Obsidian Steppes',
    scenicCue: 'charting fractured black-glass volcanic terraces and wind-swept basalt plains',
    coastalCue: 'tracing glassy caldera shorelines and steaming geothermal rift pools',
    patrolCue: 'running level basalt plateau corridors clear of jagged obsidian scarps',
    highVistaCue: 'soaring on volcanic ridge thermals across the gleaming obsidian steppe',
  },
};

export function resolveGeneratorCommentary(
  generatorId?: string | null,
): GeneratorCommentaryProfile {
  const clean =
    typeof generatorId === 'string' && generatorId.trim() ? generatorId.trim() : 'ring-v1';
  const hit = GENERATOR_COMMENTARY_PROFILES[clean];
  if (hit) return hit;
  const readable = clean
    .replace(/-v\d+$/i, '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return {
    id: clean,
    label: readable || clean,
    scenicCue: `surveying ${readable || clean} landmarks and horizon ridges`,
    coastalCue: `tracing ${readable || clean} lowlands and shoreline margins`,
    patrolCue: `patrolling ${readable || clean} safe habitat corridors`,
    highVistaCue: `soaring high above ${readable || clean} elevations`,
  };
}

export type AgentHabitatClass = 'Open Ring' | 'Island Three' | 'Deep Cylinder';

export function normalizeOptionBStripCount(
  spec: Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string },
): {
  readonly isBanded: boolean;
  readonly pairCount: number;
  readonly stripCount: number;
} {
  const ends = spec.ends ?? DEFAULT_RING_ENDS;
  const fallbackBands = spec.generator === 'oneill-banded-v1' ? 6 : DEFAULT_RING_BANDS;
  const rawBands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands)
      ? Math.floor(spec.bands)
      : fallbackBands;
  if (ends !== 'caps' || rawBands <= 1) {
    return { isBanded: false, pairCount: 0, stripCount: 1 };
  }
  const pairCount = Math.max(
    1,
    Math.min(12, rawBands % 2 === 0 ? Math.floor(rawBands / 2) : rawBands),
  );
  return { isBanded: true, pairCount, stripCount: pairCount * 2 };
}

export function resolveHabitatClass(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM'>,
): AgentHabitatClass {
  const ends = spec.ends ?? DEFAULT_RING_ENDS;
  if (ends !== 'caps') return 'Open Ring';
  const { isBanded } = normalizeOptionBStripCount(spec);
  if (isBanded) return 'Island Three';
  return spec.radiusM >= 6_000 ? 'Deep Cylinder' : 'Island Three';
}

const SURFACE_BIOME_LABELS: Readonly<Record<string, string>> = {
  W: 'Open Water',
  S: 'Coastal Sand',
  G: 'Meadow & Forest',
  R: 'Alpine Rock',
  I: 'Snow & Ice',
  F: 'Habitat Structure',
  B: 'Rim Boundary',
};

export function describeSurfaceBiome(grid: AgentLocalGrid | null, altitudeM: number): string {
  if (grid && grid.size >= 1 && grid.surface.length > 0) {
    const mid = Math.floor(grid.size / 2);
    const idx = Math.min(grid.surface.length - 1, mid * grid.size + mid);
    const code = grid.surface[idx] ?? '';
    const mapped = SURFACE_BIOME_LABELS[code];
    if (mapped) return mapped;
  }
  if (!Number.isFinite(altitudeM)) return 'Surface Terrain';
  if (altitudeM <= 4) return 'Shoreline';
  if (altitudeM >= 250) return 'Highland Ridge';
  return 'Lowland Terrain';
}

export function formatStripTelemetry(
  isCylinder: boolean,
  stripStatus: AgentHabitatStripStatus,
  stripIndex: number,
  stripCount: number,
  avoidedWindowStrips: number,
): string {
  const avoids = Math.max(0, Math.floor(avoidedWindowStrips));
  const avoidWord = avoids === 1 ? 'avoid' : 'avoids';
  if (isCylinder && stripCount >= 2) {
    const pairs = Math.max(1, Math.floor(stripCount / 2));
    const slotNum = Math.min(pairs, Math.floor(Math.max(0, stripIndex) / 2) + 1);
    if (stripStatus === 'window') {
      return `Cavity Window ${slotNum}/${pairs} · ${avoids} ${avoidWord}`;
    }
    return `Land Strip ${slotNum}/${pairs} · ${avoids} window ${avoidWord}`;
  }
  if (isCylinder) {
    return `O'Neill Rim · ${avoids} ${avoidWord}`;
  }
  return 'Open Ring · continuous';
}

export function formatPersonaReasoning(
  personaId: AgentExplorerPersonaId,
  generatorId: string | undefined,
  kind: 'switched' | 'arrived' | 'skirted',
  targetLabel: string,
): string {
  const persona = getAgentPersona(personaId);
  const gen = resolveGeneratorCommentary(generatorId);
  const cue =
    persona.id === 'coastal_scout'
      ? gen.coastalCue
      : persona.id === 'oneill_strip_patrol'
        ? gen.patrolCue
        : persona.id === 'high_soarer'
          ? gen.highVistaCue
          : gen.scenicCue;

  if (kind === 'skirted') {
    return `${persona.shortLabel} (${gen.label}): skirted Option B glass window strip — holding Land Strip`;
  }
  if (kind === 'arrived') {
    return `${persona.shortLabel}: reached ${targetLabel} (${gen.label}) → plotting next leg`;
  }
  return `Persona → ${persona.label} (${gen.label}): ${cue}`;
}

export interface McpMissionPromptOptions {
  readonly ringKey: string;
  readonly spec?: RingSpec;
  readonly personaId: AgentExplorerPersonaId;
  readonly snapshot: AgentExplorerSnapshot | null;
  readonly fallbackPos: RingPos;
}

export function buildMcpMissionPrompt(opts: McpMissionPromptOptions): string {
  const persona = getAgentPersona(opts.personaId);
  const generatorId = opts.snapshot?.generatorId ?? opts.spec?.generator ?? 'ring-v1';
  const gen = resolveGeneratorCommentary(generatorId);
  const habitatClass = opts.spec ? resolveHabitatClass(opts.spec) : 'Open Ring';
  const pos = opts.snapshot?.pos ?? opts.fallbackPos;
  const ringKey = opts.ringKey.trim() || 'ring-unknown';
  const ts0 = Math.round(Number.isFinite(pos.ts0) ? pos.ts0 : 0);
  const s = Number.isFinite(pos.s) ? pos.s.toFixed(1) : '0.0';
  const u = Number.isFinite(pos.u) ? pos.u.toFixed(1) : '0.0';
  const h = Number.isFinite(pos.h) ? pos.h.toFixed(1) : '0.0';
  const stripInfo = opts.spec ? normalizeOptionBStripCount(opts.spec) : null;
  const stripLine =
    opts.snapshot?.isCylinder && opts.snapshot.stripCount >= 2
      ? `Option B Strip: ${formatStripTelemetry(
          opts.snapshot.isCylinder,
          opts.snapshot.stripStatus,
          opts.snapshot.stripIndex,
          opts.snapshot.stripCount,
          opts.snapshot.avoidedWindowStrips,
        )}`
      : stripInfo?.isBanded
        ? `Option B Layout: ${stripInfo.pairCount} Land Strips + ${stripInfo.pairCount} Window Strips (avoidWindowStrips: true)`
        : `Habitat Layout: ${habitatClass} (continuous surface)`;
  const subjectLine = opts.snapshot
    ? `Active Companion: ${opts.snapshot.name} (${opts.snapshot.form}) · Intent: ${opts.snapshot.intent} · Target: ${opts.snapshot.targetLabel} (${Math.round(opts.snapshot.distanceToGoalM)} m)`
    : 'Active Companion: Explorer vantage (ready to deploy companion)';

  const signalLine =
    opts.snapshot?.worldSignals && opts.snapshot.worldSignals.receivedCount > 0
      ? `Live World Signals: ${formatWorldSignalsSummary(opts.snapshot.worldSignals)}`
      : null;

  return [
    `Explore Arcward world ${ringKey} as the ${persona.label} persona.`,
    `World: generator=${gen.id} (${gen.label}) | habitat=${habitatClass}`,
    stripLine,
    `Coordinates: ts0=${ts0}, s=${s} m, u=${u} m, h=${h} m`,
    `Mission Profile: ${persona.preferredAltitudeBand} — ${persona.summary}`,
    subjectLine,
    ...(signalLine ? [signalLine] : []),
    `MCP Steps: 1) Call arcward_get_world_catalog to confirm live generator & Option B strip boundaries. 2) Call arcward_navigate_habitat (avoidWindowStrips: true) near s=${s}, u=${u} and arcward_observe_surroundings to inspect terrain, landmarks, and biome features. 3) Continue ${persona.label} survey waypoints and report notable vistas.`,
  ].join('\n');
}

const SCENIC_CIRCUIT_STOP_COUNT = 4;
const CIRCUIT_RIM_MARGIN_M = 160;

/**
 * Computes a deterministic 4-stop wrap-safe scenic tour around `originPos`.
 * Normalizes even (`6`) and odd (`3`) Option B bands so every stop stays strictly on solid
 * Land Strips (`stripStatus === 'land'`), never on glass window strips.
 */
export function buildScenicCircuitStops(
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  originPos: Readonly<RingPos>,
  generatorId?: string | null,
): readonly AgentScenicCircuitStop[] {
  const C =
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const maxU =
    typeof spec.widthM === 'number' &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 2 * CIRCUIT_RIM_MARGIN_M
      ? spec.widthM * 0.5 - CIRCUIT_RIM_MARGIN_M
      : 0;
  const clampUVal = (u: number): number => {
    if (!Number.isFinite(u)) return 0;
    return maxU > 0 ? Math.max(-maxU, Math.min(maxU, u)) : u;
  };
  const baseNorm = normalisePos(
    {
      ts0: Number.isFinite(originPos.ts0) ? originPos.ts0 : 0,
      s: Number.isFinite(originPos.s) ? originPos.s : 0,
      u: clampUVal(originPos.u),
      h: Number.isFinite(originPos.h) ? originPos.h : 0,
    },
    C,
  );
  const baseAbsS = floorMod(baseNorm.ts0 * TILE_BASE_M + baseNorm.s, C);
  const gen = resolveGeneratorCommentary(generatorId ?? spec.generator);
  const { isBanded, pairCount, stripCount } = normalizeOptionBStripCount(spec);
  const uSpan = maxU > 0 ? Math.min(maxU * 0.45, isBanded ? 380 : 460) : 260;

  const stopTemplates: readonly {
    readonly suffix: string;
    readonly sFrac: number;
    readonly uFrac: number;
  }[] = [
    { suffix: 'Overlook', sFrac: 0.25, uFrac: 0.7 },
    { suffix: 'Ridge Traverse', sFrac: 0.5, uFrac: -0.65 },
    { suffix: 'Basin Vista', sFrac: 0.75, uFrac: 0.5 },
    { suffix: 'Horizon Return', sFrac: 1.0, uFrac: -0.25 },
  ];

  const openHopM = Math.min(Math.max(260, C * 0.0025), 900);
  const stops: AgentScenicCircuitStop[] = [];
  for (let i = 0; i < SCENIC_CIRCUIT_STOP_COUNT; i++) {
    const tpl = stopTemplates[i] as (typeof stopTemplates)[number];
    let targetAbsS: number;
    let label: string;
    let stripStatus: AgentHabitatStripStatus = 'continuous';

    if (isBanded && stripCount >= 2 && pairCount >= 1) {
      const stripLenM = C / stripCount;
      const landSlot = i % pairCount;
      const landStripIndex = landSlot * 2;
      const offsetWithinStrip = (0.3 + ((i * 0.17) % 0.4)) * stripLenM;
      targetAbsS = floorMod(landStripIndex * stripLenM + offsetWithinStrip, C);
      stripStatus = 'land';
      label = `Stop ${i + 1}/4 · Land Strip ${landSlot + 1}/${pairCount} ${tpl.suffix}`;
    } else {
      targetAbsS = floorMod(baseAbsS + openHopM * (i + 1) * (tpl.sFrac + 0.5), C);
      label = `Stop ${i + 1}/4 · ${gen.label} ${tpl.suffix}`;
    }

    const ts0 = Math.floor(targetAbsS / TILE_BASE_M);
    const s = targetAbsS - ts0 * TILE_BASE_M;
    const u = clampUVal(baseNorm.u + tpl.uFrac * uSpan);
    stops.push({
      index: i,
      label,
      pos: normalisePos({ ts0, s, u, h: baseNorm.h }, C),
      stripStatus,
    });
  }
  return stops;
}

export interface AgentLogExportOptions {
  readonly ringKey: string;
  readonly spec?: RingSpec;
  readonly personaId: AgentExplorerPersonaId;
  readonly snapshot: AgentExplorerSnapshot | null;
}

/** Builds a clean shareable Agent Explorer log with habitat, Option B strip, circuit leg & reasoning ticks. */
export function buildAgentExplorerLogText(opts: AgentLogExportOptions): string {
  const persona = getAgentPersona(opts.personaId);
  const generatorId = opts.snapshot?.generatorId ?? opts.spec?.generator ?? 'ring-v1';
  const gen = resolveGeneratorCommentary(generatorId);
  const habitatClass = opts.spec ? resolveHabitatClass(opts.spec) : 'Open Ring';
  const ringKey = opts.ringKey.trim() || 'ring-unknown';
  const lines: string[] = [
    `# Arcward Agent Explorer Log — ${ringKey}`,
    `World: ${gen.label} (${gen.id}) | Habitat: ${habitatClass} | Persona: ${persona.label}`,
  ];
  if (!opts.snapshot) {
    lines.push('Companion: Standby (no active companion deployed)');
    return lines.join('\n');
  }
  const s = opts.snapshot;
  lines.push(
    `Companion: ${s.name} (${s.form}) | Status: ${s.paused ? 'Paused' : s.status} | Intent: ${s.intent}`,
    `Pose: ts0=${Math.round(s.pos.ts0)}, s=${s.pos.s.toFixed(1)} m, u=${s.pos.u.toFixed(1)} m, h=${s.pos.h.toFixed(1)} m (${s.effectiveGravityG.toFixed(2)} g)`,
    `Strip: ${formatStripTelemetry(s.isCylinder, s.stripStatus, s.stripIndex, s.stripCount, s.avoidedWindowStrips)}`,
  );
  if (s.circuit) {
    lines.push(
      `Scenic Circuit: Stop ${s.circuit.stopIndex + 1}/${s.circuit.totalStops} (${s.circuit.stopLabel}) · Brg ${Math.round(s.circuit.bearingDeg)}° · ${Math.round(s.circuit.distanceM)} m`,
    );
  }
  if (s.worldSignals && s.worldSignals.receivedCount > 0) {
    lines.push(`World Signals: ${formatWorldSignalsSummary(s.worldSignals)}`);
  }
  if (s.reasoning.length > 0) {
    lines.push('Recent Reasoning:');
    for (const r of s.reasoning) {
      lines.push(`- t+${r.simTimeS.toFixed(1)}s · ${r.text}`);
    }
  }
  return lines.join('\n');
}
