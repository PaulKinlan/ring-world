// Standalone runnable CLI for test-driving Arcward's Remote Headless MCP server:
//   node tools/mcp-explorer/src/cli.ts --url https://arcward.app/mcp --preset island-three-banded --steps 5
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  ArcwardMcpClient,
  DEFAULT_AGENT_ID,
  DEFAULT_MCP_URL,
  type ExploreLoopResult,
  exploreLoop,
} from './client.ts';

export interface CliConfig {
  readonly url: string;
  readonly ringKey: string;
  readonly agentId: string;
  readonly bearerToken?: string;
  readonly steps: number;
  readonly bearingDeg: number;
  readonly stepDistM: number;
  readonly mode: 'walk' | 'glide' | 'flycycle' | 'ship';
  readonly worldMode: 'private' | 'shared';
  readonly cardView: 'horizon' | 'topdown';
  readonly saveSvg?: string;
  readonly jsonOutput: boolean;
  readonly help: boolean;
}

const VALID_MODES = new Set(['walk', 'glide', 'flycycle', 'ship']);

export const CLI_USAGE = `Arcward Remote MCP Explorer CLI

Usage:
  node tools/mcp-explorer/src/cli.ts [options]

Options:
  --url <url>           MCP endpoint (default: ${DEFAULT_MCP_URL})
  --ring <key>          Ring key to explore (default: amber-hollow)
  --preset <name>       Preset alias (amber-hollow, island-three, island-three-banded, rama)
  --agent <id>          Agent identity (default: ${DEFAULT_AGENT_ID})
  --token <bearer>      Optional MCP Bearer token (or env ARCWARD_MCP_TOKEN)
  --steps <n>           Autopilot move_to steps to run (0..20, default: 3)
  --bearing <deg>       Bearing in degrees (default: 0)
  --dist <m>            Distance per step in metres (default: 45)
  --mode <mode>         walk | glide | flycycle | ship (default: walk)
  --world-mode <m>      private | shared (default: private)
  --card <view>         horizon | topdown SVG topo card (default: horizon)
  --save-svg <path>     Render and save SVG topo card to a file
  --json                Print full structured JSON output
  -h, --help            Show this help
`;

export function parseCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): CliConfig {
  let url = env.ARCWARD_MCP_URL ?? DEFAULT_MCP_URL;
  let ringKey = 'amber-hollow';
  let agentId = env.ARCWARD_AGENT_ID ?? DEFAULT_AGENT_ID;
  let bearerToken = env.ARCWARD_MCP_TOKEN;
  let steps = 3;
  let bearingDeg = 0;
  let stepDistM = 45;
  let mode: CliConfig['mode'] = 'walk';
  let worldMode: CliConfig['worldMode'] = 'private';
  let cardView: CliConfig['cardView'] = 'horizon';
  let saveSvg: string | undefined;
  let jsonOutput = false;
  let help = false;

  const takeValue = (flag: string, idx: number): string => {
    const v = argv[idx + 1];
    if (v === undefined || v.startsWith('--')) {
      throw new RangeError(`missing value for ${flag}`);
    }
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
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
        i += 1;
        break;
      case '--agent':
        agentId = takeValue(arg, i);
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
        if (!VALID_MODES.has(v)) {
          throw new RangeError('--mode must be walk, glide, flycycle, or ship');
        }
        mode = v as CliConfig['mode'];
        i += 1;
        break;
      }
      case '--world-mode': {
        const v = takeValue(arg, i);
        if (v !== 'private' && v !== 'shared') {
          throw new RangeError('--world-mode must be private or shared');
        }
        worldMode = v;
        i += 1;
        break;
      }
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
      case '--json':
        jsonOutput = true;
        break;
      default:
        throw new RangeError(`unknown argument: ${arg}`);
    }
  }

  return {
    url,
    ringKey,
    agentId,
    ...(bearerToken ? { bearerToken } : {}),
    steps,
    bearingDeg,
    stepDistM,
    mode,
    worldMode,
    cardView,
    ...(saveSvg ? { saveSvg } : {}),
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

async function runMain(): Promise<void> {
  const cfg = parseCliArgs(process.argv.slice(2));
  if (cfg.help) {
    process.stdout.write(CLI_USAGE);
    return;
  }
  const client = new ArcwardMcpClient({
    url: cfg.url,
    agentId: cfg.agentId,
    ...(cfg.bearerToken ? { bearerToken: cfg.bearerToken } : {}),
  });
  const result = await exploreLoop(client, {
    ringKey: cfg.ringKey,
    steps: cfg.steps,
    bearingDeg: cfg.bearingDeg,
    stepDistM: cfg.stepDistM,
    mode: cfg.mode,
    worldMode: cfg.worldMode,
    renderCard: Boolean(cfg.saveSvg),
    cardView: cfg.cardView,
  });
  if (cfg.saveSvg && result.topoCardSvg) {
    writeFileSync(cfg.saveSvg, result.topoCardSvg, 'utf8');
  }
  if (cfg.jsonOutput) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatExpeditionReport(result)}\n`);
  }
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === entryHref) {
  runMain().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`error: ${msg}\n`);
    process.exitCode = 1;
  });
}
