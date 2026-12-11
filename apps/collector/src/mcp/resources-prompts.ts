// Native MCP 2025-03-26 Resources (`resources/list`, `resources/templates/list`, `resources/read`)
// and Prompts (`prompts/list`, `prompts/get`) for Arcward's Remote Headless MCP server.
import type { Env } from '../env.ts';
import { parseRingKey } from '../routes/world-validate.ts';
import { buildWorldGeneratorCatalog } from './catalog.ts';
import { buildWorldExpeditionBrief } from './compare-brief.ts';
import { aliasRingKey, MCP_UNTRUSTED_ID_NOTICE } from './id-alias.ts';
import { buildHabitatProfile } from './profile.ts';
import { buildWorldTransitAndCaves, validateStrictRingKey } from './v9-orbital-shared-transit.ts';
import { buildWorldTerrainProfile } from './vista-profile.ts';
import { queryWorldActivity } from './world-activity.ts';
import { createHeadlessMcpSession } from './world-session.ts';

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceTemplateDescriptor {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceContent {
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description: string;
  readonly required?: boolean;
}

export interface McpPromptDescriptor {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly McpPromptArgument[];
}

export interface McpPromptMessage {
  readonly role: 'user' | 'assistant';
  readonly content: {
    readonly type: 'text';
    readonly text: string;
  };
}

export interface McpPromptResult {
  readonly description: string;
  readonly messages: readonly McpPromptMessage[];
}

export type McpProtocolOutcome<T> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly message: string };

export const MCP_RESOURCES: readonly McpResourceDescriptor[] = [
  {
    uri: 'arcward://generators',
    name: 'Arcward World Generators & Habitat Presets',
    description:
      "Live catalog of all registered @arcward/worldgen pluggable world generators and curated Open Ring / O'Neill cylinder presets.",
    mimeType: 'application/json',
  },
  {
    uri: 'arcward://guide/navigation',
    name: 'Arcward Navigation & Safety Guide',
    description:
      "Concise agent guide covering wrap-safe (ts0, s, u, h) ring coordinates, O'Neill Option B window-strip safety, avoidWindowStrips routing, and /w/ shared-world beacons.",
    mimeType: 'text/markdown',
  },
];

export const MCP_RESOURCE_TEMPLATES: readonly McpResourceTemplateDescriptor[] = [
  {
    uriTemplate: 'arcward://world/{ringKey}/profile',
    name: "Open Ring / O'Neill Habitat Astrophysics Profile",
    description:
      'Live physical astrophysics profile for any canonical ring key or preset (radius, circumference, spin period, g(h) gravity curve, Coriolis, and Option B strip geometry).',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'arcward://world/{ringKey}/activity',
    name: 'Shared World Live Activity & Collaborator Breakdown',
    description: `JSON snapshot of recent shared edits, community cairns/annotations, agent-vs-human collaborator breakdown, and Option B safe coordinates for any canonical ring key. ${MCP_UNTRUSTED_ID_NOTICE}`,
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'arcward://world/{ringKey}/expedition-brief',
    name: 'LLM-Ready World Expedition Field Briefing',
    description: `Concise 1-page Markdown field briefing combining habitat class (Open Ring / Island Three / Deep Cylinder), active generator, Option B safe Land Strip coordinates, recent D1 activity totals, and copy-ready observe_surroundings / plan_route parameters. ${MCP_UNTRUSTED_ID_NOTICE}`,
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'arcward://world/{ringKey}/terrain-profile',
    name: 'Open Ring / O’Neill Geographic Terrain Cross-Section Profile',
    description:
      'Structured JSON geographic cross-section digest of any ring or cylinder: active generator out of 26+ WASM worlds, habitat class, min/max/mean elevation, ocean fraction %, highest sampled peak & coordinates, 12-slice cross-section, Option B strip geometry, and recommended render flags.',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'arcward://world/{ringKey}/transit-and-caves',
    name: 'Option B–Safe Transit Hubs & Cave/Starwell Entrances',
    description:
      'Structured JSON expedition catalog of deterministic Option B–safe transit hubs and nearby natural cave / starwell entrance coordinates over @arcward/worldgen (future-proof across 26+ WASM world generators).',
    mimeType: 'application/json',
  },
];

export const MCP_PROMPTS: readonly McpPromptDescriptor[] = [
  {
    name: 'explore-ringworld',
    description:
      'Structured expedition briefing guiding an AI agent to observe surroundings, scan terrain, route to a landmark, and optionally leave a shared-world cairn or beacon.',
    arguments: [
      {
        name: 'ringKey',
        description: 'Canonical ring key or preset (e.g. "amber-hollow").',
        required: true,
      },
      {
        name: 'goal',
        description:
          'Optional scouting focus (e.g. "overlook", "waterfall", "ruin", "shoreline", or a short expedition theme).',
        required: false,
      },
    ],
  },
  {
    name: 'survey-oneill-cylinder',
    description:
      "Mission prompt tailored to closed O'Neill cylinders (Option A continuous or Option B 3+3 banded windows) using get_habitat_profile and avoidWindowStrips: true.",
    arguments: [
      {
        name: 'ringKey',
        description:
          'Cylinder preset or ring key (e.g. "island-three-banded", "island-three", "amber-hollow").',
        required: true,
      },
      {
        name: 'bands',
        description:
          'Optional strip count ("1" for Option A continuous, "6" for Option B 3 land + 3 glass window strips).',
        required: false,
      },
    ],
  },
  {
    name: 'compare-world-biomes',
    description:
      'Guided pluggable world-generator comparison prompt using list_world_generators and preview_world_generator.',
    arguments: [
      {
        name: 'ends',
        description: 'Optional geometry filter: "rim" (open ring) or "caps" (O’Neill cylinder).',
        required: false,
      },
    ],
  },
  {
    name: 'join-live-expedition',
    description:
      'Collaborative multiplayer expedition prompt guiding an AI agent to inspect live shared-world activity, verify habitat geometry & Option B window safety, and plan a route near recent explorer landmarks.',
    arguments: [
      {
        name: 'ringKey',
        description:
          'Optional canonical ring key or preset to join (if omitted, starts by discovering active shared worlds via list_world_activity).',
        required: false,
      },
      {
        name: 'goal',
        description:
          'Optional collaborative focus (e.g. "scout-beacon", "extend-trail", "survey-overlook").',
        required: false,
      },
    ],
  },
  {
    name: 'plan_multi_agent_expedition',
    description:
      'Coordinates an AI agent or human + AI party to inspect live shared-world activity, plan a multi-waypoint scenic circuit via plan_scenic_circuit, survey landmarks safely on Option B land strips, and publish structured findings to /w/<ring>.',
    arguments: [
      {
        name: 'ringKey',
        description:
          'Optional canonical ring key or preset (e.g. "island-three-banded", "amber-hollow").',
        required: false,
      },
      {
        name: 'partySize',
        description: 'Optional explorer party size ("1".."8", default "2").',
        required: false,
      },
      {
        name: 'goal',
        description:
          'Optional mission objective (e.g. "aerial-survey", "biome-catalog", "beacon-relay").',
        required: false,
      },
    ],
  },
];

const NAVIGATION_GUIDE_MD = `# Arcward Agent Navigation & Safety Guide

## 1. Wrap-Safe Ring Coordinates \`(ts0, s, u, h)\`
- **Circumferential coordinate:** \`ts0\` is the level-0 \`64 m\` tile index around the ring (\`0 .. C/64 - 1\`); \`s\` is the metre offset inside that tile (\`[0, 64)\`). Distance wraps seamlessly across \`s = 0 / C\`.
- **Cross-ring / axial coordinate:** \`u\` is metres from the centerline (\`[-widthM/2, +widthM/2]\`). Respect the \`200 m\` rim-wall / end-cap safety margin.
- **Elevation:** \`h\` is metres above sea datum (\`0 m\`). Use \`observe_surroundings\` and \`sample_local_grid\` (\`originHeightM + elevDeltaDm * 0.1\`, compact \`W/S/G/R/I/F/B\` surface codes) to inspect local terrain before moving.

## 2. O'Neill Cylinder Option B Window-Strip Safety (\`ends: "caps"\`, \`bands >= 2\`)
- Closed cylinders with even \`bands >= 2\` (e.g. \`island-three-banded\`, \`bands: 6\`) alternate **land valleys** (\`stripStatus: "land"\`) and **transparent glass solarium windows** (\`stripStatus: "window"\`) lit by 45° external solar mirrors.
- Ground-mode agents (\`walk\`, \`flycycle\`) must stay on \`land\` strips — pass \`avoidWindowStrips: true\` to \`plan_route\` to detour waypoints safely off window strips onto adjacent land strips.
- Use \`get_habitat_profile\` (or read \`arcward://world/{ringKey}/profile\`) to inspect exact centrifugal gravity \`g(h) = g_surface * max(0, 1 - h / R)\` and Coriolis acceleration before high-altitude flights toward the zero-G spin axis.

## 3. Private \`/r/\` vs Shared \`/w/\` Worlds & Beacons
- **Private \`/r/<ring>\`:** Read-only perception, routing, and SVG topo cards. Persistence (\`submit_shared_edit\`) is strictly forbidden (\`403\`).
- **Shared \`/w/<ring>\`:** Pass \`worldMode: "shared"\` and \`worldPath: "/w/<ring>"\` to emit live 3D AI-agent presence and persist closed-vocabulary cairns (\`place_cairn\`), echo-stones (\`place_echo_stone\`), or Phase-3 builds (\`submit_shared_edit\`, e.g. \`partKind: "beacon-mount"\`, \`material: "alloy"\`).
- Respect the \`35 m\` protected zone around \`spawn-origin\` and the \`128 ops/hr\` per-agent shared-edit quota.
`;

const WORLD_PROFILE_URI_RE = /^arcward:\/\/world\/([^/]+)\/profile$/;
const WORLD_ACTIVITY_URI_RE = /^arcward:\/\/world\/([^/]+)\/activity$/;
const WORLD_BRIEF_URI_RE = /^arcward:\/\/world\/([^/]+)\/expedition-brief$/;
const WORLD_TERRAIN_PROFILE_URI_RE = /^arcward:\/\/world\/([^/]+)\/terrain-profile$/;
const WORLD_TRANSIT_CAVES_URI_RE = /^arcward:\/\/world\/([^/]+)\/transit-and-caves$/;

/** Reads a static or templated `arcward://` MCP resource URI. */
export async function readMcpResource(
  uri: string,
  env: Env,
): Promise<McpProtocolOutcome<{ readonly contents: readonly McpResourceContent[] }>> {
  const trimmed = uri.trim();
  if (!trimmed) {
    return { ok: false, message: 'uri must be a non-empty string' };
  }

  if (trimmed === 'arcward://generators') {
    const catalog = buildWorldGeneratorCatalog();
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: 'arcward://generators',
            mimeType: 'application/json',
            text: JSON.stringify(catalog, null, 2),
          },
        ],
      },
    };
  }

  if (trimmed === 'arcward://guide/navigation') {
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: 'arcward://guide/navigation',
            mimeType: 'text/markdown',
            text: NAVIGATION_GUIDE_MD,
          },
        ],
      },
    };
  }

  const m = WORLD_PROFILE_URI_RE.exec(trimmed);
  if (m) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(m[1] ?? '');
    } catch {
      return { ok: false, message: `invalid URI encoding in "${trimmed}"` };
    }
    const ringKey = parseRingKey(decoded);
    if (!ringKey) {
      return { ok: false, message: `invalid ringKey "${decoded}" in resource URI` };
    }
    const session = await createHeadlessMcpSession({ ringKey, hydrateD1: false }, env);
    if (!session) {
      return { ok: false, message: `unable to resolve ringKey "${ringKey}"` };
    }
    const profile = buildHabitatProfile(session.runtime.spec, session.footPos);
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: `arcward://world/${encodeURIComponent(ringKey)}/profile`,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                ringKey,
                canonicalRingKey: session.canonicalRingKey,
                profile,
              },
              null,
              2,
            ),
          },
        ],
      },
    };
  }

  const am = WORLD_ACTIVITY_URI_RE.exec(trimmed);
  if (am) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(am[1] ?? '');
    } catch {
      return { ok: false, message: `invalid URI encoding in "${trimmed}"` };
    }
    const ringKey = parseRingKey(decoded);
    if (!ringKey) {
      return { ok: false, message: `invalid ringKey "${decoded}" in resource URI` };
    }
    const snapshot = await queryWorldActivity(env, {
      ringKey,
      limit: 25,
      authorType: 'all',
    });
    const displayRingKey = aliasRingKey(ringKey);
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: `arcward://world/${encodeURIComponent(displayRingKey)}/activity`,
            mimeType: 'application/json',
            text: JSON.stringify(snapshot, null, 2),
          },
        ],
      },
    };
  }

  const bm = WORLD_BRIEF_URI_RE.exec(trimmed);
  if (bm) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(bm[1] ?? '');
    } catch {
      return { ok: false, message: `invalid URI encoding in "${trimmed}"` };
    }
    const ringKey = parseRingKey(decoded);
    if (!ringKey) {
      return { ok: false, message: `invalid ringKey "${decoded}" in resource URI` };
    }
    const briefMd = await buildWorldExpeditionBrief(ringKey, env);
    if (!briefMd) {
      return { ok: false, message: `unable to resolve ringKey "${ringKey}"` };
    }
    const displayRingKey = aliasRingKey(ringKey);
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: `arcward://world/${encodeURIComponent(displayRingKey)}/expedition-brief`,
            mimeType: 'text/markdown',
            text: briefMd,
          },
        ],
      },
    };
  }

  const tm = WORLD_TERRAIN_PROFILE_URI_RE.exec(trimmed);
  if (tm) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(tm[1] ?? '');
    } catch {
      return { ok: false, message: `invalid URI encoding in "${trimmed}"` };
    }
    const ringKey = parseRingKey(decoded);
    if (!ringKey) {
      return { ok: false, message: `invalid ringKey "${decoded}" in resource URI` };
    }
    const terrainProfile = buildWorldTerrainProfile(ringKey);
    if (!terrainProfile) {
      return { ok: false, message: `unable to resolve ringKey "${ringKey}"` };
    }
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: `arcward://world/${encodeURIComponent(ringKey)}/terrain-profile`,
            mimeType: 'application/json',
            text: JSON.stringify(terrainProfile, null, 2),
          },
        ],
      },
    };
  }

  const tcm = WORLD_TRANSIT_CAVES_URI_RE.exec(trimmed);
  if (tcm) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(tcm[1] ?? '');
    } catch {
      return { ok: false, message: `invalid URI encoding in "${trimmed}"` };
    }
    const ringKey = validateStrictRingKey(decoded);
    if (!ringKey) {
      return { ok: false, message: `invalid ringKey "${decoded}" in resource URI` };
    }
    const transitAndCaves = buildWorldTransitAndCaves(ringKey);
    if (!transitAndCaves) {
      return { ok: false, message: `unable to resolve ringKey "${ringKey}"` };
    }
    return {
      ok: true,
      result: {
        contents: [
          {
            uri: `arcward://world/${encodeURIComponent(ringKey)}/transit-and-caves`,
            mimeType: 'application/json',
            text: JSON.stringify(transitAndCaves, null, 2),
          },
        ],
      },
    };
  }

  return { ok: false, message: `unknown resource URI: ${trimmed}` };
}

function sanitizeShortArg(raw: unknown, maxLen = 120): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\r\n\t]/g, ' ').trim();
  if (!cleaned) return null;
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return cleaned.slice(0, maxLen);
}

/** Resolves one registered MCP prompt by `name` and validated `arguments`. */
export function getMcpPrompt(
  name: string,
  rawArgs: Record<string, unknown> = {},
): McpProtocolOutcome<McpPromptResult> {
  if (name === 'explore-ringworld') {
    const ringKey = parseRingKey(typeof rawArgs.ringKey === 'string' ? rawArgs.ringKey : '');
    if (!ringKey) {
      return {
        ok: false,
        message: 'explore-ringworld requires a valid ringKey argument',
      };
    }
    const goal = sanitizeShortArg(rawArgs.goal) ?? 'overlook';
    return {
      ok: true,
      result: {
        description: `Autonomous Open Ring expedition mission for "${ringKey}" (goal: ${goal}).`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Run a structured autonomous exploration of Arcward Open Ring "${ringKey}" with scouting focus "${goal}":`,
                `1. Call \`get_habitat_profile\` for \`ringKey: "${ringKey}"\` to review scale, gravity, and atmosphere.`,
                `2. Call \`observe_surroundings\` and \`sample_local_grid\` to establish your starting position and terrain biomes.`,
                `3. Call \`list_nearby_landmarks\` (or \`scout_for\`) to pick a compelling "${goal}" destination, then call \`plan_route\` to check slope and rim warnings.`,
                `4. Execute chained \`move_to\` steps (passing each step's \`finalPos\` to the next) and capture a final \`render_topo_card\` (\`view: "horizon"\`).`,
                `5. If operating on shared world \`/w/${ringKey}\` outside the 35 m spawn-origin protected zone, optionally place a closed-vocabulary \`place_cairn\` or alloy \`beacon-mount\` via \`submit_shared_edit\`.`,
                '6. Summarize elevation gained, biomes traversed, landmarks reached, and notable vistas.',
              ].join('\n'),
            },
          },
        ],
      },
    };
  }

  if (name === 'survey-oneill-cylinder') {
    const ringKey = parseRingKey(typeof rawArgs.ringKey === 'string' ? rawArgs.ringKey : '');
    if (!ringKey) {
      return {
        ok: false,
        message: 'survey-oneill-cylinder requires a valid ringKey argument',
      };
    }
    let bands = 6;
    if (rawArgs.bands !== undefined && rawArgs.bands !== null && rawArgs.bands !== '') {
      const parsedBands = Number(rawArgs.bands);
      if (!Number.isSafeInteger(parsedBands) || parsedBands < 1 || parsedBands > 12) {
        return {
          ok: false,
          message: 'survey-oneill-cylinder bands argument must be an integer between 1 and 12',
        };
      }
      bands = parsedBands;
    }
    const isBanded = bands >= 2;
    return {
      ok: true,
      result: {
        description: `O'Neill cylinder interior survey mission for "${ringKey}" (ends: caps, bands: ${bands}).`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Conduct an astrophysics & terrain survey inside closed O'Neill cylinder "${ringKey}" (\`ends: "caps"\`, \`bands: ${bands}\`):`,
                `1. Call \`get_habitat_profile\` with \`{ ringKey: "${ringKey}", ends: "caps", bands: ${bands} }\` and record interior diameter, spin period, Coriolis acceleration, and the \`g(h)\` gravity curve from floor to axial core.`,
                `2. Call \`observe_surroundings\` and \`list_nearby_landmarks\` to confirm your current \`stripStatus\` and end-cap distance.`,
                isBanded
                  ? '3. Call `plan_route` with `avoidWindowStrips: true` so ground traversal stays safely on solid land valleys and detours around the transparent 60° glass window strips.'
                  : '3. Call `plan_route` across the continuous 360° interior valley while respecting the end-cap dome safety margin.',
                '4. Traverse 2–4 chained `move_to` waypoints, sampling `sample_local_grid` along the way and capturing a `render_topo_card` (`view: "horizon"`).',
                '5. Report habitat dimensions, `g(h)` drop-off, strip geometry, and terrain highlights.',
              ].join('\n'),
            },
          },
        ],
      },
    };
  }

  if (name === 'compare-world-biomes') {
    let endsFilter: 'rim' | 'caps' | null = null;
    if (rawArgs.ends !== undefined && rawArgs.ends !== null && rawArgs.ends !== '') {
      if (rawArgs.ends !== 'rim' && rawArgs.ends !== 'caps') {
        return {
          ok: false,
          message: 'compare-world-biomes ends argument must be "rim" or "caps"',
        };
      }
      endsFilter = rawArgs.ends;
    }
    const filterNote = endsFilter
      ? `Focus specifically on generators supporting \`ends: "${endsFilter}"\`.`
      : 'Cover both open ring (`ends: "rim"`) and closed O’Neill Cylinder (`ends: "caps"`) generators.';
    return {
      ok: true,
      result: {
        description: `Pluggable world-generator biome comparison workflow${endsFilter ? ` (ends=${endsFilter})` : ''}.`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Compare Arcward’s pluggable `@arcward/worldgen` world generators:',
                '1. Call `list_world_generators` (or read `arcward://generators`) to discover every registered generator and curated preset.',
                `2. ${filterNote}`,
                '3. For each candidate generator, call `preview_world_generator` to gather `minElevationM`, `meanElevationM`, `maxElevationM`, `oceanFraction`, Option B compatibility, and the shareable `launchUrl`.',
                '4. Present a crisp comparison table highlighting relief range, ocean coverage, recommended exploration mode, and clickable `launchUrl` links.',
              ].join('\n'),
            },
          },
        ],
      },
    };
  }

  if (name === 'join-live-expedition') {
    let ringKey: string | null = null;
    if (rawArgs.ringKey !== undefined && rawArgs.ringKey !== null && rawArgs.ringKey !== '') {
      const parsed = parseRingKey(typeof rawArgs.ringKey === 'string' ? rawArgs.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          message: 'join-live-expedition ringKey argument must be a valid canonical ring key',
        };
      }
      ringKey = parsed;
    }
    const goal = sanitizeShortArg(rawArgs.goal) ?? 'collaborative-survey';
    const worldStep = ringKey
      ? `1. Call \`list_world_activity\` with \`{ ringKey: "${ringKey}" }\` (or read \`arcward://world/${ringKey}/activity\`) to inspect recent human and AI-agent shared edits, cairns, and Option B \`safePos\` coordinates.`
      : '1. Call `list_world_activity` with no `ringKey` to discover the most active shared `/w/<ring>` worlds, collaborator breakdown (`humans` vs `agents`), and recent Option B `safePos` coordinates, then select a target `ringKey`.';
    const targetRef = ringKey ? `"${ringKey}"` : 'the chosen `ringKey`';
    const worldPathRef = ringKey ? `\`/w/${ringKey}\`` : '`/w/<ringKey>`';
    return {
      ok: true,
      result: {
        description: `Collaborative live shared-world expedition${ringKey ? ` on "${ringKey}"` : ''} (goal: ${goal}).`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Join a live collaborative expedition on Arcward ${targetRef} with focus "${goal}":`,
                worldStep,
                `2. Call \`get_habitat_profile\` for ${targetRef} to verify scale, gravity curve \`g(h)\`, and whether the habitat uses O'Neill Option B glass window strips (\`ends: "caps"\`, \`bands >= 2\`).`,
                `3. Call \`observe_surroundings\` and \`plan_route\` (with \`avoidWindowStrips: true\` whenever on an Option B cylinder) targeting recent explorer landmarks using each activity entry's \`safePos\` coordinate.`,
                `4. Execute 2–4 chained \`move_to\` steps with \`worldMode: "shared"\` and \`worldPath: ${worldPathRef}\`, sampling \`sample_local_grid\` and capturing a \`render_topo_card\` (\`view: "horizon"\`).`,
                '5. If contributing a complementary closed-vocabulary `place_cairn` or alloy `beacon-mount` via `submit_shared_edit`, stay outside the 35 m `spawn-origin` protected zone and strictly on solid land strips (`stripStatus !== "window"`).',
                '6. Summarize active collaborators seen, landmarks visited, route safety checks, and any shared contributions placed.',
              ].join('\n'),
            },
          },
        ],
      },
    };
  }

  if (name === 'plan_multi_agent_expedition') {
    let ringKey: string | null = null;
    if (rawArgs.ringKey !== undefined && rawArgs.ringKey !== null && rawArgs.ringKey !== '') {
      const parsed = parseRingKey(typeof rawArgs.ringKey === 'string' ? rawArgs.ringKey : '');
      if (!parsed) {
        return {
          ok: false,
          message:
            'plan_multi_agent_expedition ringKey argument must be a valid canonical ring key',
        };
      }
      ringKey = parsed;
    }
    let partySize = 2;
    if (rawArgs.partySize !== undefined && rawArgs.partySize !== null && rawArgs.partySize !== '') {
      const n = Number(rawArgs.partySize);
      if (!Number.isSafeInteger(n) || n < 1 || n > 8) {
        return {
          ok: false,
          message: 'plan_multi_agent_expedition partySize argument must be an integer 1..8',
        };
      }
      partySize = n;
    }
    const goal = sanitizeShortArg(rawArgs.goal) ?? 'scenic-circuit-survey';
    const worldLabel = ringKey ? `"${ringKey}"` : 'the most active shared world';
    const briefRef = ringKey
      ? `\`arcward://world/${ringKey}/expedition-brief\``
      : '`arcward://world/{ringKey}/expedition-brief`';
    const circuitCall = ringKey
      ? `\`plan_scenic_circuit({ ringKey: "${ringKey}", stops: 4, mode: "soar", loop: true })\``
      : '`plan_scenic_circuit({ ringKey: "<chosenRing>", stops: 4, mode: "soar", loop: true })`';
    const worldPathRef = ringKey ? `\`/w/${ringKey}\`` : '`/w/<ringKey>`';

    return {
      ok: true,
      result: {
        description: `Multi-agent expedition coordinator (${partySize} explorer${partySize === 1 ? '' : 's'}) on ${worldLabel} (goal: ${goal}).`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Coordinate a ${partySize}-explorer human + AI party expedition on Arcward ${worldLabel} with mission goal "${goal}":`,
                `1. Call \`list_world_activity\` ${ringKey ? `with \`{ ringKey: "${ringKey}" }\`` : 'globally'} and read ${briefRef} to inspect active collaborators, habitat class (Open Ring / Island Three / Deep Cylinder), and Option B land-strip geometry.`,
                `2. Call ${circuitCall} to generate a wrap-safe, Option B land-strip-safe multi-waypoint circuit (confirm \`optionBSafe: true\` and zero glass window stops) and share its \`shareUrl\` with human teammates.`,
                '3. Assign sequential circuit stops across the party: at each waypoint call `observe_surroundings`, `list_nearby_landmarks`, and `plan_route` (`avoidWindowStrips: true` on Option B cylinders) before executing `move_to`.',
                `4. Share structured findings in ${worldPathRef} using closed-vocabulary \`place_cairn\`, \`place_echo_stone\`, or \`submit_shared_edit\` (staying outside the 35 m \`spawn-origin\` protected zone and strictly on land strips), and capture a \`render_topo_card\` at the highest overlook.`,
                '5. Produce a concise expedition debrief listing each stop visited, elevation relief, active collaborators encountered, and the shareable circuit URL.',
              ].join('\n'),
            },
          },
        ],
      },
    };
  }

  return { ok: false, message: `unknown prompt: ${name || '(empty)'}` };
}
