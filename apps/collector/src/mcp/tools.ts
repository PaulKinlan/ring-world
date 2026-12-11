// Remote Headless MCP tool catalog and execution engine (`apps/collector/src/mcp/tools.ts`).
// Backs all 7 tools with real `@arcward/ringspec`, `@arcward/worldgen`, `@arcward/sim` `agent-api`,
// pure-CPU SVG topographic/horizon cards, and D1 `world_ops` persistence (100% MP2 closed enums).
import type { RingEnds, WorldGeneratorId } from '@arcward/core';
import {
  type AgentAutopilotConfig,
  type AgentNavMode,
  type AgentScoutGoal,
  CAIRN_DIRECTIONS,
  CAIRN_DISTANCES,
  CAIRN_GLYPHS,
  CAIRN_SUBJECTS,
  ECHO_CADENCES,
  ECHO_TIMBRES,
  observeSurroundings,
  runAutopilotSimulation,
  sampleLocalGrid,
  scoutCandidates,
} from '@arcward/sim';
import type { Env } from '../env.ts';
import { checkDualRateLimit, RateLimiter, tokenBucketQuota } from '../lib/rate-limit.ts';
import {
  checkWorldOpInput,
  isWorldOpKind,
  parseRingKey,
  WORLD_OP_KINDS,
  WORLD_REGION_EDGE_M,
} from '../routes/world-validate.ts';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  submitSharedEditOp,
} from '../shared-edits/store.ts';
import {
  BUILD_EDIT_ACTIONS,
  BUILD_MATERIALS,
  BUILD_PART_KINDS,
  DIG_EDIT_ACTIONS,
  type ProtectedZoneAnchor,
  SHARED_EDIT_KINDS,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
  SHARED_EDIT_MIN_DIG_RADIUS_M,
  SHARED_EDIT_PROTECTED_ZONE_M,
} from '../shared-edits/validate.ts';
import { buildWorldGeneratorCatalog } from './catalog.ts';
import { compareWorldGenerators, MAX_COMPARE_GENERATORS } from './compare-brief.ts';
import { describeHabitatGeometry } from './habitat.ts';
import {
  aliasAuthorId,
  aliasCourseId,
  aliasEntityId,
  aliasRingKey,
  isAgentAuthorId,
  MCP_UNTRUSTED_ID_NOTICE,
} from './id-alias.ts';
import {
  listNearbyLandmarks,
  type NearbyLandmarkCategory,
  type PlanRouteTarget,
  planRoute,
} from './navigation.ts';
import {
  classifyWorldAccess,
  emitAgentPresencePose,
  type McpAgentPresenceEvent,
} from './presence-hook.ts';
import { buildHabitatProfile, previewWorldGenerator } from './profile.ts';
import {
  MAX_CIRCUIT_STOPS,
  MIN_CIRCUIT_STOPS,
  planScenicCircuit,
  type ScenicCircuitEndsInput,
  type ScenicCircuitMode,
} from './scenic-circuit.ts';
import { renderTopoCard, type TopoCardView } from './topo-card.ts';
import {
  MCP_MAX_MOVE_DURATION_S,
  type McpAgentIdentity,
  type McpToolCallResult,
  type McpToolDefinition,
  type McpToolName,
  parseOptionalRingPos,
} from './types.ts';
import {
  listActiveSharedWorlds,
  type OrbitalLaunchEndsInput,
  planOrbitalLaunch,
} from './v9-orbital-shared-transit.ts';
import {
  findLandmarkVista,
  type LandmarkVistaEndsInput,
  type LandmarkVistaFeature,
  MAX_VISTA_COUNT,
  MIN_VISTA_COUNT,
  VISTA_FEATURES,
} from './vista-profile.ts';
import { queryWorldActivity, type WorldActivityAuthorFilter } from './world-activity.ts';
import {
  createHeadlessMcpSession,
  createHeadlessWalkSystem,
  neighborRegionCoords,
  type RingHabitatOverrides,
  regionCoordForPos,
} from './world-session.ts';

const AGENT_CAIRN_REGION_CAP = 4;
const AGENT_ECHO_REGION_CAP = 4;
const VALID_SCOUT_GOALS = new Set<string>([
  'overlook',
  'waterfall',
  'ruin',
  'transit',
  'rim_cascade',
  'nearest_explorer',
]);
const VALID_NAV_MODES = new Set<string>(['walk', 'glide', 'flycycle', 'ship']);

const RING_POS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ts0', 's', 'u', 'h'],
  properties: {
    ts0: { type: 'integer', description: 'Level-0 64 m tile index around the ring.' },
    s: { type: 'number', description: 'Offset within tile along ring circumference (m).' },
    u: { type: 'number', description: 'Cross-ring coordinate from centerline (m).' },
    h: { type: 'number', description: 'Elevation above datum (m).' },
  },
} as const;

const CAIRN_PHRASE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['direction', 'subject', 'distance', 'glyph'],
  properties: {
    direction: { type: 'string', enum: [...CAIRN_DIRECTIONS] },
    subject: { type: 'string', enum: [...CAIRN_SUBJECTS] },
    distance: { type: 'string', enum: [...CAIRN_DISTANCES] },
    glyph: { type: 'string', enum: [...CAIRN_GLYPHS] },
  },
} as const;

/** Full MCP `tools/list` catalog exposed over Streamable HTTP `POST /mcp`. */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'observe_surroundings',
    description: `Channel-1 structured spatial radar (~1.5 KB JSON): returns pose, lighting/gravity/atmosphere environment, nearby landmarks, live shared-world cairns & echo-stones from D1, and forward obstacle stuckHint. ${MCP_UNTRUSTED_ID_NOTICE}`,
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: {
          type: 'string',
          description:
            'Canonical ring key or preset (e.g. "amber-hollow", "island-three", "island-three-banded").',
        },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        generator: { type: 'string' },
        pos: RING_POS_SCHEMA,
        yawDeg: { type: 'number', description: 'Facing yaw in degrees (0 = spinward +s).' },
        pitchDeg: { type: 'number', description: 'Look pitch in degrees (-80..80).' },
        simTimeS: { type: 'number', minimum: 0, description: 'Simulation clock seconds.' },
        radiusM: { type: 'number', minimum: 10, maximum: 25_000 },
        maxItems: { type: 'integer', minimum: 1, maximum: 64 },
        worldMode: {
          type: 'string',
          enum: ['shared', 'private'],
          description: 'Set to "shared" (or pass worldPath "/w/<ring>") to emit live 3D presence.',
        },
        worldPath: {
          type: 'string',
          description: 'Optional "/w/<ring>" or "/r/<ring>" world path.',
        },
      },
    },
  },
  {
    name: 'sample_local_grid',
    description:
      'Channel-2 ego-oriented NxN terrain height, surface material, and walkability matrix (default 17x17, rotated to heading).',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
        yawDeg: { type: 'number' },
        size: { type: 'integer', minimum: 5, maximum: 33 },
        stepM: { type: 'number', minimum: 1, maximum: 1_000 },
        mode: { type: 'string', enum: ['walk', 'glide', 'flycycle', 'ship'] },
      },
    },
  },
  {
    name: 'move_to',
    description: `Sim-side deterministic autopilot navigation (never teleports): steers through real terrain height, slope, and rim physics with 3-stage stuck recovery. ${MCP_UNTRUSTED_ID_NOTICE}`,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey', 'target'],
      properties: {
        ringKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
        yawDeg: { type: 'number' },
        simTimeS: { type: 'number', minimum: 0 },
        target: {
          type: 'object',
          description: 'Either { kind: "pos", pos } or { kind: "bearing", bearingDeg, distM }.',
        },
        mode: { type: 'string', enum: ['walk', 'glide', 'flycycle', 'ship'] },
        arrivalRadiusM: { type: 'number', minimum: 0.5, maximum: 500 },
        maxDurationS: { type: 'number', minimum: 0.5, maximum: MCP_MAX_MOVE_DURATION_S },
        run: { type: 'boolean' },
        worldMode: { type: 'string', enum: ['shared', 'private'] },
        worldPath: { type: 'string' },
      },
    },
  },
  {
    name: 'scout_for',
    description: `Goal-directed landmark & uplift scouting: ranks nearby overlooks, waterfalls, ruins, transit, rim cascades, or explorers by relevance and distance. ${MCP_UNTRUSTED_ID_NOTICE}`,
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey', 'goal'],
      properties: {
        ringKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
        yawDeg: { type: 'number' },
        simTimeS: { type: 'number', minimum: 0 },
        goal: {
          type: 'string',
          enum: ['overlook', 'waterfall', 'ruin', 'transit', 'rim_cascade', 'nearest_explorer'],
        },
        radiusM: { type: 'number', minimum: 50, maximum: 50_000 },
        maxItems: { type: 'integer', minimum: 1, maximum: 32 },
      },
    },
  },
  {
    name: 'place_cairn',
    description:
      'Places a zero-free-text (MP2 closed vocabulary) Signal Cairn into the shared world D1 op-log under your mandatory `agent:` badge (rate-limited, idempotent via clientOpId).',
    annotations: { readOnlyHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey', 'pos', 'cairnKind', 'phrase'],
      properties: {
        ringKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
        cairnKind: { type: 'string', enum: ['trail', 'beacon'] },
        phrase: CAIRN_PHRASE_SCHEMA,
        entityId: { type: 'string', maxLength: 64 },
        clientOpId: { type: 'string', maxLength: 64 },
        simTimeS: { type: 'number', minimum: 0 },
      },
    },
  },
  {
    name: 'place_echo_stone',
    description:
      'Places a zero-free-text (MP2 closed vocabulary) Resonance Echo-Stone into the shared world D1 op-log under your mandatory `agent:` badge (rate-limited, idempotent via clientOpId).',
    annotations: { readOnlyHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey', 'pos', 'timbre', 'cadence', 'phrase'],
      properties: {
        ringKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
        timbre: { type: 'string', enum: [...ECHO_TIMBRES] },
        cadence: { type: 'string', enum: [...ECHO_CADENCES] },
        phrase: CAIRN_PHRASE_SCHEMA,
        entityId: { type: 'string', maxLength: 64 },
        clientOpId: { type: 'string', maxLength: 64 },
        simTimeS: { type: 'number', minimum: 0 },
      },
    },
  },
  {
    name: 'render_topo_card',
    description:
      'Renders a fast (< 5 ms) deterministic pure-CPU SVG topographic contour or 110° horizon silhouette card around the agent with zero GPU.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: { type: 'string' },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        generator: { type: 'string' },
        pos: RING_POS_SCHEMA,
        yawDeg: { type: 'number' },
        simTimeS: { type: 'number', minimum: 0 },
        view: { type: 'string', enum: ['topdown', 'horizon'] },
        radiusM: { type: 'number', minimum: 32, maximum: 8_000 },
        widthPx: { type: 'integer', minimum: 160, maximum: 512 },
        heightPx: { type: 'integer', minimum: 160, maximum: 512 },
      },
    },
  },
  {
    name: 'list_nearby_landmarks',
    description:
      "Discovers notable worldgen landmarks, highland overlooks, rivers, and coastal shorelines within up to 5 km of (s, u) with wrap-safe distances, bearings, elevation deltas, and O'Neill strip status.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: { type: 'string' },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        generator: { type: 'string' },
        pos: RING_POS_SCHEMA,
        yawDeg: { type: 'number' },
        radiusM: { type: 'number', minimum: 100, maximum: 5_000 },
        maxItems: { type: 'integer', minimum: 1, maximum: 32 },
        category: {
          type: 'string',
          enum: ['all', 'landmark', 'overlook', 'shoreline', 'river'],
        },
      },
    },
  },
  {
    name: 'plan_route',
    description:
      'Pure-CPU deterministic waypoint-by-waypoint route planner returning elevation profile, slope/rim/window-strip warnings, and recommended locomotion mode (walk, flycycle, or fly).',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey', 'target'],
      properties: {
        ringKey: { type: 'string' },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        generator: { type: 'string' },
        pos: RING_POS_SCHEMA,
        target: {
          type: 'object',
          description: 'Either { kind: "pos", pos } or { kind: "bearing", bearingDeg, distM }.',
        },
        steps: { type: 'integer', minimum: 4, maximum: 24 },
        avoidWindowStrips: {
          type: 'boolean',
          description:
            "When true on Option B banded O'Neill cylinders, detours ground waypoints off window strips onto adjacent land strips.",
        },
      },
    },
  },
  {
    name: 'get_shared_world_activity',
    description: `Read-only summary of recent shared-world beacons, cairns, echo-stones, and markings stored in D1 world_ops for a /w/<ring> shared world (gracefully empty on unvisited or /r/ worlds). Author, entity, course, and non-curated ring identifiers are aliased; ${MCP_UNTRUSTED_ID_NOTICE}`,
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
        kind: { type: 'string', enum: [...WORLD_OP_KINDS] },
        hideAgents: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: 'list_world_generators',
    description:
      "Returns the live catalog of pluggable @arcward/worldgen generators and curated Open Ring / O'Neill Cylinder presets (with R, W, C, g, ends, bands) so agents can discover and spawn into any world geometry.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'submit_shared_edit',
    description:
      'Submits an authoritative Phase-3 shared-world dig (0.2..3.0 m) or closed-catalog build op to a /w/<ring> shared world under your mandatory agent: badge (128 ops/hr quota, 35 m spawn-zone protection, idempotent via clientOpId; strictly forbidden on private /r/ worlds).',
    annotations: { readOnlyHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey', 'kind', 'action', 'payload'],
      properties: {
        ringKey: { type: 'string' },
        worldMode: { type: 'string', enum: ['shared', 'private'] },
        worldPath: {
          type: 'string',
          description: 'Must start with "/w/" (private "/r/" rejected).',
        },
        kind: { type: 'string', enum: [...SHARED_EDIT_KINDS] },
        action: { type: 'string', enum: [...DIG_EDIT_ACTIONS, ...BUILD_EDIT_ACTIONS] },
        entityId: { type: 'string', maxLength: 64 },
        clientOpId: { type: 'string', maxLength: 64 },
        simTimeS: { type: 'number', minimum: 0 },
        chunkX: { type: 'integer' },
        chunkY: { type: 'integer' },
        chunkZ: { type: 'integer' },
        rs: { type: 'integer' },
        ru: { type: 'integer' },
        payload: {
          type: 'object',
          description: `Dig: { pos, radiusM (${SHARED_EDIT_MIN_DIG_RADIUS_M}..${SHARED_EDIT_MAX_DIG_RADIUS_M}), strength }. Build place: { pos, partKind (${BUILD_PART_KINDS.join('|')}), material (${BUILD_MATERIALS.join('|')}), yawDeg }. Build remove: {}.`,
        },
      },
    },
  },
  {
    name: 'preview_world_generator',
    description:
      'Dynamically previews any registered @arcward/worldgen generator (optional seed, ends, bands) with a deterministic 64-point elevation/ocean summary, compatibility metadata, and shareable launchUrl.',
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['generator'],
      properties: {
        generator: { type: 'string', description: 'Registered pluggable world generator id.' },
        seed: { type: 'string', description: 'Optional ring name or seed key.' },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
      },
    },
  },
  {
    name: 'get_habitat_profile',
    description:
      "Returns physical astrophysics derived from the active ring or O'Neill cylinder spec: radius, circumference, spin period, day length, centrifugal gravity g(h) profile at 0/500/1500/0.9R, Coriolis acceleration, and Option B strip geometry.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: { type: 'string' },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        generator: { type: 'string' },
        pos: RING_POS_SCHEMA,
      },
    },
  },
  {
    name: 'list_world_activity',
    description: `Returns recent multi-agent & human shared edits (\`shared_edit_ops\`) and community annotations (\`world_ops\`) across one ring or all active shared worlds, classified by authorType (\`agent\` vs \`human\`) with Option B land-strip-safe \`safePos\` coordinates ready for \`observe_surroundings\` or \`plan_route\`. ${MCP_UNTRUSTED_ID_NOTICE}`,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ringKey: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        authorType: { type: 'string', enum: ['all', 'agent', 'human'] },
      },
    },
  },
  {
    name: 'compare_world_generators',
    description:
      'Compares up to 6 registered @arcward/worldgen pluggable generators side by side in a single pure-CPU call: returns deterministic elevation range (minH, maxH, reliefM), landFraction/waterFraction, and an Option B ground-safe starting coordinate (safePos) for each generator.',
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        generators: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_COMPARE_GENERATORS,
          items: { type: 'string' },
          description:
            'Optional list of up to 6 registered generator IDs (defaults to a diverse 4-biome showcase).',
        },
        ringKey: { type: 'string' },
        ends: { type: 'string', enum: ['rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
      },
    },
  },
  {
    name: 'plan_scenic_circuit',
    description:
      "Deterministically computes a wrap-safe multi-waypoint scenic expedition circuit (3..6 stops) across any Open Ring or O'Neill cylinder (all 24+ registered @arcward/worldgen generators), guaranteeing Option B land-strip targeting (normalizing even 6, odd 3, and defaulted oneill-banded-v1 bands so waypoints never land on glass windows), cylinder ceiling clamping, total distance, estimated duration, and a shareable Arcward URL.",
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ringKey: { type: 'string' },
        generatorId: { type: 'string' },
        stops: { type: 'integer', minimum: MIN_CIRCUIT_STOPS, maximum: MAX_CIRCUIT_STOPS },
        mode: { type: 'string', enum: ['fly', 'soar', 'walk'] },
        loop: { type: 'boolean' },
        ends: { type: 'string', enum: ['open', 'rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
      },
    },
  },
  {
    name: 'find_landmark_vista',
    description:
      'Deterministically probes the live @arcward/worldgen heightfield across all 24+ registered generators to find top-ranked scenic viewpoints (1..5 vistas: peak, shoreline, valley, ridge, or option-b-seam) with Option B land-strip safety (normalizing even 6, odd 3, and defaulted oneill-banded-v1 bands -> 3L+3W), cylinder altitude clamping <= 0.85 R, look heading, local relief, and shareable URL.',
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ringKey: { type: 'string' },
        generatorId: { type: 'string' },
        feature: { type: 'string', enum: [...VISTA_FEATURES] },
        ends: { type: 'string', enum: ['open', 'rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        count: { type: 'integer', minimum: MIN_VISTA_COUNT, maximum: MAX_VISTA_COUNT },
      },
    },
  },
  {
    name: 'plan_orbital_launch',
    description:
      "Plans an M6 Beyond-the-Ring orbital launch from any Open Ring or O'Neill cylinder: returns nearest Rim Launch Port or O'Neill Axial Docking Hub (<= 0.85 * R, Option B even 6 / odd 3 -> 3L+3W Land-Strip safe), launch azimuth, solar-mirror geometry, Builders' Jump Gate bearing, and direct share URL (?flags=system-space,builders-gate,rim-launch-plumes,orbital-relays).",
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['ringKey'],
      properties: {
        ringKey: { type: 'string' },
        ends: { type: 'string', enum: ['open', 'rim', 'caps'] },
        bands: { type: 'integer', minimum: 1, maximum: 12 },
        targetRingKey: { type: 'string' },
        pos: RING_POS_SCHEMA,
      },
    },
  },
  {
    name: 'list_active_shared_worlds',
    description: `Surfaces active /w/ multiplayer shared worlds from D1 (or deterministic curated starter worlds when D1 is empty) with canonical /w/<ringKey>?flags=shared-edits,live-presence join URLs for curated rings, aliased opaque ring-* handles (with joinUrl: null) for non-curated player rings, human/AI activity digest, and strict ring-key validation (no ".." or ":"). ${MCP_UNTRUSTED_ID_NOTICE}`,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 30 },
        includeCuratedFallback: { type: 'boolean' },
      },
    },
  },
];

const TOOL_NAME_SET = new Set<string>(MCP_TOOLS.map((t) => t.name));

export function isMcpToolName(name: string): name is McpToolName {
  return TOOL_NAME_SET.has(name);
}

export interface McpToolExecutionError {
  readonly kind: 'invalid_params' | 'forbidden' | 'rate_limited' | 'conflict' | 'internal';
  readonly message: string;
}

export type McpToolExecutionOutcome =
  | { readonly ok: true; readonly result: McpToolCallResult }
  | { readonly ok: false; readonly error: McpToolExecutionError };

export interface McpExecutionOptions {
  readonly readLimiter?: RateLimiter;
  readonly readIpLimiter?: RateLimiter;
  readonly writeLimiter?: RateLimiter;
  /** Per-IP bucket for write tools, checked in `handler.ts` before the tool runs. */
  readonly writeIpLimiter?: RateLimiter;
  readonly sharedEditLimiter?: HourlyEditRateLimiter;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly clientIpKey?: string;
  readonly skipHandlerIpLimit?: boolean;
  readonly onAgentPose?: (event: McpAgentPresenceEvent) => void | Promise<void>;
  readonly now?: () => number;
}

const defaultReadLimiter = new RateLimiter(6, 2);
const defaultReadIpLimiter = new RateLimiter(60, 10);
const defaultWriteLimiter = new RateLimiter(4, 0.1);
const defaultWriteIpLimiter = new RateLimiter(8, 0.05);
const defaultSharedEditLimiter = new HourlyEditRateLimiter();
const DEFAULT_SPAWN_PROTECTED_ZONES: readonly ProtectedZoneAnchor[] = Object.freeze([
  Object.freeze({
    id: 'spawn-origin',
    kind: 'spawn',
    pos: Object.freeze({ ts0: 0, s: 0, u: 0, h: 0 }),
    radiusM: SHARED_EDIT_PROTECTED_ZONE_M,
  }),
]);

function okResult(
  structured: Record<string, unknown>,
  textSummary?: string,
): McpToolExecutionOutcome {
  return {
    ok: true,
    result: {
      content: [{ type: 'text', text: textSummary ?? JSON.stringify(structured) }],
      structuredContent: structured,
    },
  };
}

function asObj(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function finiteOpt(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
}

let generatedIdCounter = 0;

function makeDeterministicId(
  prefix: string,
  authorId: string,
  ringKey: string,
  nowMs: number,
): string {
  generatedIdCounter = (generatedIdCounter + 1) % 1_000_000;
  const slug = authorId.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 14);
  const ring = ringKey.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 12);
  const ts = Math.floor(nowMs % 1_000_000).toString(36);
  const seq = generatedIdCounter.toString(36);
  return `${prefix}-${slug}-${ring}-${ts}-${seq}`.slice(0, 64);
}

async function persistAgentWorldOp(
  env: Env,
  ringKey: string,
  kind: 'cairn' | 'echo-stone',
  identity: McpAgentIdentity,
  rawOp: Record<string, unknown>,
  nowMs: number,
): Promise<McpToolExecutionOutcome> {
  const checked = checkWorldOpInput(rawOp);
  if (!checked.ok) {
    return {
      ok: false,
      error: { kind: 'invalid_params', message: checked.error },
    };
  }
  const op = checked.value;
  const db = env.WORLD_DB ?? env.OBS_DB;
  const payloadJson = JSON.stringify(op.payload);

  // Idempotent duplicate check (mirrors routes/world.ts exact semantics).
  const existing = await db
    .prepare(
      `SELECT seq, kind, action, entity_id, payload_json
       FROM world_ops
       WHERE ring_key = ?1 AND client_op_id = ?2`,
    )
    .bind(ringKey, op.clientOpId)
    .first<{
      seq: number;
      kind: string;
      action: string;
      entity_id: string;
      payload_json: string;
    }>();

  if (existing) {
    if (
      existing.kind !== op.kind ||
      existing.action !== op.action ||
      existing.entity_id !== op.entityId ||
      existing.payload_json !== payloadJson
    ) {
      return {
        ok: false,
        error: {
          kind: 'conflict',
          message: 'clientOpId already used with a different op payload',
        },
      };
    }
    return okResult({
      ok: true,
      duplicate: true,
      seq: existing.seq,
      ringKey,
      region: { rs: op.rs, ru: op.ru, edgeM: WORLD_REGION_EDGE_M },
      kind: op.kind,
      entityId: op.entityId,
      clientOpId: op.clientOpId,
      authorId: identity.authorId,
      authorKind: 'agent',
    });
  }

  // Enforce per-region agent active density cap (4 cairns / 4 echo-stones).
  const cap = kind === 'cairn' ? AGENT_CAIRN_REGION_CAP : AGENT_ECHO_REGION_CAP;
  const counts = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN action = 'place' THEN 1 ELSE 0 END) AS creates,
         SUM(CASE WHEN action = 'remove' THEN 1 ELSE 0 END) AS removes
       FROM world_ops
       WHERE ring_key = ?1 AND rs = ?2 AND ru = ?3 AND kind = ?4
         AND author_id = ?5 AND hidden = 0`,
    )
    .bind(ringKey, op.rs, op.ru, kind, identity.authorId)
    .first<{ creates: number | null; removes: number | null }>();
  const activeCount = Math.max(0, (counts?.creates ?? 0) - (counts?.removes ?? 0));
  if (activeCount >= cap) {
    return {
      ok: false,
      error: {
        kind: 'rate_limited',
        message: `agent region cap reached (${cap} active ${kind}s in region ${op.rs},${op.ru})`,
      },
    };
  }

  const inserted = await db
    .prepare(
      `INSERT INTO world_ops (
         ring_key, rs, ru, kind, action, entity_id, client_op_id,
         author_id, author_kind, sim_time_s, created_at, hidden, payload_json
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, ?12)
       RETURNING seq`,
    )
    .bind(
      ringKey,
      op.rs,
      op.ru,
      op.kind,
      op.action,
      op.entityId,
      op.clientOpId,
      identity.authorId,
      'agent',
      op.simTimeS,
      nowMs,
      payloadJson,
    )
    .first<{ seq: number }>();

  return okResult({
    ok: true,
    duplicate: false,
    seq: inserted?.seq ?? 0,
    ringKey,
    region: { rs: op.rs, ru: op.ru, edgeM: WORLD_REGION_EDGE_M },
    kind: op.kind,
    entityId: op.entityId,
    clientOpId: op.clientOpId,
    authorId: identity.authorId,
    authorKind: 'agent',
  });
}

function parseHabitatOverrides(args: Record<string, unknown>): RingHabitatOverrides | undefined {
  const ends: RingEnds | undefined =
    args.ends === 'caps' || args.ends === 'rim' ? args.ends : undefined;
  const bands =
    typeof args.bands === 'number' &&
    Number.isSafeInteger(args.bands) &&
    args.bands >= 1 &&
    args.bands <= 12
      ? args.bands
      : undefined;
  const generator =
    typeof args.generator === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/.test(args.generator.trim())
      ? (args.generator.trim() as WorldGeneratorId)
      : undefined;
  if (ends === undefined && bands === undefined && generator === undefined) return undefined;
  return {
    ...(ends !== undefined ? { ends } : {}),
    ...(bands !== undefined ? { bands } : {}),
    ...(generator !== undefined ? { generator } : {}),
  };
}

interface ActivityDbRow {
  seq: number;
  rs: number;
  ru: number;
  kind: string;
  action: string;
  entity_id: string;
  author_id: string;
  author_kind: string;
  sim_time_s: number;
  created_at: number;
  payload_json: string;
}

async function querySharedWorldActivity(
  env: Env,
  ringKey: string,
  args: Record<string, unknown>,
  parsedPos: ReturnType<typeof parseOptionalRingPos>,
): Promise<McpToolExecutionOutcome> {
  const db = env.WORLD_DB ?? env.OBS_DB;
  const hideAgents = args.hideAgents === true;
  const rawKind = typeof args.kind === 'string' ? args.kind : undefined;
  if (rawKind !== undefined && !isWorldOpKind(rawKind)) {
    return {
      ok: false,
      error: {
        kind: 'invalid_params',
        message: 'kind must be cairn, echo-stone, marking, or craft-ghost',
      },
    };
  }
  const limitRaw = finiteOpt(args.limit);
  const limit = limitRaw !== undefined ? Math.max(1, Math.min(50, Math.floor(limitRaw))) : 20;
  const scope: 'region' | 'ring' = parsedPos ? 'region' : 'ring';
  const displayRingKey = aliasRingKey(ringKey);

  if (!db) {
    return okResult({
      ringKey: displayRingKey,
      scope,
      hideAgents,
      counts: { total: 0, humans: 0, agents: 0, byKind: {} },
      recentOps: [],
    });
  }

  let rows: ActivityDbRow[] = [];
  try {
    if (parsedPos) {
      const session = await createHeadlessMcpSession(
        { ringKey, pos: parsedPos, hydrateD1: false },
        env,
      );
      const circ = session?.runtime.spec.circumferenceM ?? 262_144;
      const coords = neighborRegionCoords(parsedPos, circ, 256);
      const collected: ActivityDbRow[] = [];
      for (const coord of coords) {
        const clauses = ['ring_key = ?1', 'rs = ?2', 'ru = ?3', 'hidden = 0'];
        const binds: unknown[] = [ringKey, coord.rs, coord.ru];
        if (hideAgents) clauses.push(`author_kind != 'agent'`);
        if (rawKind) {
          binds.push(rawKind);
          clauses.push(`kind = ?${binds.length}`);
        }
        binds.push(limit);
        const res = await db
          .prepare(
            `SELECT seq, rs, ru, kind, action, entity_id, author_id, author_kind,
                    sim_time_s, created_at, payload_json
             FROM world_ops
             WHERE ${clauses.join(' AND ')}
             ORDER BY seq DESC
             LIMIT ?${binds.length}`,
          )
          .bind(...binds)
          .all<ActivityDbRow>();
        if (res.results) collected.push(...res.results);
      }
      collected.sort((a, b) => b.seq - a.seq);
      rows = collected.slice(0, limit);
    } else {
      const clauses = ['ring_key = ?1', 'hidden = 0'];
      const binds: unknown[] = [ringKey];
      if (hideAgents) clauses.push(`author_kind != 'agent'`);
      if (rawKind) {
        binds.push(rawKind);
        clauses.push(`kind = ?${binds.length}`);
      }
      binds.push(limit);
      const res = await db
        .prepare(
          `SELECT seq, rs, ru, kind, action, entity_id, author_id, author_kind,
                  sim_time_s, created_at, payload_json
           FROM world_ops
           WHERE ${clauses.join(' AND ')}
           ORDER BY seq DESC
           LIMIT ?${binds.length}`,
        )
        .bind(...binds)
        .all<ActivityDbRow>();
      rows = res.results ?? [];
    }
  } catch {
    rows = [];
  }

  let humans = 0;
  let agents = 0;
  const byKind: Record<string, number> = {};
  const recentOps = rows.map((r) => {
    const isAgent = isAgentAuthorId(r.author_id, r.author_kind);
    if (isAgent) agents += 1;
    else humans += 1;
    byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    let payload: Record<string, unknown> = {};
    try {
      const p: unknown = JSON.parse(r.payload_json);
      if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
        payload = p as Record<string, unknown>;
      }
    } catch {
      payload = {};
    }
    const sanitizedPayload =
      typeof payload.courseId === 'string'
        ? { ...payload, courseId: aliasCourseId(payload.courseId) }
        : payload;
    return {
      seq: r.seq,
      region: { rs: r.rs, ru: r.ru },
      kind: r.kind,
      action: r.action,
      entityId: aliasEntityId(r.entity_id),
      authorId: aliasAuthorId(r.author_id, isAgent ? 'agent' : 'human'),
      authorKind: r.author_kind,
      simTimeS: r.sim_time_s,
      createdAt: r.created_at,
      payload: sanitizedPayload,
    };
  });

  return okResult({
    ringKey: displayRingKey,
    scope,
    hideAgents,
    counts: {
      total: recentOps.length,
      humans,
      agents,
      byKind,
    },
    recentOps,
  });
}

/** Executes one validated MCP tool call under `identity`'s scoped rate limits. */
export async function executeMcpTool(
  toolName: McpToolName,
  rawArgs: unknown,
  identity: McpAgentIdentity,
  env: Env,
  opts: McpExecutionOptions = {},
): Promise<McpToolExecutionOutcome> {
  const args = asObj(rawArgs);
  if (!args) {
    return {
      ok: false,
      error: { kind: 'invalid_params', message: 'arguments must be a JSON object' },
    };
  }

  const now = opts.now ?? (() => Date.now());
  const nowMs = now();
  const isWrite =
    toolName === 'place_cairn' ||
    toolName === 'place_echo_stone' ||
    toolName === 'submit_shared_edit';
  const limiter = isWrite
    ? (opts.writeLimiter ?? defaultWriteLimiter)
    : (opts.readLimiter ?? defaultReadLimiter);
  const ipKey = opts.clientIpKey ?? 'ip:anonymous';
  const ipLim = opts.skipHandlerIpLimit
    ? null
    : isWrite
      ? (opts.writeIpLimiter ?? (env.ENV === 'dev' ? null : defaultWriteIpLimiter))
      : (opts.readIpLimiter ?? (env.ENV === 'dev' ? null : defaultReadIpLimiter));
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(limiter, `${identity.authorId}:${isWrite ? 'w' : 'r'}`, nowMs),
    ...(ipLim
      ? { ipMemory: tokenBucketQuota(ipLim, `${ipKey}:mcp-${isWrite ? 'w' : 'r'}`, nowMs) }
      : {}),
    identityBinding: {
      binding: isWrite ? env.RL_WORLD_WRITE_ID : env.RL_MCP_READ_ID,
      key: `mcp-${isWrite ? 'w' : 'r'}:id:${identity.authorId}`,
    },
    ...(opts.skipHandlerIpLimit
      ? {}
      : {
          ipBinding: {
            binding: isWrite ? env.RL_WORLD_WRITE_IP : env.RL_MCP_READ_IP,
            key: `mcp-${isWrite ? 'w' : 'r'}:ip:${ipKey}`,
          },
        }),
  });
  if (!rl.allowed) {
    return {
      ok: false,
      error: {
        kind: 'rate_limited',
        message:
          rl.scope === 'ip'
            ? `${isWrite ? 'write' : 'read'} rate limit exceeded for this address`
            : `rate limit exceeded for ${identity.authorId}`,
      },
    };
  }

  if (toolName === 'list_world_generators') {
    const catalog = buildWorldGeneratorCatalog();
    return okResult({
      generators: catalog.generators,
      presets: catalog.presets,
    });
  }

  if (toolName === 'preview_world_generator') {
    const generator = typeof args.generator === 'string' ? args.generator.trim() : '';
    if (!generator) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'generator must be a non-empty string' },
      };
    }
    let ends: RingEnds | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "rim" or "caps"' },
        };
      }
      ends = args.ends;
    }
    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }
    const seed = typeof args.seed === 'string' && args.seed.trim() ? args.seed.trim() : undefined;
    const outcome = previewWorldGenerator({ generator, seed, ends, bands });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.preview });
  }

  if (toolName === 'list_world_activity') {
    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }
    let authorType: WorldActivityAuthorFilter = 'all';
    if (args.authorType !== undefined) {
      if (args.authorType !== 'all' && args.authorType !== 'agent' && args.authorType !== 'human') {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: 'authorType must be "all", "agent", or "human"',
          },
        };
      }
      authorType = args.authorType;
    }
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isSafeInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 50
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'limit must be an integer between 1 and 50' },
        };
      }
      limit = args.limit;
    }
    const snapshot = await queryWorldActivity(env, {
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(limit !== undefined ? { limit } : {}),
      authorType,
    });
    return okResult({ ...snapshot });
  }

  if (toolName === 'compare_world_generators') {
    let generators: string[] | undefined;
    if (args.generators !== undefined) {
      if (
        !Array.isArray(args.generators) ||
        args.generators.length === 0 ||
        args.generators.length > MAX_COMPARE_GENERATORS ||
        args.generators.some((g) => typeof g !== 'string' || g.trim().length === 0)
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `generators must be an array of 1..${MAX_COMPARE_GENERATORS} non-empty generator IDs`,
          },
        };
      }
      generators = args.generators as string[];
    }

    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }

    let ends: RingEnds | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "rim" or "caps"' },
        };
      }
      ends = args.ends;
    }

    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }

    const outcome = compareWorldGenerators({
      ...(generators ? { generators } : {}),
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.result });
  }

  if (toolName === 'plan_scenic_circuit') {
    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }

    let generatorId: string | undefined;
    if (args.generatorId !== undefined && args.generatorId !== null && args.generatorId !== '') {
      if (typeof args.generatorId !== 'string' || args.generatorId.trim().length === 0) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'generatorId must be a non-empty string' },
        };
      }
      generatorId = args.generatorId.trim();
    }

    let stops: number | undefined;
    if (args.stops !== undefined) {
      if (
        typeof args.stops !== 'number' ||
        !Number.isSafeInteger(args.stops) ||
        args.stops < MIN_CIRCUIT_STOPS ||
        args.stops > MAX_CIRCUIT_STOPS
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `stops must be an integer between ${MIN_CIRCUIT_STOPS} and ${MAX_CIRCUIT_STOPS}`,
          },
        };
      }
      stops = args.stops;
    }

    let mode: ScenicCircuitMode | undefined;
    if (args.mode !== undefined) {
      if (args.mode !== 'fly' && args.mode !== 'soar' && args.mode !== 'walk') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'mode must be "fly", "soar", or "walk"' },
        };
      }
      mode = args.mode;
    }

    let loop: boolean | undefined;
    if (args.loop !== undefined) {
      if (typeof args.loop !== 'boolean') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'loop must be a boolean' },
        };
      }
      loop = args.loop;
    }

    let ends: ScenicCircuitEndsInput | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'open' && args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "open", "rim", or "caps"' },
        };
      }
      ends = args.ends;
    }

    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }

    const outcome = planScenicCircuit({
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(generatorId ? { generatorId } : {}),
      ...(stops !== undefined ? { stops } : {}),
      ...(mode ? { mode } : {}),
      ...(loop !== undefined ? { loop } : {}),
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.circuit });
  }

  if (toolName === 'find_landmark_vista') {
    let optionalRingKey: string | undefined;
    if (args.ringKey !== undefined && args.ringKey !== null && args.ringKey !== '') {
      const parsed = parseRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
        };
      }
      optionalRingKey = parsed;
    }

    let generatorId: string | undefined;
    if (args.generatorId !== undefined && args.generatorId !== null && args.generatorId !== '') {
      if (typeof args.generatorId !== 'string' || args.generatorId.trim().length === 0) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'generatorId must be a non-empty string' },
        };
      }
      generatorId = args.generatorId.trim();
    }

    let feature: LandmarkVistaFeature | undefined;
    if (args.feature !== undefined) {
      if (
        typeof args.feature !== 'string' ||
        !(VISTA_FEATURES as readonly string[]).includes(args.feature)
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `feature must be one of ${VISTA_FEATURES.join(', ')}`,
          },
        };
      }
      feature = args.feature as LandmarkVistaFeature;
    }

    let ends: LandmarkVistaEndsInput | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'open' && args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "open", "rim", or "caps"' },
        };
      }
      ends = args.ends;
    }

    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }

    let count: number | undefined;
    if (args.count !== undefined) {
      if (
        typeof args.count !== 'number' ||
        !Number.isSafeInteger(args.count) ||
        args.count < MIN_VISTA_COUNT ||
        args.count > MAX_VISTA_COUNT
      ) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: `count must be an integer between ${MIN_VISTA_COUNT} and ${MAX_VISTA_COUNT}`,
          },
        };
      }
      count = args.count;
    }

    const outcome = findLandmarkVista({
      ...(optionalRingKey ? { ringKey: optionalRingKey } : {}),
      ...(generatorId ? { generatorId } : {}),
      ...(feature ? { feature } : {}),
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
      ...(count !== undefined ? { count } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.result });
  }

  if (toolName === 'plan_orbital_launch') {
    const rawRingKey = typeof args.ringKey === 'string' ? args.ringKey : '';
    let ends: OrbitalLaunchEndsInput | undefined;
    if (args.ends !== undefined) {
      if (args.ends !== 'open' && args.ends !== 'rim' && args.ends !== 'caps') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'ends must be "open", "rim", or "caps"' },
        };
      }
      ends = args.ends;
    }
    let bands: number | undefined;
    if (args.bands !== undefined) {
      if (
        typeof args.bands !== 'number' ||
        !Number.isSafeInteger(args.bands) ||
        args.bands < 1 ||
        args.bands > 12
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'bands must be an integer between 1 and 12' },
        };
      }
      bands = args.bands;
    }
    let targetRingKey: string | undefined;
    if (args.targetRingKey !== undefined) {
      if (typeof args.targetRingKey !== 'string') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'targetRingKey must be a string' },
        };
      }
      targetRingKey = args.targetRingKey;
    }
    const pos = parseOptionalRingPos(args.pos);
    if (pos === null) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'pos must be a valid RingPos object' },
      };
    }

    const outcome = planOrbitalLaunch({
      ringKey: rawRingKey,
      ...(ends ? { ends } : {}),
      ...(bands !== undefined ? { bands } : {}),
      ...(targetRingKey !== undefined ? { targetRingKey } : {}),
      ...(pos ? { pos } : {}),
    });
    if (!outcome.ok) {
      return { ok: false, error: { kind: 'invalid_params', message: outcome.message } };
    }
    return okResult({ ...outcome.result });
  }

  if (toolName === 'list_active_shared_worlds') {
    let limit: number | undefined;
    if (args.limit !== undefined) {
      if (
        typeof args.limit !== 'number' ||
        !Number.isSafeInteger(args.limit) ||
        args.limit < 1 ||
        args.limit > 30
      ) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'limit must be an integer between 1 and 30' },
        };
      }
      limit = args.limit;
    }
    let includeCuratedFallback: boolean | undefined;
    if (args.includeCuratedFallback !== undefined) {
      if (typeof args.includeCuratedFallback !== 'boolean') {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'includeCuratedFallback must be a boolean' },
        };
      }
      includeCuratedFallback = args.includeCuratedFallback;
    }
    const result = await listActiveSharedWorlds(env, {
      ...(limit !== undefined ? { limit } : {}),
      ...(includeCuratedFallback !== undefined ? { includeCuratedFallback } : {}),
    });
    return okResult({ ...result });
  }

  const worldAccess = classifyWorldAccess(args);
  if (toolName === 'submit_shared_edit' && worldAccess === 'private') {
    return {
      ok: false,
      error: {
        kind: 'forbidden',
        message:
          'submit_shared_edit is disabled on private /r/ worlds; target a shared /w/<ring> world',
      },
    };
  }

  const ringKey = parseRingKey(typeof args.ringKey === 'string' ? args.ringKey : '');
  if (!ringKey) {
    return {
      ok: false,
      error: { kind: 'invalid_params', message: 'ringKey must be a valid canonical ring key' },
    };
  }

  if (toolName === 'submit_shared_edit') {
    const db = env.WORLD_DB ?? env.OBS_DB;
    if (!db) {
      return {
        ok: false,
        error: { kind: 'internal', message: 'shared world database is not configured' },
      };
    }
    const session = await createHeadlessMcpSession({ ringKey, hydrateD1: false }, env);
    if (!session) {
      return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
    }
    const entityId =
      typeof args.entityId === 'string' && args.entityId.trim()
        ? args.entityId.trim()
        : makeDeterministicId('edit', identity.authorId, ringKey, nowMs);
    const clientOpId =
      typeof args.clientOpId === 'string' && args.clientOpId.trim()
        ? args.clientOpId.trim()
        : makeDeterministicId('mcpedit', identity.authorId, ringKey, nowMs);
    const simTimeS = finiteOpt(args.simTimeS) ?? 0;

    const result = await submitSharedEditOp(
      db,
      ringKey,
      {
        kind: args.kind,
        action: args.action,
        entityId,
        clientOpId,
        authorId: identity.authorId,
        authorKind: 'agent',
        simTimeS,
        ...(args.chunkX !== undefined ? { chunkX: args.chunkX } : {}),
        ...(args.chunkY !== undefined ? { chunkY: args.chunkY } : {}),
        ...(args.chunkZ !== undefined ? { chunkZ: args.chunkZ } : {}),
        ...(args.rs !== undefined ? { rs: args.rs } : {}),
        ...(args.ru !== undefined ? { ru: args.ru } : {}),
        payload: args.payload,
      },
      {
        circumferenceM: session.runtime.spec.circumferenceM,
        protectedZones: opts.protectedZones ?? DEFAULT_SPAWN_PROTECTED_ZONES,
        limiter: opts.sharedEditLimiter ?? defaultSharedEditLimiter,
        now,
      },
    );

    if (!result.ok) {
      if (result.status === 429) {
        return { ok: false, error: { kind: 'rate_limited', message: result.error } };
      }
      if (result.status === 409) {
        return { ok: false, error: { kind: 'conflict', message: result.error } };
      }
      if (result.status === 403) {
        return { ok: false, error: { kind: 'forbidden', message: result.error } };
      }
      return { ok: false, error: { kind: 'invalid_params', message: result.error } };
    }

    let snapshotHash: string | undefined;
    if (result.needsCompaction && !result.duplicate) {
      const snap = await compactChunkSnapshot(db, ringKey, result.op.chunk, { now });
      if (snap) snapshotHash = snap.snapshotHash;
    }

    return okResult({
      ok: true,
      duplicate: result.duplicate,
      seq: result.seq,
      ringKey,
      chunk: result.op.chunk,
      region: { rs: result.op.rs, ru: result.op.ru, edgeM: WORLD_REGION_EDGE_M },
      chunkOpCount: result.chunkOpCount,
      needsCompaction: result.needsCompaction,
      ...(snapshotHash !== undefined ? { compacted: true, snapshotHash } : {}),
      op: result.op,
    });
  }

  const parsedPos = parseOptionalRingPos(args.pos);
  if (parsedPos === null) {
    return {
      ok: false,
      error: { kind: 'invalid_params', message: 'pos must have integer ts0 and finite s, u, h' },
    };
  }

  if (toolName === 'place_cairn' || toolName === 'place_echo_stone') {
    if (!parsedPos) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: `${toolName} requires an explicit pos` },
      };
    }
    const session = await createHeadlessMcpSession(
      { ringKey, pos: parsedPos, hydrateD1: false },
      env,
    );
    if (!session) {
      return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
    }
    const { rs, ru } = regionCoordForPos(session.footPos, session.runtime.spec.circumferenceM);
    const entityId =
      typeof args.entityId === 'string' && args.entityId.trim()
        ? args.entityId.trim()
        : makeDeterministicId(
            toolName === 'place_cairn' ? 'cairn' : 'echo',
            identity.authorId,
            ringKey,
            nowMs,
          );
    const clientOpId =
      typeof args.clientOpId === 'string' && args.clientOpId.trim()
        ? args.clientOpId.trim()
        : makeDeterministicId('mcp', identity.authorId, ringKey, nowMs);
    const simTimeS = finiteOpt(args.simTimeS) ?? 0;

    if (toolName === 'place_cairn') {
      return persistAgentWorldOp(
        env,
        ringKey,
        'cairn',
        identity,
        {
          rs,
          ru,
          kind: 'cairn',
          action: 'place',
          entityId,
          clientOpId,
          authorId: identity.authorId,
          authorKind: 'agent',
          simTimeS,
          payload: {
            cairnKind: args.cairnKind,
            pos: session.footPos,
            phrase: args.phrase,
          },
        },
        nowMs,
      );
    }

    return persistAgentWorldOp(
      env,
      ringKey,
      'echo-stone',
      identity,
      {
        rs,
        ru,
        kind: 'echo-stone',
        action: 'place',
        entityId,
        clientOpId,
        authorId: identity.authorId,
        authorKind: 'agent',
        simTimeS,
        payload: {
          pos: session.footPos,
          timbre: args.timbre,
          cadence: args.cadence,
          phrase: args.phrase,
        },
      },
      nowMs,
    );
  }

  if (toolName === 'get_shared_world_activity') {
    return querySharedWorldActivity(env, ringKey, args, parsedPos);
  }

  const habitatOverrides = parseHabitatOverrides(args);
  const session = await createHeadlessMcpSession(
    {
      ringKey,
      habitat: habitatOverrides,
      pos: parsedPos,
      yawDeg: finiteOpt(args.yawDeg),
      pitchDeg: finiteOpt(args.pitchDeg),
      simTimeS: finiteOpt(args.simTimeS),
      hydrateD1:
        toolName === 'observe_surroundings' ||
        toolName === 'render_topo_card' ||
        toolName === 'move_to',
    },
    env,
  );
  if (!session) {
    return { ok: false, error: { kind: 'invalid_params', message: 'invalid ringKey' } };
  }

  if (toolName === 'observe_surroundings') {
    const surroundings = observeSurroundings(session.world, {
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, surroundings.pose.pos);
    if (worldAccess === 'shared') {
      await emitAgentPresencePose(
        {
          ringKey,
          authorId: identity.authorId,
          mode: 'walk',
          pos: surroundings.pose.pos,
          yawRad: (surroundings.pose.yawDeg * Math.PI) / 180,
          pitchRad: (surroundings.pose.pitchDeg * Math.PI) / 180,
          circumferenceM: session.runtime.spec.circumferenceM,
        },
        env,
        opts.onAgentPose,
      );
    }
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      authorId: identity.authorId,
      habitat,
      surroundings,
    });
  }

  if (toolName === 'list_nearby_landmarks') {
    const rawCat = typeof args.category === 'string' ? args.category : 'all';
    const validCat: NearbyLandmarkCategory =
      rawCat === 'landmark' || rawCat === 'overlook' || rawCat === 'shoreline' || rawCat === 'river'
        ? rawCat
        : 'all';
    const landmarks = listNearbyLandmarks(session, {
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
      category: validCat,
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      habitat,
      landmarks,
    });
  }

  if (toolName === 'plan_route') {
    const rawTarget = asObj(args.target);
    if (!rawTarget) {
      return { ok: false, error: { kind: 'invalid_params', message: 'target must be an object' } };
    }
    let target: PlanRouteTarget;
    if (rawTarget.kind === 'pos') {
      const targetPos = parseOptionalRingPos(rawTarget.pos);
      if (!targetPos) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'target.pos must be a valid RingPos' },
        };
      }
      target = { kind: 'pos', pos: targetPos };
    } else if (rawTarget.kind === 'bearing') {
      const bearingDeg = finiteOpt(rawTarget.bearingDeg);
      const distM = finiteOpt(rawTarget.distM);
      if (bearingDeg === undefined || distM === undefined || !(distM > 0) || distM > 10_000) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: 'bearing target requires finite bearingDeg and distM in (0, 10000]',
          },
        };
      }
      target = { kind: 'bearing', bearingDeg, distM };
    } else {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'target.kind must be "pos" or "bearing"' },
      };
    }
    const route = planRoute(session, target, finiteOpt(args.steps) ?? 12, {
      avoidWindowStrips: args.avoidWindowStrips === true,
    });
    const habitat = describeHabitatGeometry(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      habitat,
      route,
    });
  }

  if (toolName === 'get_habitat_profile') {
    const profile = buildHabitatProfile(session.runtime.spec, session.footPos);
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      profile,
    });
  }

  if (toolName === 'sample_local_grid') {
    const grid = sampleLocalGrid(session.world, {
      size: finiteOpt(args.size),
      stepM: finiteOpt(args.stepM),
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
    });
    return okResult({
      ringKey,
      canonicalRingKey: session.canonicalRingKey,
      grid,
    });
  }

  if (toolName === 'scout_for') {
    const goal = typeof args.goal === 'string' ? args.goal : '';
    if (!VALID_SCOUT_GOALS.has(goal)) {
      return {
        ok: false,
        error: {
          kind: 'invalid_params',
          message:
            'goal must be one of overlook, waterfall, ruin, transit, rim_cascade, nearest_explorer',
        },
      };
    }
    const candidates = scoutCandidates(session.world, goal as AgentScoutGoal, {
      ctx: session.runtime.ctx,
      ground: session.runtime.ground,
      water: null,
      radiusM: finiteOpt(args.radiusM),
      maxItems: finiteOpt(args.maxItems),
    });
    return okResult({
      ringKey,
      goal,
      candidates,
    });
  }

  if (toolName === 'move_to') {
    const rawTarget = asObj(args.target);
    if (!rawTarget) {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'target must be an object' },
      };
    }
    let target: AgentAutopilotConfig['target'];
    if (rawTarget.kind === 'pos') {
      const targetPos = parseOptionalRingPos(rawTarget.pos);
      if (!targetPos) {
        return {
          ok: false,
          error: { kind: 'invalid_params', message: 'target.pos must be a valid RingPos' },
        };
      }
      target = { kind: 'pos', pos: targetPos };
    } else if (rawTarget.kind === 'bearing') {
      const bearingDeg = finiteOpt(rawTarget.bearingDeg);
      const distM = finiteOpt(rawTarget.distM);
      if (bearingDeg === undefined || distM === undefined || !(distM > 0) || distM > 2_000) {
        return {
          ok: false,
          error: {
            kind: 'invalid_params',
            message: 'bearing target requires finite bearingDeg and distM in (0, 2000]',
          },
        };
      }
      target = { kind: 'bearing', bearingDeg, distM };
    } else {
      return {
        ok: false,
        error: { kind: 'invalid_params', message: 'target.kind must be "pos" or "bearing"' },
      };
    }

    const mode: AgentNavMode =
      typeof args.mode === 'string' && VALID_NAV_MODES.has(args.mode)
        ? (args.mode as AgentNavMode)
        : 'walk';
    const requestedMaxS = finiteOpt(args.maxDurationS) ?? 10;
    const maxDurationS = Math.max(0.5, Math.min(MCP_MAX_MOVE_DURATION_S, requestedMaxS));
    const walkSystem = createHeadlessWalkSystem(session.runtime.ground);
    const runResult = runAutopilotSimulation(
      session.world,
      [walkSystem],
      {
        target,
        mode,
        arrivalRadiusM: finiteOpt(args.arrivalRadiusM),
        maxDurationS,
        run: typeof args.run === 'boolean' ? args.run : true,
        ground: session.runtime.ground,
        water: null,
      },
      1 / 20, // 20 Hz headless steps keep Worker CPU < 10 ms even for full 20 s walks
    );
    if (worldAccess === 'shared') {
      await emitAgentPresencePose(
        {
          ringKey,
          authorId: identity.authorId,
          mode,
          pos: runResult.finalPos,
          yawRad: (runResult.surroundings.pose.yawDeg * Math.PI) / 180,
          pitchRad: (runResult.surroundings.pose.pitchDeg * Math.PI) / 180,
          circumferenceM: session.runtime.spec.circumferenceM,
        },
        env,
        opts.onAgentPose,
      );
    }
    return okResult({
      ringKey,
      authorId: identity.authorId,
      move: runResult,
    });
  }

  // toolName === 'render_topo_card'
  const view: TopoCardView = args.view === 'horizon' ? 'horizon' : 'topdown';
  const surroundings = observeSurroundings(session.world, {
    ctx: session.runtime.ctx,
    ground: session.runtime.ground,
    water: null,
    radiusM: finiteOpt(args.radiusM) ?? (view === 'horizon' ? 1_200 : 160),
    maxItems: 24,
  });
  const card = renderTopoCard(session.world, {
    view,
    radiusM: finiteOpt(args.radiusM),
    widthPx: finiteOpt(args.widthPx),
    heightPx: finiteOpt(args.heightPx),
    ctx: session.runtime.ctx,
    ground: session.runtime.ground,
    water: null,
    radar: surroundings.radar,
    pose: surroundings.pose,
  });
  return okResult(
    {
      ringKey: aliasRingKey(ringKey),
      view: card.view,
      widthPx: card.widthPx,
      heightPx: card.heightPx,
      radiusM: card.radiusM,
      mimeType: card.mimeType,
      habitat: card.habitat,
      svg: card.svg,
    },
    card.svg,
  );
}
