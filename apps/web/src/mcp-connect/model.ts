// Pure snippet generators, shared-world URL builder, WebMCP status detector, and
// collision-free `Alt+Shift+N` hotkey guard for `?flags=mcp-connect`.
// Zero DOM construction and zero heavy package imports.
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export const MCP_CONNECT_FLAG = 'mcp-connect';

/**
 * Collision-free `Alt+Shift+N` shortcut (`Alt+Shift+M` is already taken by `webmcp`
 * Pause / Take Over and `meteor-shower`, and `?flags=mcp-connect` pairs directly with `webmcp`).
 */
export const MCP_CONNECT_HOTKEY_CODE = 'KeyN';
export const MCP_CONNECT_HOTKEY_LABEL = 'Alt+Shift+N';

export const WEBMCP_SHARED_FLAGS = [
  'webmcp',
  'shared-edits',
  'live-presence',
  'explorer-avatars',
] as const;

export const SHARED_WORLD_CORE_FLAGS = ['shared-edits', 'live-presence'] as const;

export const WEBMCP_TOOL_NAMES = [
  'arcward_observe_surroundings',
  'arcward_sample_local_grid',
  'arcward_scout_for',
  'arcward_move_to',
  'arcward_set_locomotion',
  'arcward_capture_view',
  'arcward_probe_reticle',
  'arcward_list_world_generators',
  'arcward_plan_route',
  'arcward_get_environment_telemetry',
  'arcward_preview_world_generator',
  'arcward_get_world_catalog',
  'arcward_navigate_habitat',
  'arcward_compare_generators',
  'arcward_get_expedition_brief',
  'arcward_plan_scenic_circuit',
  'arcward_find_landmark_vista',
  'arcward_get_terrain_profile',
  'arcward_plan_orbital_launch',
  'arcward_get_transit_and_caves',
] as const;

export const REMOTE_MCP_TOOL_NAMES = [
  'observe_surroundings',
  'sample_local_grid',
  'move_to',
  'scout_for',
  'place_cairn',
  'place_echo_stone',
  'render_topo_card',
  'list_nearby_landmarks',
  'plan_route',
  'get_shared_world_activity',
  'list_world_generators',
  'submit_shared_edit',
  'preview_world_generator',
  'get_habitat_profile',
  'list_world_activity',
  'compare_world_generators',
  'plan_scenic_circuit',
  'find_landmark_vista',
  'plan_orbital_launch',
  'list_active_shared_worlds',
] as const;

export interface McpResourceDirectoryEntry {
  readonly uri: string;
  readonly kind: 'static' | 'template';
  readonly mimeType: string;
  readonly summary: string;
}

export interface McpPromptDirectoryEntry {
  readonly name: string;
  readonly args: string;
  readonly summary: string;
}

export const MCP_RESOURCE_DIRECTORY: readonly McpResourceDirectoryEntry[] = [
  {
    uri: 'arcward://generators',
    kind: 'static',
    mimeType: 'application/json',
    summary: 'Live catalog of all 24+ registered pluggable world generators & habitat presets.',
  },
  {
    uri: 'arcward://guide/navigation',
    kind: 'static',
    mimeType: 'text/markdown',
    summary: 'Wrap-safe coordinates, Option B 3L+3W glass-strip safety & /w/ beacon rules.',
  },
  {
    uri: 'arcward://world/{ringKey}/profile',
    kind: 'template',
    mimeType: 'application/json',
    summary: 'Live habitat astrophysics (R, C, spin period, g(h), Coriolis & Option B strips).',
  },
  {
    uri: 'arcward://world/{ringKey}/activity',
    kind: 'template',
    mimeType: 'application/json',
    summary: 'Live shared edits, cairns, agent vs human breakdown & Option B safePos coords.',
  },
  {
    uri: 'arcward://world/{ringKey}/expedition-brief',
    kind: 'template',
    mimeType: 'text/markdown',
    summary:
      '1-page LLM-ready field briefing with habitat class, Option B strips, activity & route params.',
  },
  {
    uri: 'arcward://world/{ringKey}/terrain-profile',
    kind: 'template',
    mimeType: 'application/json',
    summary:
      'Elevation cross-section, relief stats, highest peak & Option B 3L+3W strip breakdown.',
  },
  {
    uri: 'arcward://world/{ringKey}/transit-and-caves',
    kind: 'template',
    mimeType: 'application/json',
    summary: 'Transit hub & station ring network, cave entrances & Option B glass-strip exclusion.',
  },
];

export const MCP_PROMPT_DIRECTORY: readonly McpPromptDirectoryEntry[] = [
  {
    name: 'explore-ringworld',
    args: '<ringKey> [goal]',
    summary: 'Autonomous Ringworld expedition with terrain scan, route plan & horizon card.',
  },
  {
    name: 'survey-oneill-cylinder',
    args: '<ringKey> [bands]',
    summary: "O'Neill cylinder interior survey using get_habitat_profile & avoidWindowStrips.",
  },
  {
    name: 'compare-world-biomes',
    args: '[ends]',
    summary: 'Pluggable world-generator comparison with terrain stats & launch URLs.',
  },
  {
    name: 'join-live-expedition',
    args: '[ringKey] [goal]',
    summary: 'Collaborative shared-world expedition inspecting live activity & safePos coords.',
  },
  {
    name: 'plan_multi_agent_expedition',
    args: '[ringKey] [partySize] [goal]',
    summary:
      'Multi-agent rendezvous mission combining live world activity, party roles & Option B safePos coords.',
  },
];

export type McpCliSnippetId =
  | 'explore'
  | 'habitat-profile'
  | 'compare-generators'
  | 'resources-read'
  | 'prompts-get'
  | 'brief'
  | 'compare-live'
  | 'circuit'
  | 'party'
  | 'vista'
  | 'profile'
  | 'launch'
  | 'worlds'
  | 'transit-caves';

/** Builds the canonical MCP v6 expedition-brief resource URI for the active world. */
export function buildExpeditionBriefUri(ringName: string | undefined | null): string {
  return `arcward://world/${sanitizeRingSlug(ringName)}/expedition-brief`;
}

/** Builds the canonical MCP v8 terrain-profile resource URI for the active world. */
export function buildTerrainProfileUri(ringName: string | undefined | null): string {
  return `arcward://world/${sanitizeRingSlug(ringName)}/terrain-profile`;
}

/** Builds the canonical MCP v9 transit-and-caves resource URI for the active world. */
export function buildTransitCavesUri(ringName: string | undefined | null): string {
  return `arcward://world/${sanitizeRingSlug(ringName)}/transit-and-caves`;
}

export interface OptionBBandInfo {
  readonly isCylinder: boolean;
  readonly isOptionB: boolean;
  readonly rawBands: number;
  readonly bandPairs: number;
  readonly totalStrips: number;
  readonly landStrips: number;
  readonly windowStrips: number;
  readonly stripLabel: string | null;
}

/**
 * Normalizes O'Neill cylinder Option B band geometry (handling even `6` -> `3L+3W`,
 * odd pair-count `3` -> `3L+3W`, and defaulted `generator: 'oneill-banded-v1'` when `bands`
 * is omitted -> `3L+3W` = 6 total alternating Land/Window strips).
 */
export function describeOptionBBands(
  spec?: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null,
): OptionBBandInfo {
  const isCylinder = spec?.ends === 'caps';
  const gen = sanitizeGeneratorFlag(spec?.generator);
  const rawBands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands)
      ? Math.max(1, Math.min(12, Math.floor(spec.bands)))
      : isCylinder && spec?.bands === undefined && gen === 'oneill-banded-v1'
        ? 6
        : 1;
  if (!isCylinder || rawBands < 2) {
    return {
      isCylinder,
      isOptionB: false,
      rawBands,
      bandPairs: 0,
      totalStrips: 1,
      landStrips: 1,
      windowStrips: 0,
      stripLabel: null,
    };
  }
  const bandPairs = rawBands % 2 === 1 ? rawBands : Math.floor(rawBands / 2);
  const totalStrips = bandPairs * 2;
  return {
    isCylinder: true,
    isOptionB: true,
    rawBands,
    bandPairs,
    totalStrips,
    landStrips: bandPairs,
    windowStrips: bandPairs,
    stripLabel: `${bandPairs}L+${bandPairs}W Option B`,
  };
}

/** Returns a concise Option B / O'Neill cylinder navigation preview hint, or null on open rings. */
export function buildOptionBPreviewHint(
  spec?: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null,
): string | null {
  const info = describeOptionBBands(spec);
  if (info.isOptionB) {
    return `Option B ${info.landStrips}L+${info.windowStrips}W (${info.totalStrips} alternating Land/Window strips): keep walking agents on Land Strips (--avoid-windows) and interior flight altitude <= 0.85 * R.`;
  }
  if (info.isCylinder) {
    return "O'Neill Cylinder (caps): interior flight ceiling stays <= 0.85 * R; use plan_orbital_launch for rim-port handoff.";
  }
  return null;
}

export interface McpCliSnippet {
  readonly id: McpCliSnippetId;
  readonly label: string;
  readonly command: string;
}

export interface McpCliSnippetsInput {
  readonly origin: string | undefined | null;
  readonly ringName: string;
  readonly spec?: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null;
}

function sanitizeGeneratorFlag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(clean) || clean === 'ring-v1') return null;
  return clean;
}

/**
 * Generates habitat-aware copy-pasteable `tools/mcp-explorer` CLI commands pre-filled from
 * the active world (`ring`, `generator`, and `--ends caps --bands <n> --avoid-windows` when
 * viewing an O'Neill cylinder).
 */
export function buildMcpExplorerCliSnippets(input: McpCliSnippetsInput): readonly McpCliSnippet[] {
  const endpoint = `${sanitizeOrigin(input.origin)}/mcp`;
  const slug = sanitizeRingSlug(input.ringName);
  const gen = sanitizeGeneratorFlag(input.spec?.generator);
  const optionB = describeOptionBBands(input.spec);
  const isCaps = optionB.isCylinder;
  const cliBands = optionB.isOptionB ? optionB.totalStrips : optionB.rawBands;

  const cylinderArgs: string[] = [];
  if (isCaps) {
    cylinderArgs.push('--ends caps', `--bands ${cliBands}`);
  }
  const exploreExtra: string[] = [];
  if (gen) exploreExtra.push(`--generator ${gen}`);
  exploreExtra.push(...cylinderArgs);
  if (optionB.isOptionB) {
    exploreExtra.push('--avoid-windows');
  }

  const exploreSuffix = exploreExtra.length > 0 ? ` ${exploreExtra.join(' ')}` : '';
  const profileSuffix = cylinderArgs.length > 0 ? ` ${cylinderArgs.join(' ')}` : '';
  const circuitExtra: string[] = [];
  if (gen) circuitExtra.push(`--generator ${gen}`);
  circuitExtra.push(...cylinderArgs);
  const circuitSuffix = circuitExtra.length > 0 ? ` ${circuitExtra.join(' ')}` : '';

  const promptCmd = isCaps
    ? `node tools/mcp-explorer/src/cli.ts prompts --url ${endpoint} --get survey-oneill-cylinder --ring ${slug} --bands ${cliBands}`
    : `node tools/mcp-explorer/src/cli.ts prompts --url ${endpoint} --get explore-ringworld --ring ${slug} --goal overlook`;

  return [
    {
      id: 'explore',
      label: 'Autonomous Expedition + Beacon',
      command: `node tools/mcp-explorer/src/cli.ts explore --url ${endpoint} --ring ${slug} --agent explorer --steps 6 --leave-beacon${exploreSuffix}`,
    },
    {
      id: 'habitat-profile',
      label: 'Habitat Astrophysics Profile',
      command: `node tools/mcp-explorer/src/cli.ts habitat-profile --url ${endpoint} --ring ${slug}${profileSuffix}`,
    },
    {
      id: 'compare-generators',
      label: 'Pluggable World-Generator Comparison',
      command: `node tools/mcp-explorer/src/cli.ts compare-generators --url ${endpoint}`,
    },
    {
      id: 'resources-read',
      label: 'Read Native MCP World Resource',
      command: `node tools/mcp-explorer/src/cli.ts resources --url ${endpoint} --read arcward://world/${slug}/profile`,
    },
    {
      id: 'prompts-get',
      label: 'Render Native MCP Mission Prompt',
      command: promptCmd,
    },
    {
      id: 'brief',
      label: '1-Page LLM Expedition Brief (MCP v6)',
      command: `node tools/mcp-explorer/src/cli.ts brief --url ${endpoint} --ring ${slug}`,
    },
    {
      id: 'compare-live',
      label: 'Live Biome Comparison in 1 Call (MCP v6)',
      command: `node tools/mcp-explorer/src/cli.ts compare-live --url ${endpoint} --ring ${slug}${profileSuffix}`,
    },
    {
      id: 'circuit',
      label: 'Scenic Circuit Planner (MCP v7)',
      command: `node tools/mcp-explorer/src/cli.ts circuit --url ${endpoint} --ring ${slug}${circuitSuffix}`,
    },
    {
      id: 'party',
      label: 'Multi-Agent Party Briefing (MCP v7)',
      command: `node tools/mcp-explorer/src/cli.ts party --url ${endpoint} --ring ${slug} --party-size 3`,
    },
    {
      id: 'vista',
      label: 'Landmark Vista & Camera Jump (MCP v8)',
      command: `node tools/mcp-explorer/src/cli.ts vista --url ${endpoint} --ring ${slug}${circuitSuffix} --count 3`,
    },
    {
      id: 'profile',
      label: 'Terrain Elevation Cross-Section (MCP v8)',
      command: `node tools/mcp-explorer/src/cli.ts profile --url ${endpoint} --ring ${slug}`,
    },
    {
      id: 'launch',
      label: 'Orbital Launch & Transfer Plan (MCP v9)',
      command: `node tools/mcp-explorer/src/cli.ts launch --url ${endpoint} --ring ${slug}${profileSuffix}`,
    },
    {
      id: 'worlds',
      label: 'Active Shared /w/ Worlds (MCP v9)',
      command: `node tools/mcp-explorer/src/cli.ts worlds --url ${endpoint} --limit 10`,
    },
    {
      id: 'transit-caves',
      label: 'Transit Hubs & Cave Network (MCP v9)',
      command: `node tools/mcp-explorer/src/cli.ts transit-caves --url ${endpoint} --ring ${slug}`,
    },
  ];
}

export const SAFE_AGENT_GUARDRAILS: readonly {
  readonly label: string;
  readonly detail: string;
}[] = [
  {
    label: 'Private /r/ Rings Stay Offline',
    detail: 'Default /r/<ring> visits never publish presence or shared edits over the network.',
  },
  {
    label: 'Explicit agent: Identity Badges',
    detail:
      'Shared /w/<ring> worlds require agent:<provider>:<slug> headers and badged 3D avatars.',
  },
  {
    label: 'Authoritative Rate & Spawn Limits',
    detail:
      'Collector enforces 128 ops/hr agent edit quotas and 35 m protected spawn/landmark zones.',
  },
  {
    label: '1-Click Human Sovereignty',
    detail:
      'Pause / Take Over WebMCP (Alt+Shift+M) or Hide AI Agents (Alt+Shift+V) at any instant.',
  },
];

export interface NavigatorModelContextLike {
  readonly modelContext?: {
    readonly registerTool?: unknown;
  };
}

export interface WebMcpStatusSnapshot {
  readonly apiAvailable: boolean;
  readonly flagEnabled: boolean;
  readonly inSharedWorld: boolean;
  readonly tools: readonly string[];
}

export function sanitizeOrigin(rawOrigin: string | undefined | null): string {
  if (typeof rawOrigin === 'string') {
    const trimmed = rawOrigin.trim().replace(/\/+$/, '');
    if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(trimmed)) {
      return trimmed;
    }
  }
  return 'https://arcward.app';
}

export function sanitizeRingSlug(rawRing: string | undefined | null): string {
  if (typeof rawRing === 'string') {
    const clean = rawRing
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '');
    if (clean.length > 0) return clean.slice(0, 64);
  }
  return 'amber-reach';
}

/** Generates a ready-to-paste `mcpServers` JSON config targeting `${origin}/mcp`. */
export function buildMcpServerConfigJson(
  rawOrigin: string | undefined | null,
  agentId = 'agent:claude:explorer',
): string {
  const origin = sanitizeOrigin(rawOrigin);
  const safeAgent = /^agent:[a-z0-9-]+:[a-z0-9-]+$/.test(agentId)
    ? agentId
    : 'agent:claude:explorer';
  const payload = {
    mcpServers: {
      arcward: {
        type: 'streamable-http',
        url: `${origin}/mcp`,
        headers: {
          'X-Arcward-Agent-Id': safeAgent,
        },
      },
    },
  };
  return JSON.stringify(payload, null, 2);
}

export interface SharedWorldUrlInput {
  readonly ringName: string;
  readonly search?: string;
  readonly hash?: string;
  readonly enableWebMcpSuite?: boolean;
}

/**
 * Builds a safe same-origin relative `/w/<ring>?...` URL preserving world parameters
 * (`ends`, `bands`, `gen`, `radius`, `width`, `q`, `t`) and merging the live shared-world
 * (`shared-edits`, `live-presence`) + WebMCP + Explorer Avatars flag suite.
 */
export function buildSharedWorldRelativeUrl(input: SharedWorldUrlInput): string {
  const slug = sanitizeRingSlug(input.ringName);
  const params = new URLSearchParams(input.search ?? '');
  const existingFlags = (params.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter((f) => f.length > 0);
  const flagSet = new Set(existingFlags);
  if (input.enableWebMcpSuite !== false) {
    for (const f of WEBMCP_SHARED_FLAGS) flagSet.add(f);
  } else {
    for (const f of SHARED_WORLD_CORE_FLAGS) flagSet.add(f);
  }
  if (flagSet.size > 0) {
    params.set('flags', [...flagSet].join(','));
  }
  const qs = params.toString();
  const hash = typeof input.hash === 'string' && input.hash.startsWith('#') ? input.hash : '';
  return `/w/${slug}${qs ? `?${qs}` : ''}${hash}`;
}

export function isSafeRelativeNavigationUrl(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//');
}

/** Formats a concise human-readable world/habitat summary for the explorer prompt. */
export function describeWorldPreset(
  spec?: Pick<RingSpec, 'name' | 'ringClass' | 'ends' | 'bands' | 'generator'> | null,
): string {
  if (!spec) return 'Open Ringworld';
  if (spec.ends === 'caps') {
    const info = describeOptionBBands(spec);
    const bands = info.isOptionB
      ? info.rawBands % 2 === 1
        ? ` · ${info.rawBands}-pair (${info.stripLabel})`
        : ` · ${info.rawBands}-band (${info.stripLabel})`
      : '';
    const gen = spec.generator ? ` (${spec.generator})` : '';
    return `O'Neill Cylinder${bands}${gen}`;
  }
  const cls = spec.ringClass ? ` (${spec.ringClass})` : '';
  return `Open Ringworld${cls}`;
}

export interface ExplorerPromptInput {
  readonly origin: string | undefined | null;
  readonly ringName: string;
  readonly worldSummary: string;
  readonly sharedRelativeUrl: string;
  readonly pos?: RingPos | null;
  readonly spec?: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null;
  readonly worldGeneratorCount?: number;
  readonly inSharedWorld?: boolean;
}

/** Generates a 1-click prompt pre-filled with active world, `/w/` URL, MCP v9 endpoint, Option B hint, and `(s, u)`. */
export function buildExplorerPrompt(input: ExplorerPromptInput): string {
  const origin = sanitizeOrigin(input.origin);
  const slug = sanitizeRingSlug(input.ringName);
  const rel = isSafeRelativeNavigationUrl(input.sharedRelativeUrl)
    ? input.sharedRelativeUrl
    : `/w/${slug}?flags=${SHARED_WORLD_CORE_FLAGS.join(',')}`;
  const fullSharedUrl = `${origin}${rel}`;
  const sM = input.pos ? Math.round(absS(input.pos)) : 0;
  const uM = input.pos && Number.isFinite(input.pos.u) ? Math.round(input.pos.u) : 0;
  const hM = input.pos && Number.isFinite(input.pos.h) ? Math.round(input.pos.h) : 12;
  const genCount =
    typeof input.worldGeneratorCount === 'number' &&
    Number.isFinite(input.worldGeneratorCount) &&
    input.worldGeneratorCount >= 1
      ? Math.floor(input.worldGeneratorCount)
      : null;
  const endpointSuffix = genCount
    ? ` (Remote MCP v9: ${REMOTE_MCP_TOOL_NAMES.length} tools · ${MCP_RESOURCE_DIRECTORY.length} resources · ${genCount} world generators)`
    : ` (Remote MCP v9: ${REMOTE_MCP_TOOL_NAMES.length} tools · ${MCP_RESOURCE_DIRECTORY.length} resources)`;
  const optionBHint = buildOptionBPreviewHint(input.spec);

  const lines = [
    `Join me as an AI Explorer in Arcward!`,
    `- World: ${slug} — ${input.worldSummary}`,
    `- Shared World URL: ${fullSharedUrl}`,
    `- MCP Endpoint: ${origin}/mcp${endpointSuffix}`,
    `- Transit & Caves Resource: ${buildTransitCavesUri(slug)}`,
  ];
  if (input.inSharedWorld === true) {
    lines.push('- Session Mode: Live Shared /w/ (co-exploration active)');
  }
  if (optionBHint) {
    lines.push(`- Habitat Guidance: ${optionBHint}`);
  }
  lines.push(
    `- Rendezvous Coordinates: s = ${sM} m, u = ${uM} m, h = ${hM} m`,
    `Start by calling observe_surroundings (or arcward_observe_surroundings), plan_orbital_launch, and scout nearby landmarks around (s=${sM}, u=${uM}).`,
  );
  return lines.join('\n');
}

/** Inspects `navigator.modelContext`, active flags, and pathname for the WebMCP Status Card. */
export function detectWebMcpStatus(
  nav: NavigatorModelContextLike | undefined,
  activeFlags: readonly string[],
  pathname: string | undefined,
): WebMcpStatusSnapshot {
  let apiAvailable = false;
  try {
    apiAvailable = typeof nav?.modelContext?.registerTool === 'function';
  } catch {
    apiAvailable = false;
  }
  const flagEnabled = activeFlags.includes('webmcp');
  const inSharedWorld = typeof pathname === 'string' && /^\/w\/[^/]+/i.test(pathname);
  return {
    apiAvailable,
    flagEnabled,
    inSharedWorld,
    tools: WEBMCP_TOOL_NAMES,
  };
}

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document.body mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures.
    }
  }
  return false;
}

function hasOtherModalOpen(doc: Document | null | undefined, ownDialog: Element | null): boolean {
  if (!doc) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      for (const el of doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])')) {
        if (el !== ownDialog) return true;
      }
      return false;
    } catch {
      // Fall through.
    }
  }
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      const m = doc.querySelector('[aria-modal="true"]:not([hidden])');
      return m != null && m !== ownDialog;
    } catch {
      return false;
    }
  }
  return false;
}

export type McpConnectKeyEvent = Pick<
  KeyboardEvent,
  | 'defaultPrevented'
  | 'repeat'
  | 'isComposing'
  | 'keyCode'
  | 'altKey'
  | 'shiftKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'code'
  | 'target'
> & { composedPath?: () => readonly EventTarget[] };

/**
 * Returns true strictly for unblocked `Alt+Shift+N` presses outside inputs, `.aw-clean`,
 * and other open modals.
 */
export function shouldToggleMcpConnectKey(
  e: McpConnectKeyEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
  ownDialog: Element | null = null,
): boolean {
  if (e.defaultPrevented || e.repeat) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== MCP_CONNECT_HOTKEY_CODE) {
    return false;
  }
  if (hasCleanModeActive(doc)) return false;
  if (hasOtherModalOpen(doc, ownDialog)) return false;

  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0];
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target)) return false;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return false;
  }
  return true;
}
