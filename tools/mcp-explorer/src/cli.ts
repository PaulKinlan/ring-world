// Standalone runnable CLI for test-driving Arcward's Remote Headless MCP server:
//   node tools/mcp-explorer/src/cli.ts explore --url https://arcward.app/mcp --ring island-three-banded --agent scout-1 --steps 5 --format md
//   node tools/mcp-explorer/src/cli.ts compare-generators --url https://arcward.app/mcp
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  type ActivityAuthorFilter,
  fetchWorldActivity,
  formatCollaborativeJoin,
  formatWorldActivity,
  runCollaborativeJoin,
} from './activity.ts';
import {
  ArcwardMcpClient,
  DEFAULT_AGENT_ID,
  DEFAULT_MCP_URL,
  type ExploreLoopResult,
  isValidAgentId,
} from './client.ts';
import {
  compareWorldGenerators,
  formatExpeditionJournal,
  formatGeneratorComparison,
  type OutputFormat,
  runAutonomousExpedition,
} from './expedition.ts';
import {
  fetchPromptGet,
  fetchPromptsCatalog,
  fetchResourceRead,
  fetchResourcesCatalog,
  formatPromptGet,
  formatPromptsCatalog,
  formatResourceRead,
  formatResourcesCatalog,
} from './resources-prompts.ts';
import {
  fetchGeneratorPreview,
  fetchHabitatProfile,
  formatGeneratorPreview,
  formatHabitatProfile,
} from './v4.ts';
import {
  fetchExpeditionBrief,
  fetchLiveGeneratorComparison,
  formatExpeditionBrief,
  formatLiveGeneratorComparison,
  parseGeneratorsCsv,
} from './v6.ts';
import {
  fetchPartyExpedition,
  fetchScenicCircuit,
  formatPartyExpedition,
  formatScenicCircuit,
  type ScenicCircuitEnds,
  type ScenicCircuitMode,
} from './v7.ts';
import {
  fetchLandmarkVista,
  fetchTerrainProfile,
  formatLandmarkVista,
  formatTerrainProfile,
  type LandmarkVistaEnds,
  type LandmarkVistaFeature,
  MAX_VISTA_COUNT,
  MIN_VISTA_COUNT,
  VISTA_FEATURES,
} from './v8.ts';
import {
  assertStrictRingKeyArg,
  fetchActiveSharedWorlds,
  fetchOrbitalLaunch,
  fetchTransitAndCaves,
  formatActiveSharedWorlds,
  formatOrbitalLaunch,
  formatTransitAndCaves,
  MAX_ACTIVE_WORLDS_LIMIT,
  type OrbitalLaunchEnds,
} from './v9.ts';
import { fetchHostedHealthReport, formatHostedHealthReport } from './v11.ts';

export type CliCommand =
  | 'explore'
  | 'compare-generators'
  | 'habitat-profile'
  | 'preview-generator'
  | 'resources'
  | 'prompts'
  | 'activity'
  | 'join'
  | 'brief'
  | 'compare-live'
  | 'circuit'
  | 'party'
  | 'vista'
  | 'profile'
  | 'launch'
  | 'worlds'
  | 'transit-caves'
  | 'health';

export interface CliConfig {
  readonly command: CliCommand;
  readonly url: string;
  readonly ringKey: string;
  readonly explicitRing: boolean;
  readonly seed?: string;
  readonly agentId: string;
  readonly bearerToken?: string;
  readonly steps: number;
  readonly bearingDeg: number;
  readonly explicitBearing: boolean;
  readonly stepDistM: number;
  readonly mode: 'walk' | 'glide' | 'flycycle' | 'ship';
  readonly circuitMode?: ScenicCircuitMode;
  readonly stops?: number;
  readonly loop: boolean;
  readonly partySize?: number;
  readonly vistaFeature?: LandmarkVistaFeature;
  readonly vistaCount?: number;
  readonly jumpRank?: number;
  readonly targetRingKey?: string;
  readonly includeCuratedFallback: boolean;
  readonly worldMode: 'private' | 'shared';
  readonly explicitWorldMode: boolean;
  readonly ends?: 'rim' | 'caps';
  readonly circuitEnds?: ScenicCircuitEnds;
  readonly vistaEnds?: LandmarkVistaEnds;
  readonly launchEnds?: OrbitalLaunchEnds;
  readonly bands?: number;
  readonly generator?: string;
  readonly generators?: readonly string[];
  readonly readUri?: string;
  readonly promptName?: string;
  readonly goal?: string;
  readonly authorType: ActivityAuthorFilter;
  readonly limit?: number;
  readonly avoidWindowStrips: boolean;
  readonly leaveBeacon: boolean;
  readonly cardView: 'horizon' | 'topdown';
  readonly saveSvg?: string;
  readonly format: OutputFormat;
  readonly jsonOutput: boolean;
  readonly help: boolean;
}

const VALID_MODES = new Set(['walk', 'glide', 'flycycle', 'ship']);
const VALID_CIRCUIT_MODES = new Set(['fly', 'soar', 'walk']);
const VALID_VISTA_FEATURES = new Set<string>(VISTA_FEATURES);
const VALID_FORMATS = new Set(['text', 'md', 'json']);
const VALID_AUTHORS = new Set(['all', 'agent', 'human']);
const SHORT_AGENT_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

export const CLI_USAGE = `Arcward Remote MCP Explorer CLI

Usage:
  node tools/mcp-explorer/src/cli.ts explore [options]
  node tools/mcp-explorer/src/cli.ts compare-generators --url <endpoint> [--json]
  node tools/mcp-explorer/src/cli.ts habitat-profile --url <endpoint> --ring <name> [--ends caps --bands 6] [--json]
  node tools/mcp-explorer/src/cli.ts preview-generator --url <endpoint> --generator <id> [--seed <name>] [--ends caps --bands 6] [--json]
  node tools/mcp-explorer/src/cli.ts resources --url <endpoint> [--read <uri>] [--json]
  node tools/mcp-explorer/src/cli.ts prompts --url <endpoint> [--get <name>] [--ring <name>] [--bands <n>] [--ends rim|caps] [--goal <text>] [--json]
  node tools/mcp-explorer/src/cli.ts activity --url <endpoint> [--ring <name>] [--author all|agent|human] [--limit <n>] [--json]
  node tools/mcp-explorer/src/cli.ts join --url <endpoint> [--ring <name>] [--goal <text>] [--avoid-windows] [--json]
  node tools/mcp-explorer/src/cli.ts brief --url <endpoint> --ring <name> [--json]
  node tools/mcp-explorer/src/cli.ts compare-live --url <endpoint> [--generators a,b,c] [--ring <name>] [--ends rim|caps] [--bands <n>] [--json]
  node tools/mcp-explorer/src/cli.ts circuit --url <endpoint> [--ring <name>] [--generator <id>] [--stops 3..6] [--mode fly|soar|walk] [--loop|--no-loop] [--ends open|rim|caps] [--bands <n>] [--json]
  node tools/mcp-explorer/src/cli.ts party --url <endpoint> [--ring <name>] [--party-size 1..8] [--goal <text>] [--json]
  node tools/mcp-explorer/src/cli.ts vista --url <endpoint> [--ring <name>] [--generator <id>] [--feature peak|shoreline|valley|ridge|option-b-seam] [--count 1..5] [--ends open|rim|caps] [--bands <n>] [--jump [1..5]] [--json]
  node tools/mcp-explorer/src/cli.ts profile --url <endpoint> --ring <name> [--json]
  node tools/mcp-explorer/src/cli.ts launch --url <endpoint> --ring <name> [--target <ringKey>] [--ends open|rim|caps] [--bands <n>] [--json]
  node tools/mcp-explorer/src/cli.ts worlds --url <endpoint> [--limit 1..30] [--no-fallback] [--json]
  node tools/mcp-explorer/src/cli.ts transit-caves --url <endpoint> --ring <name> [--json]
  node tools/mcp-explorer/src/cli.ts health --url <endpoint> [--json]
  node tools/mcp-explorer/src/cli.ts [explore options]

Commands:
  explore               Run an autonomous multi-step MCP expedition journal (default)
  compare-generators    List & compare registered pluggable world generators and presets
  habitat-profile       Inspect Ringworld / O'Neill astrophysics, g(h), Coriolis & Option B strips
  preview-generator     Preview any pluggable world generator's terrain stats & launch URL
  resources             List native MCP resources/templates or read a specific arcward:// URI
  prompts               List native MCP prompts or render a mission briefing with prompts/get
  activity              Inspect live shared-world human & AI agent activity with Option B safe coords
  join                  Plan a collaborative expedition toward the latest community activity
  brief                 Fetch 1-page LLM-ready Markdown expedition brief (arcward://world/<ring>/expedition-brief)
  compare-live          Compare up to 6 world generators in 1 round-trip via compare_world_generators
  circuit               Plan a wrap-safe multi-waypoint scenic circuit via plan_scenic_circuit
  party                 Bootstrap a shared multi-agent party expedition (activity + plan_multi_agent_expedition)
  vista                 Discover top scenic landmark vistas via find_landmark_vista (optional --jump)
  profile               Fetch compact 12-slice elevation & Option B strip digest (arcward://world/<ring>/terrain-profile)
  launch                Plan an M6 orbital launch & Builders' Jump Gate bearing via plan_orbital_launch
  worlds                List active /w/ multiplayer shared worlds via list_active_shared_worlds
  transit-caves         Fetch Option B-safe transit hubs & cave/starwell entrances (arcward://world/<ring>/transit-and-caves)
  health                Inspect hosted GET /health build/commit metadata & GET /mcp 26/26 WASM generator discovery

Options:
  --url <url>           MCP endpoint (default: ${DEFAULT_MCP_URL})
  --ring <key>          Ring key to explore, profile, filter activity, join, brief, circuit, or party (default: amber-hollow)
  --preset <name>       Preset alias (amber-hollow, island-three, island-three-banded, rama)
  --seed <name>         Optional ring seed for preview-generator
  --read <uri>          Resource URI to fetch via resources/read (e.g. arcward://generators)
  --get <name>          Prompt name to render via prompts/get (e.g. explore-ringworld)
  --goal <text>         Optional mission goal for prompts, join, or party
  --author <filter>     Author filter for activity: all | agent | human (default: all)
  --limit <n>           Maximum activity entries to fetch (1..50)
  --generators <csv>    Comma-separated list of 1..6 generator IDs for compare-live
  --stops <n>           Number of scenic circuit stops (3..6, default: 4)
  --loop / --no-loop    Close scenic circuit back to Stop 1 (default: --loop)
  --party-size <n>      Number of explorers for party command (1..8, default: 2)
  --feature <kind>      Vista feature for vista command: peak | shoreline | valley | ridge | option-b-seam
  --count <n>           Number of scenic vistas to return (1..5, default: 3)
  --jump [rank]         Jump/observe at chosen vista rank (1..5, default: 1) for vista command
  --target <ringKey>    Optional destination ring key for launch command Jump Gate alignment
  --no-fallback         Disable curated fallback list in worlds command when D1 is empty
  --agent <id|name>     Agent ID (agent:<provider>:<slug>) or short slug (default: ${DEFAULT_AGENT_ID})
  --token <bearer>      Optional MCP Bearer token (or env ARCWARD_MCP_TOKEN)
  --steps <n>           Autopilot move_to steps to run (0..20, default: 3)
  --bearing <deg>       Bearing in degrees (default: auto-aim toward nearest landmark, else 0)
  --dist <m>            Distance per step in metres (default: 45)
  --mode <mode>         walk | glide | flycycle | ship (default: walk)
  --world-mode <m>      private | shared (default: private, or shared with --leave-beacon)
  --generator <id>      World generator id (required for preview-generator; optional override elsewhere)
  --ends <rim|caps>     Optional ring ends override (rim = open ring, caps = O'Neill cylinder)
  --bands <n>           Optional O'Neill cylinder band count (1..12, e.g. 6 for 3+3 windows)
  --avoid-windows       Request plan_route avoidWindowStrips=true Option B ground detouring
  --leave-beacon        Place a shared-world beacon at expedition end (uses /w/<ring>)
  --card <view>         horizon | topdown SVG topo card (default: horizon)
  --save-svg <path>     Render and save SVG topo card to a file
  --format <fmt>        Output format for explore: text | md | json (default: text)
  --json                Print JSON output (all commands)
  -h, --help            Show this help
`;

function ownEnvString(
  env: Record<string, string | undefined> | null | undefined,
  key: string,
): string | undefined {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, key)) {
    return undefined;
  }
  const value = env[key];
  if (typeof value !== 'string') return undefined;
  return value.trim().length > 0 ? value : undefined;
}

export function normalizeAgentArg(raw: string): string {
  if (typeof raw !== 'string') {
    throw new RangeError(
      `invalid --agent "${String(raw)}" (use agent:<provider>:<slug> or a simple slug like scout-1)`,
    );
  }
  const trimmed = raw.trim();
  if (isValidAgentId(trimmed)) return trimmed;
  if (!trimmed.includes(':') && SHORT_AGENT_SLUG_RE.test(trimmed)) {
    return `agent:cli:${trimmed}`;
  }
  throw new RangeError(
    `invalid --agent "${raw}" (use agent:<provider>:<slug> or a simple slug like scout-1)`,
  );
}

export function parseCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): CliConfig {
  if (!Array.isArray(argv)) {
    throw new RangeError('argv must be an array of strings');
  }
  let command: CliCommand = 'explore';
  let startIdx = 0;
  if (
    argv[0] === 'explore' ||
    argv[0] === 'compare-generators' ||
    argv[0] === 'habitat-profile' ||
    argv[0] === 'preview-generator' ||
    argv[0] === 'resources' ||
    argv[0] === 'prompts' ||
    argv[0] === 'activity' ||
    argv[0] === 'join' ||
    argv[0] === 'brief' ||
    argv[0] === 'compare-live' ||
    argv[0] === 'circuit' ||
    argv[0] === 'party' ||
    argv[0] === 'vista' ||
    argv[0] === 'profile' ||
    argv[0] === 'launch' ||
    argv[0] === 'worlds' ||
    argv[0] === 'transit-caves' ||
    argv[0] === 'health'
  ) {
    command = argv[0];
    startIdx = 1;
  }

  let url = ownEnvString(env, 'ARCWARD_MCP_URL') ?? DEFAULT_MCP_URL;
  let ringKey = 'amber-hollow';
  let explicitRing = false;
  let seed: string | undefined;
  const envAgentId = ownEnvString(env, 'ARCWARD_AGENT_ID');
  let agentId = envAgentId ? normalizeAgentArg(envAgentId) : DEFAULT_AGENT_ID;
  let bearerToken = ownEnvString(env, 'ARCWARD_MCP_TOKEN');
  let steps = 3;
  let bearingDeg = 0;
  let explicitBearing = false;
  let stepDistM = 45;
  let mode: CliConfig['mode'] = 'walk';
  let circuitMode: ScenicCircuitMode | undefined;
  let stops: number | undefined;
  let loop = true;
  let partySize: number | undefined;
  let vistaFeature: LandmarkVistaFeature | undefined;
  let vistaCount: number | undefined;
  let jumpRank: number | undefined;
  let targetRingKey: string | undefined;
  let includeCuratedFallback = true;
  let worldMode: CliConfig['worldMode'] = 'private';
  let explicitWorldMode = false;
  let ends: 'rim' | 'caps' | undefined;
  let circuitEnds: ScenicCircuitEnds | undefined;
  let vistaEnds: LandmarkVistaEnds | undefined;
  let launchEnds: OrbitalLaunchEnds | undefined;
  let bands: number | undefined;
  let generator: string | undefined;
  let generators: string[] | undefined;
  let readUri: string | undefined;
  let promptName: string | undefined;
  let goal: string | undefined;
  let authorType: ActivityAuthorFilter = 'all';
  let limit: number | undefined;
  let avoidWindowStrips = false;
  let leaveBeacon = false;
  let cardView: CliConfig['cardView'] = 'horizon';
  let saveSvg: string | undefined;
  let format: OutputFormat = 'text';
  let jsonOutput = false;
  let help = false;

  const takeValue = (flag: string, idx: number): string => {
    const v = argv[idx + 1];
    if (typeof v !== 'string' || v.trim().length === 0 || v.startsWith('--')) {
      throw new RangeError(`missing value for ${flag}`);
    }
    return v;
  };

  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string') {
      throw new RangeError(`unknown argument: ${String(arg)}`);
    }
    switch (arg) {
      case '-h':
      case '--help':
        help = true;
        break;
      case '--url':
        url = takeValue(arg, i);
        i += 1;
        break;
      case '--ring':
      case '--preset':
        ringKey = takeValue(arg, i);
        explicitRing = true;
        i += 1;
        break;
      case '--seed':
        seed = takeValue(arg, i);
        i += 1;
        break;
      case '--read':
        readUri = takeValue(arg, i);
        i += 1;
        break;
      case '--get':
        promptName = takeValue(arg, i);
        i += 1;
        break;
      case '--goal':
        goal = takeValue(arg, i);
        i += 1;
        break;
      case '--author': {
        const v = takeValue(arg, i);
        if (!VALID_AUTHORS.has(v)) {
          throw new RangeError('--author must be all, agent, or human');
        }
        authorType = v as ActivityAuthorFilter;
        i += 1;
        break;
      }
      case '--limit': {
        const n = Number(takeValue(arg, i));
        if (!Number.isSafeInteger(n) || n < 1 || n > 50) {
          throw new RangeError('--limit must be an integer between 1 and 50');
        }
        limit = n;
        i += 1;
        break;
      }
      case '--agent':
        agentId = normalizeAgentArg(takeValue(arg, i));
        i += 1;
        break;
      case '--token':
        bearerToken = takeValue(arg, i);
        i += 1;
        break;
      case '--steps': {
        const n = Number(takeValue(arg, i));
        if (!Number.isSafeInteger(n) || n < 0 || n > 20) {
          throw new RangeError('--steps must be an integer between 0 and 20');
        }
        steps = n;
        i += 1;
        break;
      }
      case '--bearing': {
        const n = Number(takeValue(arg, i));
        if (!Number.isFinite(n)) throw new RangeError('--bearing must be a finite number');
        bearingDeg = n;
        explicitBearing = true;
        i += 1;
        break;
      }
      case '--dist': {
        const n = Number(takeValue(arg, i));
        if (!Number.isFinite(n) || n <= 0) throw new RangeError('--dist must be > 0');
        stepDistM = n;
        i += 1;
        break;
      }
      case '--mode': {
        const v = takeValue(arg, i);
        if (command === 'circuit') {
          if (!VALID_CIRCUIT_MODES.has(v)) {
            throw new RangeError('--mode for circuit must be fly, soar, or walk');
          }
          circuitMode = v as ScenicCircuitMode;
        } else {
          if (!VALID_MODES.has(v)) {
            throw new RangeError('--mode must be walk, glide, flycycle, or ship');
          }
          mode = v as CliConfig['mode'];
        }
        i += 1;
        break;
      }
      case '--stops': {
        const n = Number(takeValue(arg, i));
        if (!Number.isSafeInteger(n) || n < 3 || n > 6) {
          throw new RangeError('--stops must be an integer between 3 and 6');
        }
        stops = n;
        i += 1;
        break;
      }
      case '--loop':
        loop = true;
        break;
      case '--no-loop':
        loop = false;
        break;
      case '--party-size': {
        const n = Number(takeValue(arg, i));
        if (!Number.isSafeInteger(n) || n < 1 || n > 8) {
          throw new RangeError('--party-size must be an integer between 1 and 8');
        }
        partySize = n;
        i += 1;
        break;
      }
      case '--feature': {
        const v = takeValue(arg, i);
        if (!VALID_VISTA_FEATURES.has(v)) {
          throw new RangeError(`--feature must be one of ${VISTA_FEATURES.join(', ')}`);
        }
        vistaFeature = v as LandmarkVistaFeature;
        i += 1;
        break;
      }
      case '--count': {
        const n = Number(takeValue(arg, i));
        if (!Number.isSafeInteger(n) || n < MIN_VISTA_COUNT || n > MAX_VISTA_COUNT) {
          throw new RangeError(
            `--count must be an integer between ${MIN_VISTA_COUNT} and ${MAX_VISTA_COUNT}`,
          );
        }
        vistaCount = n;
        i += 1;
        break;
      }
      case '--jump': {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          const n = Number(next);
          if (!Number.isSafeInteger(n) || n < MIN_VISTA_COUNT || n > MAX_VISTA_COUNT) {
            throw new RangeError(
              `--jump must be an integer between ${MIN_VISTA_COUNT} and ${MAX_VISTA_COUNT}`,
            );
          }
          jumpRank = n;
          i += 1;
        } else {
          jumpRank = 1;
        }
        break;
      }
      case '--target':
        targetRingKey = assertStrictRingKeyArg(takeValue(arg, i), '--target');
        i += 1;
        break;
      case '--no-fallback':
        includeCuratedFallback = false;
        break;
      case '--world-mode': {
        const v = takeValue(arg, i);
        if (v !== 'private' && v !== 'shared') {
          throw new RangeError('--world-mode must be private or shared');
        }
        worldMode = v;
        explicitWorldMode = true;
        i += 1;
        break;
      }
      case '--generator':
        generator = takeValue(arg, i);
        i += 1;
        break;
      case '--generators':
        generators = parseGeneratorsCsv(takeValue(arg, i));
        i += 1;
        break;
      case '--ends': {
        const v = takeValue(arg, i);
        if (
          (command === 'circuit' || command === 'vista' || command === 'launch') &&
          v === 'open'
        ) {
          circuitEnds = 'open';
          vistaEnds = 'open';
          launchEnds = 'open';
          ends = 'rim';
        } else if (v === 'rim' || v === 'caps') {
          ends = v;
          circuitEnds = v;
          vistaEnds = v;
          launchEnds = v;
        } else {
          throw new RangeError('--ends must be rim or caps (or open for circuit/vista/launch)');
        }
        i += 1;
        break;
      }
      case '--bands': {
        const n = Number(takeValue(arg, i));
        if (!Number.isSafeInteger(n) || n < 1 || n > 12) {
          throw new RangeError('--bands must be an integer between 1 and 12');
        }
        bands = n;
        i += 1;
        break;
      }
      case '--avoid-windows':
        avoidWindowStrips = true;
        break;
      case '--leave-beacon':
        leaveBeacon = true;
        break;
      case '--card': {
        const v = takeValue(arg, i);
        if (v !== 'horizon' && v !== 'topdown') {
          throw new RangeError('--card must be horizon or topdown');
        }
        cardView = v;
        i += 1;
        break;
      }
      case '--save-svg':
        saveSvg = takeValue(arg, i);
        i += 1;
        break;
      case '--format': {
        const v = takeValue(arg, i);
        if (!VALID_FORMATS.has(v)) {
          throw new RangeError('--format must be text, md, or json');
        }
        format = v as OutputFormat;
        jsonOutput = format === 'json';
        i += 1;
        break;
      }
      case '--json':
        jsonOutput = true;
        format = 'json';
        break;
      default:
        throw new RangeError(`unknown argument: ${arg}`);
    }
  }

  if (leaveBeacon && !explicitWorldMode) {
    worldMode = 'shared';
  }

  if (command === 'preview-generator' && !help && !generator) {
    throw new RangeError('preview-generator requires --generator <id>');
  }

  if (jumpRank !== undefined && vistaCount !== undefined && jumpRank > vistaCount) {
    throw new RangeError('--jump rank cannot exceed --count');
  }

  if (command === 'worlds' && limit !== undefined && limit > MAX_ACTIVE_WORLDS_LIMIT) {
    throw new RangeError(
      `--limit for worlds must be an integer between 1 and ${MAX_ACTIVE_WORLDS_LIMIT}`,
    );
  }

  if ((command === 'launch' || command === 'transit-caves') && !help) {
    assertStrictRingKeyArg(ringKey, '--ring');
  }

  return {
    command,
    url,
    ringKey,
    explicitRing,
    ...(seed ? { seed } : {}),
    agentId,
    ...(bearerToken ? { bearerToken } : {}),
    steps,
    bearingDeg,
    explicitBearing,
    stepDistM,
    mode,
    ...(circuitMode ? { circuitMode } : {}),
    ...(stops !== undefined ? { stops } : {}),
    loop,
    ...(partySize !== undefined ? { partySize } : {}),
    ...(vistaFeature ? { vistaFeature } : {}),
    ...(vistaCount !== undefined ? { vistaCount } : {}),
    ...(jumpRank !== undefined ? { jumpRank } : {}),
    ...(targetRingKey ? { targetRingKey } : {}),
    includeCuratedFallback,
    worldMode,
    explicitWorldMode,
    ...(ends ? { ends } : {}),
    ...(circuitEnds ? { circuitEnds } : {}),
    ...(vistaEnds ? { vistaEnds } : {}),
    ...(launchEnds ? { launchEnds } : {}),
    ...(bands !== undefined ? { bands } : {}),
    ...(generator ? { generator } : {}),
    ...(generators ? { generators } : {}),
    ...(readUri ? { readUri } : {}),
    ...(promptName ? { promptName } : {}),
    ...(goal ? { goal } : {}),
    authorType,
    ...(limit !== undefined ? { limit } : {}),
    avoidWindowStrips,
    leaveBeacon,
    cardView,
    ...(saveSvg ? { saveSvg } : {}),
    format,
    jsonOutput,
    help,
  };
}

export function formatExpeditionReport(result: ExploreLoopResult): string {
  const lines: string[] = [];
  lines.push(
    `Arcward MCP Expedition — ${result.ringKey} (${result.worldMode === 'shared' ? '/w/' : '/r/'})`,
  );
  lines.push(
    `Server: ${result.serverInfo.name} v${result.serverInfo.version} (${result.toolNames.length} tools)`,
  );
  if (result.generators.length > 0) {
    const genIds = result.generators.map((g) => String(g.id ?? '?')).join(', ');
    lines.push(`Generators: ${genIds}`);
  }
  if (result.initialHabitat) {
    const h = result.initialHabitat;
    lines.push(
      `Habitat: ends=${String(h.ends)} bands=${String(h.bands)} generator=${String(h.generator)} strip=${String(h.stripStatus)}`,
    );
  }
  if (result.initialPos) {
    const p = result.initialPos;
    lines.push(
      `Start: ts0=${p.ts0} s=${p.s.toFixed(1)}m u=${p.u.toFixed(1)}m h=${p.h.toFixed(1)}m`,
    );
  }
  lines.push(`Nearby landmarks discovered: ${result.landmarksCount}`);
  if (result.plannedRoute) {
    const r = result.plannedRoute;
    const warnings = Array.isArray(r.warnings) ? r.warnings.length : 0;
    lines.push(
      `Route plan: dist=${String(r.totalDistanceM ?? '?')}m mode=${String(r.recommendedMode ?? '?')} warnings=${warnings}`,
    );
  }
  for (const s of result.stepsTaken) {
    lines.push(
      `  Step ${s.step}: ${s.status} (${s.elapsedSimS.toFixed(1)}s, rem=${s.distanceRemainingM.toFixed(1)}m) -> ts0=${s.finalPos.ts0} s=${s.finalPos.s.toFixed(1)}m u=${s.finalPos.u.toFixed(1)}m h=${s.finalPos.h.toFixed(1)}m`,
    );
  }
  if (result.topoCardSvg) {
    lines.push(`Topo card SVG captured (${result.topoCardSvg.length} bytes).`);
  }
  return lines.join('\n');
}

export async function executeCli(
  cfg: CliConfig,
  fetchFn?: typeof fetch,
): Promise<{ readonly output: string; readonly svgToSave?: { path: string; svg: string } }> {
  if (cfg.help) {
    return { output: CLI_USAGE };
  }
  const client = new ArcwardMcpClient({
    url: cfg.url,
    agentId: cfg.agentId,
    ...(cfg.bearerToken ? { bearerToken: cfg.bearerToken } : {}),
    ...(fetchFn ? { fetchFn } : {}),
  });

  if (cfg.command === 'compare-generators') {
    const report = await compareWorldGenerators(client);
    return { output: `${formatGeneratorComparison(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'habitat-profile') {
    const report = await fetchHabitatProfile(client, {
      ringKey: cfg.ringKey,
      ...(cfg.ends ? { ends: cfg.ends } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
      ...(cfg.generator ? { generator: cfg.generator } : {}),
    });
    return { output: `${formatHabitatProfile(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'preview-generator') {
    const report = await fetchGeneratorPreview(client, {
      generator: cfg.generator ?? '',
      ...(cfg.seed ? { seed: cfg.seed } : {}),
      ...(cfg.ends ? { ends: cfg.ends } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
    });
    return { output: `${formatGeneratorPreview(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'resources') {
    if (cfg.readUri) {
      const report = await fetchResourceRead(client, cfg.readUri);
      return { output: `${formatResourceRead(report, cfg.jsonOutput)}\n` };
    }
    const report = await fetchResourcesCatalog(client);
    return { output: `${formatResourcesCatalog(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'prompts') {
    if (cfg.promptName) {
      const report = await fetchPromptGet(
        client,
        {
          name: cfg.promptName,
          ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
          ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
          ...(cfg.ends ? { ends: cfg.ends } : {}),
          ...(cfg.goal ? { goal: cfg.goal } : {}),
        },
        cfg.ringKey,
      );
      return { output: `${formatPromptGet(report, cfg.jsonOutput)}\n` };
    }
    const report = await fetchPromptsCatalog(client);
    return { output: `${formatPromptsCatalog(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'activity') {
    const report = await fetchWorldActivity(client, {
      ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
      authorType: cfg.authorType,
      ...(cfg.limit !== undefined ? { limit: cfg.limit } : {}),
    });
    return { output: `${formatWorldActivity(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'join') {
    const report = await runCollaborativeJoin(client, {
      ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
      ...(cfg.goal ? { goal: cfg.goal } : {}),
      avoidWindowStrips: cfg.avoidWindowStrips,
      ...(cfg.ends ? { ends: cfg.ends } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
      ...(cfg.generator ? { generator: cfg.generator } : {}),
    });
    return { output: `${formatCollaborativeJoin(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'brief') {
    const report = await fetchExpeditionBrief(client, cfg.ringKey);
    return { output: `${formatExpeditionBrief(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'compare-live') {
    const report = await fetchLiveGeneratorComparison(client, {
      ...(cfg.generators ? { generators: cfg.generators } : {}),
      ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
      ...(cfg.ends ? { ends: cfg.ends } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
    });
    return { output: `${formatLiveGeneratorComparison(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'circuit') {
    const report = await fetchScenicCircuit(client, {
      ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
      ...(cfg.generator ? { generatorId: cfg.generator } : {}),
      ...(cfg.stops !== undefined ? { stops: cfg.stops } : {}),
      ...(cfg.circuitMode ? { mode: cfg.circuitMode } : {}),
      loop: cfg.loop,
      ...(cfg.circuitEnds ? { ends: cfg.circuitEnds } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
    });
    return { output: `${formatScenicCircuit(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'party') {
    const report = await fetchPartyExpedition(client, {
      ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
      ...(cfg.partySize !== undefined ? { partySize: cfg.partySize } : {}),
      ...(cfg.goal ? { goal: cfg.goal } : {}),
    });
    return { output: `${formatPartyExpedition(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'vista') {
    const report = await fetchLandmarkVista(client, {
      ...(cfg.explicitRing ? { ringKey: cfg.ringKey } : {}),
      ...(cfg.generator ? { generatorId: cfg.generator } : {}),
      ...(cfg.vistaFeature ? { feature: cfg.vistaFeature } : {}),
      ...(cfg.vistaCount !== undefined ? { count: cfg.vistaCount } : {}),
      ...(cfg.vistaEnds ? { ends: cfg.vistaEnds } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
      ...(cfg.jumpRank !== undefined ? { jumpRank: cfg.jumpRank } : {}),
      worldMode: cfg.worldMode,
    });
    return { output: `${formatLandmarkVista(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'profile') {
    const report = await fetchTerrainProfile(client, cfg.ringKey);
    return { output: `${formatTerrainProfile(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'launch') {
    const report = await fetchOrbitalLaunch(client, {
      ringKey: cfg.ringKey,
      ...(cfg.launchEnds ? { ends: cfg.launchEnds } : {}),
      ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
      ...(cfg.targetRingKey ? { targetRingKey: cfg.targetRingKey } : {}),
    });
    return { output: `${formatOrbitalLaunch(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'worlds') {
    const report = await fetchActiveSharedWorlds(client, {
      ...(cfg.limit !== undefined ? { limit: cfg.limit } : {}),
      includeCuratedFallback: cfg.includeCuratedFallback,
    });
    return { output: `${formatActiveSharedWorlds(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'transit-caves') {
    const report = await fetchTransitAndCaves(client, cfg.ringKey);
    return { output: `${formatTransitAndCaves(report, cfg.jsonOutput)}\n` };
  }

  if (cfg.command === 'health') {
    const report = await fetchHostedHealthReport(client);
    return { output: `${formatHostedHealthReport(report, cfg.jsonOutput)}\n` };
  }

  const journal = await runAutonomousExpedition(client, {
    ringKey: cfg.ringKey,
    steps: cfg.steps,
    ...(cfg.explicitBearing ? { bearingDeg: cfg.bearingDeg } : {}),
    stepDistM: cfg.stepDistM,
    mode: cfg.mode,
    worldMode: cfg.worldMode,
    ...(cfg.ends ? { ends: cfg.ends } : {}),
    ...(cfg.bands !== undefined ? { bands: cfg.bands } : {}),
    ...(cfg.generator ? { generator: cfg.generator } : {}),
    avoidWindowStrips: cfg.avoidWindowStrips,
    leaveBeacon: cfg.leaveBeacon,
    renderCard: Boolean(cfg.saveSvg),
    cardView: cfg.cardView,
  });

  const output = `${formatExpeditionJournal(journal, cfg.format)}\n`;
  if (cfg.saveSvg && journal.topoCardSvg) {
    return { output, svgToSave: { path: cfg.saveSvg, svg: journal.topoCardSvg } };
  }
  return { output };
}

async function runMain(): Promise<void> {
  const cfg = parseCliArgs(process.argv.slice(2));
  const res = await executeCli(cfg);
  if (res.svgToSave) {
    writeFileSync(res.svgToSave.path, res.svgToSave.svg, 'utf8');
  }
  process.stdout.write(res.output);
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entryHref) {
  runMain().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`error: ${msg}\n`);
    process.exitCode = 1;
  });
}
