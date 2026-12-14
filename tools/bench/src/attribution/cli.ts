import type { BenchQuality } from '../types.ts';
import { ATTRIBUTION_MATRICES, FEATURE_ATTRIBUTION_PROFILES } from './profiles.ts';
import { type AttributionCliOptions, runFeatureAttribution } from './run.ts';

export const ATTRIBUTION_USAGE = `Usage:
  pnpm --filter @arcward/tool-bench bench:attribution --feature <flag> [options]
  pnpm --filter @arcward/tool-bench bench:attribution --matrix <preset|f1,f2> [options]
  pnpm --filter @arcward/tool-bench bench:attribution --fixture <file.json> [options]

Options:
  --feature <flag>               Feature flag to attribute (default: caves-lighting)
  --matrix <preset|list>         Matrix preset (living-ring, graphics) or comma-separated flags
  --fixture <file.json>          Evaluate an existing raw AttributionFixtureFile offline (no browser)
  --scene <id>                   Override active scene id
  --dormant-scene <id>           Override dormant control scene id
  --on-flags <f1,f2>             Override flags enabled in ON arm
  --off-flags <f1,f2>            Override flags enabled/disabled in OFF arm
  --quality <high|low>           Quality tier (default: high)
  --duration <seconds>           Sampling window duration per run (default: 6)
  --pairs <n>                    Number of ON/OFF pairs (default: 2 -> ABBA 4 runs)
  --order <abba|baab>            Interleaved pair ordering (default: abba)
  --no-aa                        Skip A/A noise control runs
  --no-dormant                   Skip dormant control runs
  --no-residency                 Skip A -> B -> A residency switching probe
  --residency-cycles <n>         Number of A -> B -> A cycles (default: 2)
  --ring-a <addr>                Ring A address for residency switching
  --ring-b <addr>                Ring B address for residency switching
  --url <base-url>               Use an already-running server instead of starting Vite/prebundled build
  --direct                       Open target routes directly instead of runner.html
  --headed                       Use headed Chromium
  --headless                     Use headless Chromium (default)
  --chrome-arg <flag>            Extra Chromium launch flag (repeatable)
  --throttling <label>           Record CPU/network throttling label (default: none)
  --out <file.json>              Write raw attribution JSON report
  --md <file.md>                 Write Markdown attribution report
  --append-ledger <ndjson>       Append hardware entry to perf ledger (rejects software unless --allow-software)
  --allow-software               Permit appending software-adapter entries to ledger
  --host-class <label>           Host class recorded in ledger entries (default: process.platform-process.arch)
  --list                         List built-in feature profiles and matrices
  --json                         Print JSON report to stdout instead of Markdown
  -h, --help                     Show this help
`;

export function parseAttributionArgs(argv: readonly string[]): AttributionCliOptions {
  const args: {
    feature?: string;
    matrix?: string;
    fixturePath?: string;
    activeSceneId?: string;
    dormantSceneId?: string;
    onFlags: string[];
    offFlags: string[];
    quality: BenchQuality;
    durationS: number;
    pairs: number;
    order: 'abba' | 'baab';
    includeAa: boolean;
    includeDormant: boolean;
    includeResidency: boolean;
    residencyCycles: number;
    ringAAddress: string;
    ringBAddress: string;
    headless: boolean;
    url?: string;
    direct: boolean;
    chromeArgs: string[];
    throttling: string;
    outPath?: string;
    mdPath?: string;
    ledgerPath?: string;
    allowSoftwareLedger: boolean;
    hostClass: string;
    json: boolean;
    list: boolean;
    help: boolean;
  } = {
    onFlags: [],
    offFlags: [],
    quality: 'high',
    durationS: 6,
    pairs: 2,
    order: 'abba',
    includeAa: true,
    includeDormant: true,
    includeResidency: true,
    residencyCycles: 2,
    ringAAddress: '/r/amber-hollow?class=great&t=0.5',
    ringBAddress: '/r/cobalt-tide?class=small&t=0.5',
    headless: true,
    direct: false,
    chromeArgs: [],
    throttling: 'none',
    allowSoftwareLedger: false,
    hostClass: `${process.platform}-${process.arch}`,
    json: false,
    list: false,
    help: false,
  };

  const list = Array.isArray(argv) ? argv : [];
  let i = list[0] === '--' ? 1 : 0;
  const takeValue = (flag: string, allowDash = false): string => {
    const v = list[++i];
    if (typeof v !== 'string' || v.trim().length === 0 || (!allowDash && v.startsWith('-'))) {
      throw new Error(`${flag} requires a value`);
    }
    return v.trim();
  };

  for (; i < list.length; i++) {
    const tok = list[i];
    if (typeof tok !== 'string' || tok === '--') continue;
    switch (tok) {
      case '-h':
      case '--help':
        args.help = true;
        break;
      case '--list':
        args.list = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '--feature':
        args.feature = takeValue('--feature');
        break;
      case '--matrix':
        args.matrix = takeValue('--matrix');
        break;
      case '--fixture':
        args.fixturePath = takeValue('--fixture', true);
        break;
      case '--scene':
        args.activeSceneId = takeValue('--scene');
        break;
      case '--dormant-scene':
        args.dormantSceneId = takeValue('--dormant-scene');
        break;
      case '--on-flags':
        args.onFlags.push(
          ...takeValue('--on-flags')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        );
        break;
      case '--off-flags':
        args.offFlags.push(
          ...takeValue('--off-flags')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        );
        break;
      case '--quality': {
        const q = takeValue('--quality');
        if (q !== 'low' && q !== 'high') {
          throw new Error(`--quality expects "high" or "low", got "${q}"`);
        }
        args.quality = q;
        break;
      }
      case '--duration': {
        const raw = takeValue('--duration', true);
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--duration expects a positive number, got "${raw}"`);
        }
        args.durationS = n;
        break;
      }
      case '--pairs': {
        const raw = takeValue('--pairs', true);
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 20) {
          throw new Error(`--pairs expects an integer between 1 and 20, got "${raw}"`);
        }
        args.pairs = n;
        break;
      }
      case '--order': {
        const o = takeValue('--order');
        if (o !== 'abba' && o !== 'baab') {
          throw new Error(`--order expects "abba" or "baab", got "${o}"`);
        }
        args.order = o;
        break;
      }
      case '--no-aa':
        args.includeAa = false;
        break;
      case '--no-dormant':
        args.includeDormant = false;
        break;
      case '--no-residency':
        args.includeResidency = false;
        break;
      case '--residency-cycles': {
        const raw = takeValue('--residency-cycles', true);
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 10) {
          throw new Error(`--residency-cycles expects an integer between 1 and 10, got "${raw}"`);
        }
        args.residencyCycles = n;
        break;
      }
      case '--ring-a':
        args.ringAAddress = takeValue('--ring-a', true);
        break;
      case '--ring-b':
        args.ringBAddress = takeValue('--ring-b', true);
        break;
      case '--url':
        args.url = takeValue('--url', true);
        break;
      case '--direct':
        args.direct = true;
        break;
      case '--headed':
        args.headless = false;
        break;
      case '--headless':
        args.headless = true;
        break;
      case '--chrome-arg':
        args.chromeArgs.push(takeValue('--chrome-arg', true));
        break;
      case '--throttling':
        args.throttling = takeValue('--throttling');
        break;
      case '--out':
        args.outPath = takeValue('--out', true);
        break;
      case '--md':
        args.mdPath = takeValue('--md', true);
        break;
      case '--append-ledger':
        args.ledgerPath = takeValue('--append-ledger', true);
        break;
      case '--allow-software':
        args.allowSoftwareLedger = true;
        break;
      case '--host-class':
        args.hostClass = takeValue('--host-class');
        break;
      default:
        throw new Error(`unknown option: ${tok}`);
    }
  }

  return args;
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const opts = parseAttributionArgs(argv);
  if (opts.help) {
    console.log(ATTRIBUTION_USAGE);
    return;
  }
  if (opts.list) {
    console.log('Attribution feature profiles:');
    for (const p of Object.values(FEATURE_ATTRIBUTION_PROFILES)) {
      console.log(
        `  ${p.feature.padEnd(16)} active=${p.activeSceneId.padEnd(18)} dormant=${p.dormantSceneId.padEnd(18)} deps=[${p.coupledDependencies.join(',')}]`,
      );
    }
    console.log('\nMatrix presets (--matrix <name>):');
    for (const [name, list] of Object.entries(ATTRIBUTION_MATRICES)) {
      console.log(`  ${name.padEnd(16)} ${list.join(', ')}`);
    }
    return;
  }

  const res = await runFeatureAttribution(opts, {
    log: (line) => {
      if (!opts.json) console.error(`[bench:attribution] ${line}`);
    },
  });
  if (opts.json) {
    console.log(JSON.stringify(res.report, null, 2));
  } else {
    console.log(res.markdown);
    if (res.outPath) console.error(`[bench:attribution] JSON written to ${res.outPath}`);
    if (res.mdPath) console.error(`[bench:attribution] Markdown written to ${res.mdPath}`);
    if (opts.ledgerPath) {
      console.error(
        `[bench:attribution] Appended ${res.ledgerAppended} ledger entry(ies) to ${opts.ledgerPath}`,
      );
    }
  }
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(`[bench:attribution] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
