import {
  type Args,
  type Capability,
  defineCapability,
  type InputSchema,
  toRemoteMcpTools,
} from '@arcward/capabilities';
import {
  CAIRN_DIRECTIONS,
  CAIRN_DISTANCES,
  CAIRN_GLYPHS,
  CAIRN_SUBJECTS,
  ECHO_CADENCES,
  ECHO_TIMBRES,
} from '@arcward/sim';
import { WORLD_OP_KINDS } from '../routes/world-validate.ts';
import {
  BUILD_EDIT_ACTIONS,
  BUILD_MATERIALS,
  BUILD_PART_KINDS,
  MCP_DIG_EDIT_ACTIONS,
  SHARED_EDIT_KINDS,
  SHARED_EDIT_MAX_DIG_RADIUS_M,
  SHARED_EDIT_MIN_DIG_RADIUS_M,
} from '../shared-edits/validate.ts';
import { MAX_COMPARE_GENERATORS } from './compare-brief.ts';
import { MCP_UNTRUSTED_ID_NOTICE } from './id-alias.ts';
import { MAX_CIRCUIT_STOPS, MIN_CIRCUIT_STOPS } from './scenic-circuit.ts';
import {
  MCP_MAX_MOVE_DURATION_S,
  MCP_TOOL_NAMES,
  type McpToolDefinition,
  type McpToolName,
} from './types.ts';
import { MAX_VISTA_COUNT, MIN_VISTA_COUNT, VISTA_FEATURES } from './vista-profile.ts';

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

type ToolSpec = Omit<McpToolDefinition, 'name' | 'inputSchema'> & { inputSchema: InputSchema } & (
    | { effect: 'read'; annotations: { readOnlyHint: true } }
    | { effect: 'world-edit'; annotations: { readOnlyHint: false } }
  );

// Sustained per-agent rates, shared across tools of each effect (bursts are separate).
export const perMinute = { read: 120, 'world-edit': 6 } as const;

export function createRemoteRegistry<Context, Result>(
  handlers: Record<McpToolName, (args: Args, context: Context) => Result>,
) {
  const byAlias = new Map<string, Capability<Context, Result>>(
    MCP_TOOL_NAMES.map((alias) => {
      const spec = toolSpecs[alias];
      const cap = defineCapability({
        name: alias.replaceAll('_', '.'),
        aliases: [alias],
        summary: spec.description,
        tags: alias.split('_'),
        input: spec.inputSchema,
        surfaces: ['remote-mcp'],
        effect: spec.effect,
        budget: { perMinute: perMinute[spec.effect] },
        run: handlers[alias],
      });
      return [alias, cap] as const;
    }),
  );
  function isMcpToolName(name: string): name is McpToolName {
    return byAlias.has(name);
  }

  // Remote clients expect exactly the original aliases, not the generated arcward_* names.
  const tools: McpToolDefinition[] = [];
  const writeNames = new Set<McpToolName>();
  for (const { name, description, inputSchema } of toRemoteMcpTools([...byAlias.values()])) {
    if (!isMcpToolName(name)) continue;
    if (resolve(name).effect === 'world-edit') writeNames.add(name);
    tools.push({ name, description, annotations: toolSpecs[name].annotations, inputSchema });
  }
  function resolve(name: McpToolName) {
    const cap = byAlias.get(name);
    if (!cap) throw new Error(`Unknown remote MCP tool: ${name}`);
    return cap;
  }
  return { tools, isMcpToolName, resolve, writeNames };
}

const toolSpecs: Record<McpToolName, ToolSpec> = {
  observe_surroundings: {
    effect: 'read',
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
  sample_local_grid: {
    effect: 'read',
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
  move_to: {
    effect: 'read',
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
  scout_for: {
    effect: 'read',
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
  place_cairn: {
    effect: 'world-edit',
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
  place_echo_stone: {
    effect: 'world-edit',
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
  render_topo_card: {
    effect: 'read',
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
  list_nearby_landmarks: {
    effect: 'read',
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
  plan_route: {
    effect: 'read',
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
  get_shared_world_activity: {
    effect: 'read',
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
  list_world_generators: {
    effect: 'read',
    description:
      "Returns the live catalog of pluggable @arcward/worldgen generators and curated Open Ring / O'Neill Cylinder presets (with R, W, C, g, ends, bands) so agents can discover and spawn into any world geometry.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  submit_shared_edit: {
    effect: 'world-edit',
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
        action: { type: 'string', enum: [...MCP_DIG_EDIT_ACTIONS, ...BUILD_EDIT_ACTIONS] },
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
  preview_world_generator: {
    effect: 'read',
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
  get_habitat_profile: {
    effect: 'read',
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
  list_world_activity: {
    effect: 'read',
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
  compare_world_generators: {
    effect: 'read',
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
  plan_scenic_circuit: {
    effect: 'read',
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
  find_landmark_vista: {
    effect: 'read',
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
  plan_orbital_launch: {
    effect: 'read',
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
  list_active_shared_worlds: {
    effect: 'read',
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
};
