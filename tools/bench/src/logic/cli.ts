import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../discover.ts';
import { compareLogicReports, validateLogicLedger } from './compare.ts';
import { discoverLogicSuites, parseVariantFilter } from './discover.ts';
import { formatLogicRunSummary, formatSuiteDiscoveryList } from './format.ts';
import { runLogicBenchmarks } from './runner.ts';
import { DEFAULT_MAX_REGRESSION_PCT, type LogicBaselineCompareResult } from './types.ts';

export const LOGIC_CLI_USAGE = `Usage: pnpm --filter @arcward/tool-bench run bench:logic -- [options]

Options:
  --filter <pattern>             Comma-separated package or file filters (e.g. detmath,ringspec)
  --variants <list>              Comma-separated variants to include (e.g. pure-ts,wasm-batch)
  --json <out.json>              Write normalized LogicLedgerReport JSON artifact
  --compare <baseline.json>      Fail if any matched task regresses >5% with non-overlapping IQR
  --max-regression-pct <pct>     Regression threshold percentage (default: 5)
  --top <n>                      Maximum rows in bottleneck scoreboard (default: 25)
  --list                         Print discovered suites without running benchmarks
  --quiet                        Suppress human-readable scoreboard tables
  --help                         Show this help text`;

export interface ParsedLogicCliArgs {
  readonly filter?: string;
  readonly variants: readonly string[];
  readonly jsonOut?: string;
  readonly comparePath?: string;
  readonly maxRegressionPct: number;
  readonly top: number;
  readonly list: boolean;
  readonly quiet: boolean;
  readonly help: boolean;
}

function readFlagValue(
  argv: readonly string[],
  index: number,
  flag: string,
): {
  readonly value: string;
  readonly nextIndex: number;
} {
  const inline = argv[index]?.indexOf('=') ?? -1;
  if (inline > 0) {
    return { value: (argv[index] as string).slice(inline + 1), nextIndex: index };
  }
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value: next, nextIndex: index + 1 };
}

/** Parses CLI flags for `bench:logic`. */
export function parseLogicCliArgs(argv: readonly string[]): ParsedLogicCliArgs {
  let filter: string | undefined;
  let variants: readonly string[] = [];
  let jsonOut: string | undefined;
  let comparePath: string | undefined;
  let maxRegressionPct = DEFAULT_MAX_REGRESSION_PCT;
  let top = 25;
  let list = false;
  let quiet = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--list') {
      list = true;
      continue;
    }
    if (arg === '--quiet' || arg === '-q') {
      quiet = true;
      continue;
    }
    if (arg === '--filter' || arg === '-f' || arg.startsWith('--filter=')) {
      const res = readFlagValue(argv, i, '--filter');
      filter = res.value;
      i = res.nextIndex;
      continue;
    }
    if (arg === '--variants' || arg.startsWith('--variants=')) {
      const res = readFlagValue(argv, i, '--variants');
      variants = parseVariantFilter(res.value);
      i = res.nextIndex;
      continue;
    }
    if (arg === '--json' || arg.startsWith('--json=')) {
      const res = readFlagValue(argv, i, '--json');
      jsonOut = res.value;
      i = res.nextIndex;
      continue;
    }
    if (arg === '--compare' || arg.startsWith('--compare=')) {
      const res = readFlagValue(argv, i, '--compare');
      comparePath = res.value;
      i = res.nextIndex;
      continue;
    }
    if (arg === '--max-regression-pct' || arg.startsWith('--max-regression-pct=')) {
      const res = readFlagValue(argv, i, '--max-regression-pct');
      const parsed = Number(res.value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Invalid --max-regression-pct: "${res.value}"`);
      }
      maxRegressionPct = parsed;
      i = res.nextIndex;
      continue;
    }
    if (arg === '--top' || arg.startsWith('--top=')) {
      const res = readFlagValue(argv, i, '--top');
      const parsed = Number(res.value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --top: "${res.value}"`);
      }
      top = parsed;
      i = res.nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return {
    filter,
    variants,
    jsonOut,
    comparePath,
    maxRegressionPct,
    top,
    list,
    quiet,
    help,
  };
}

/** Runs the `bench:logic` CLI workflow and returns an explicit process exit code (`0` = pass). */
export async function runLogicCli(
  argv: readonly string[] = process.argv.slice(2),
  options: { readonly repoRoot?: string } = {},
): Promise<number> {
  const args = parseLogicCliArgs(argv);
  if (args.help) {
    console.log(LOGIC_CLI_USAGE);
    return 0;
  }

  const repoRoot = resolve(options.repoRoot ?? REPO_ROOT);
  if (args.list) {
    const suites = discoverLogicSuites(repoRoot, { filter: args.filter });
    console.log(formatSuiteDiscoveryList(suites));
    return suites.length > 0 ? 0 : 1;
  }

  let baseline: ReturnType<typeof validateLogicLedger> | undefined;
  if (args.comparePath) {
    const absBaseline = resolve(args.comparePath);
    if (!existsSync(absBaseline)) {
      throw new Error(`Baseline logic ledger not found: ${absBaseline}`);
    }
    baseline = validateLogicLedger(JSON.parse(readFileSync(absBaseline, 'utf8')) as unknown);
  }

  const report = await runLogicBenchmarks({
    repoRoot,
    filter: args.filter,
    variants: args.variants,
  });

  let compareDiff: LogicBaselineCompareResult | undefined;
  if (baseline) {
    compareDiff = compareLogicReports(report, baseline, {
      maxRegressionPct: args.maxRegressionPct,
    });
  }

  if (args.jsonOut) {
    const outPath = resolve(args.jsonOut);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  if (!args.quiet) {
    console.log(formatLogicRunSummary(report, { top: args.top, compareDiff }));
  }

  const hasSuiteFailures = report.suites.some((s) => !s.ok || s.parityFailures > 0);
  const hasRegression = compareDiff ? !compareDiff.ok : false;
  return hasSuiteFailures || hasRegression ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runLogicCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
