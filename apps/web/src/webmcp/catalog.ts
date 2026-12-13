// Ordered browser contract. No sim, app or handler imports: the connect panel only
// needs the public names. Session bindings supply schemas with live package limits.
import type { CapabilityMetadata } from '@arcward/capabilities';
import {
  WEBMCP_CAPTURE_MIN_INTERVAL_MS,
  WEBMCP_OBSERVE_MIN_INTERVAL_MS,
  type WebMcpToolAnnotations,
  type WebMcpToolName,
} from './types.ts';

export const SCOUT_GOALS = [
  'overlook',
  'waterfall',
  'ruin',
  'transit',
  'rim_cascade',
  'nearest_explorer',
] as const;

interface BrowserDescriptor {
  readonly wireName: WebMcpToolName;
  readonly title: string;
  readonly summary: string;
  readonly annotations: WebMcpToolAnnotations;
}

const descriptors = [
  {
    wireName: 'arcward_observe_surroundings',
    title: 'Observe Surroundings',
    summary:
      "Returns structured explorer pose, ring environment (sun/time/weather/thermals), O'Neill cylinder / ring habitat geometry & local effective gravity g(h), sorted nearby radar contacts, and forward obstacle/stuck hints.",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_sample_local_grid',
    title: 'Sample Local Terrain Grid',
    summary:
      'Returns an ego-oriented quantized terrain/water/walkability grid (default 17x17) around the explorer for geometric path planning at ~1% the token cost of screenshots.',
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_scout_for',
    title: 'Scout Nearby Destinations',
    summary: `Finds and ranks nearby landmarks or destinations matching a goal (${SCOUT_GOALS.join(', ')}).`,
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_move_to',
    title: 'Move via Physics Autopilot',
    summary:
      'Navigates toward a RingPos or (bearingDeg, distM) target using real sim physics with automatic stuck recovery (never teleports; <= 30 s per call; immediately abortable by human Pause / Take Over).',
    annotations: { readOnlyHint: false },
  },
  {
    wireName: 'arcward_set_locomotion',
    title: 'Set Locomotion or Look Direction',
    summary:
      'Switches walk/fly mode, selects craft tier (none, suit, flycycle, ship), and/or smoothly turns look direction (yawDeg, pitchDeg) without teleporting.',
    annotations: { readOnlyHint: false },
  },
  {
    wireName: 'arcward_capture_view',
    title: 'Capture Current Viewport Snapshot',
    summary:
      'Captures a one-shot clean GPU frame from the active render worker (maxDim 128-1024 px, rate-limited to <= 1 request per 3 seconds). Prefer observe_surroundings / sample_local_grid for navigation loops.',
    annotations: { readOnlyHint: true },
  },
  {
    wireName: 'arcward_probe_reticle',
    title: 'Probe Depth & Surface Normal at Viewport Coordinates',
    summary:
      'Runs a 1x1 GPU depth/normal raycast at normalized [0, 1] screen coordinates (defaults to center reticle 0.5, 0.5).',
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_list_world_generators',
    title: 'List World Generators & Habitat Presets',
    summary:
      "Returns all registered pluggable @arcward/worldgen generators, curated Open Ring & O'Neill Cylinder Option A/B presets with physical parameters, and the currently loaded world summary.",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_plan_route',
    title: 'Plan Deterministic Waypoint Route',
    summary:
      "Computes a pure-CPU wrap-safe waypoint route over @arcward/worldgen with elevation profile (min/max height), slope/boundary warnings, optional O'Neill Option B window-strip ground avoidance, and recommended locomotion mode.",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_get_environment_telemetry',
    title: 'Get Live Environment & Habitat Telemetry',
    summary:
      "Returns structured live context: habitat geometry (ends, bands, generator, radiusM, circumferenceM), exact O'Neill g(h) gravity, land-vs-window strip classification, tAt() daylight & solar phase, latest arcward:weather snapshot, and active feature flags.",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_preview_world_generator',
    title: 'Preview Pluggable World Generator',
    summary:
      'Evaluates a registered @arcward/worldgen generator (discovered dynamically via listWorldGenerators) over a compact deterministic terrain grid, returning min/max/mean elevation, ocean fraction, rim/caps compatibility, and a validated shareable launch URL.',
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_get_world_catalog',
    title: 'Get Dynamic World Generator Catalog & Active Habitat',
    summary:
      "Dynamically reads @arcward/worldgen's live pluggable generator registry (id, label, summary, rim/caps support) and reports the active world's habitat class (Open Ring / Island Three / Deep Cylinder), ends, bands, normalized Option B strip counts, and current land-vs-window strip classification.",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_navigate_habitat',
    title: 'Navigate Safely Across Open Ring or O’Neill Habitat',
    summary:
      'Teleport-safe habitat navigation accepting { s?, u?, altitudeM?, mode?, avoidWindowStrips?, landStripIndex? }. Normalizes even & odd Option B bands (3L+3W), automatically snaps avoidWindowStrips!==false targets off glass window strips onto the nearest Land Strip interior, supports direct landStripIndex jumps, and clamps rim/end-cap/cylinder ceiling bounds.',
    annotations: { readOnlyHint: false },
  },
  {
    wireName: 'arcward_compare_generators',
    title: 'Compare Multiple World Generators Side-by-Side',
    summary:
      'Compares up to 6 live @arcward/worldgen generators in one read-only call: returns deterministic elevation range (minH, maxH, reliefM), landFraction/waterFraction, Option B ground-safe safePos, and canonical launchUrl for each biome.',
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_get_expedition_brief',
    title: 'Get Active World Expedition Field Briefing',
    summary:
      'Synthesizes a concise structured JSON + 1-page Markdown field briefing of the live active world: habitat class (Open Ring / Island Three / Deep Cylinder), active generator, live coordinates, normalized even/odd Option B Land Strip status & coordinates, and suggested next WebMCP exploration calls.',
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_plan_scenic_circuit',
    title: 'Plan Scenic Expedition Circuit & Optionally Launch Stop 1',
    summary:
      "Deterministically builds a wrap-safe multi-waypoint scenic circuit (3..6 stops) on the live loaded Open Ring or O'Neill cylinder (all 18+ built-in generators), guaranteeing Option B land-strip targeting (normalizing even 6 & odd 3 bands -> 3L+3W), ocean-surface floor & <= 0.85 R cylinder ceiling clamping, leg distances, total km, and share URL. Pass startNow: true to smoothly orient and jump to Stop 1.",
    annotations: { readOnlyHint: false },
  },
  {
    wireName: 'arcward_find_landmark_vista',
    title: 'Find Scenic Landmark Vistas & Optionally Jump to Rank',
    summary:
      "Deterministically sweeps the live loaded ring's @arcward/worldgen heightfield across all 20+ built-in generators to rank top scenic viewpoints (1..5 vistas: peak, shoreline, valley, ridge, or option-b-seam) with Option B Land-Strip safety (normalizing even 6 & odd 3 bands -> 3L+3W) and <= 0.85 R cylinder altitude clamping. Pass jumpToRank (1..count) to teleport and orient the camera directly to that vista.",
    annotations: { readOnlyHint: false },
  },
  {
    wireName: 'arcward_get_terrain_profile',
    title: 'Get Geographic Terrain Cross-Section Profile',
    summary:
      "Returns a compact geographic cross-section digest of the live loaded Open Ring or O'Neill cylinder: active generator (20+ built-in), habitat class, elevation min/max/mean/relief, ocean %, highest sampled land peak, 12-slice cross-section, Option B strip geometry, and curated live render flags.",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_plan_orbital_launch',
    title: 'Plan M6 Orbital Launch & Jump Gate Bearing',
    summary:
      "Plans an M6 Beyond-the-Ring orbital launch from the live loaded Open Ring or O'Neill cylinder: returns nearest Rim Launch Port or O'Neill Axial Docking Hub (<= 0.85 * R, Option B even 6 / odd 3 -> 3L+3W Land-Strip safe), launch azimuth, solar-mirror geometry, Builders' Jump Gate bearing, and direct share URL (?flags=system-space,builders-gate,rim-launch-plumes,orbital-relays).",
    annotations: { readOnlyHint: true, idempotentHint: true },
  },
  {
    wireName: 'arcward_get_transit_and_caves',
    title: 'Discover Nearby Option B–Safe Transit Hubs & Caves/Starwells',
    summary:
      "Returns nearby Option B–safe Rim/Tube transit hubs and natural cave/starwell entrances on the active ring. Pass optional jumpToHubIndex (1..hubCount) to teleport the camera directly to that transit hub's safe approach perch (respecting Human Pause / Take Over sovereignty).",
    annotations: { readOnlyHint: false, idempotentHint: false },
  },
  {
    wireName: 'arcward_get_session_capabilities',
    title: 'Inspect Live Session Capabilities & Hosted Health',
    summary:
      "Read-only snapshot of live Arcward capabilities: 26/26 curated WASM worldgen generator discovery (+ 27+ fallback), O'Neill Option B 3L+3W safe-strip status, bare-/ traversal/craft/autopilot/share launcher state, and optional hosted GET /health build/commit metadata.",
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
] as const satisfies readonly BrowserDescriptor[];

export const webMcpCatalog = descriptors.map((descriptor) => {
  const { wireName, annotations } = descriptor;
  const interval =
    wireName === 'arcward_capture_view'
      ? WEBMCP_CAPTURE_MIN_INTERVAL_MS
      : WEBMCP_OBSERVE_MIN_INTERVAL_MS;
  return {
    ...descriptor,
    name: wireName.slice('arcward_'.length),
    aliases: [wireName],
    surfaces: ['webmcp'],
    tags: ['webmcp'],
    effect: annotations.readOnlyHint ? 'read' : 'self',
    budget: { perMinute: 60_000 / interval },
  } satisfies BrowserDescriptor & Omit<CapabilityMetadata, 'input'>;
});
