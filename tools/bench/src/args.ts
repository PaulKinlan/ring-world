export interface BenchCliArgs {
  /** Requested scene ids (empty means run all discovered scenes). */
  scenes: string[];
  /** Baseline name (resolved under `.logs/bench/<name>.json`) or JSON file path to compare against. */
  compare?: string;
  /** Fail with exit code 2 when any metric regresses by more than this percent. */
  failOnRegressionPct?: number;
  /** Optional baseline name to save under `.logs/bench/<name>.json`. */
  saveBaseline?: string;
  /** Output JSON path (default `.logs/bench/latest.json`). */
  out?: string;
  /** Optional compact `{ commit, adapter, resolution, scenes }` JSON summary path (#286). */
  summaryJson?: string;
  /** Optional markdown summary file path (for nightly CI issues). */
  summaryMd?: string;
  /** Already-running base URL (if omitted, starts an ephemeral Vite server for apps/web). */
  url?: string;
  /** When used with `--url`, open `/r/...?bench=<scene>` directly instead of `/src/bench/runner.html`. */
  direct: boolean;
  /** Cap/scale scene duration in seconds (useful for fast CI runs). */
  durationS?: number;
  /** Run headless (default true except non-macOS --gpu-check). */
  headless: boolean;
  /** Explicit override for --headed / --headless. */
  headlessExplicit: boolean;
  /** Extra Chromium flags. */
  chromeArgs: string[];
  /** Real GPU check task id (`pnpm bench --gpu-check <task-id>`). */
  gpuCheck?: string;
  /** Run WCAG 2.2 SC 2.3.1 3 Hz photosensitive flash-rate gate (`pnpm bench --flash-check`, #184). */
  flashCheck: boolean;
  /** Run visual reference-view suite (`pnpm bench --visual [visual-options]`). */
  visual: boolean;
  /** Arguments forwarded verbatim to `tools/bench/visual/cli.ts` when `visual` is true. */
  visualArgs: string[];
  /** Requested preset pack (e.g. `macbook` for 1440x900 @ DPR 2 Retina scenes, #4575). */
  preset?: string;
  /** Run repository-wide WASM/JS lifecycle, residency, and WAT-vs-TS decision audit (`pnpm bench --lifecycle`, #5376). */
  lifecycle?: boolean;
  /** Built dist directory for `--lifecycle` bundler duplication & JS parse audit (defaults to `apps/web/dist`). */
  distDir?: string;
  /** Cold profiling iterations per module for `--lifecycle` (defaults to 5). */
  coldRuns?: number;
  /** List available scenes and GPU check specs and exit. */
  list: boolean;
  /** Print raw JSON report to stdout instead of the formatted table. */
  json: boolean;
  /** Print usage and exit. */
  help: boolean;
}

export const USAGE = `Usage:
  pnpm bench [scene...] [options]
  pnpm bench --gpu-check <task-id> [options]
  pnpm bench --flash-check [scene...] [options]
  pnpm bench --visual [visual-options]
  pnpm bench --lifecycle [--dist <dir>] [--cold-runs <n>] [--json] [--out <file>]

Options:
  --compare <name|file>          Compare against .logs/bench/<name>.json or a JSON file
  --fail-on-regression <pct>     Exit non-zero if any non-software metric regresses > <pct>%
  --save <name>                  Save this run as .logs/bench/<name>.json
  --out <file>                   Write JSON report to <file> (default .logs/bench/latest.json)
  --summary-json <file>          Write compact { commit, adapter, resolution, scenes } JSON summary
  --summary-md <file>            Write markdown comparison summary to <file>
  --url <base-url>               Use an already-running server instead of starting Vite
  --direct                       With --url, open /r/...?bench=<scene> directly instead of /src/bench/runner.html
  --duration <seconds>           Scale scene keyframe durations to <seconds> (e.g. 6 for CI)
  --headed                       Launch headed Chromium (hardware GPU; foreground window)
  --headless                     Launch headless Chromium (Metal GPU on macOS, SwiftShader in CI)
  --chrome-arg <flag>            Pass an extra flag to Chromium (repeatable)
  --gpu-check <task-id>          Run real-GPU check for docs/tasks/<task-id>.md (headless Metal on macOS, refuses software GPU)
  --flash-check                  Verify WCAG 2.2 SC 2.3.1 <= 3 Hz flash threshold across selected scenes (#184)
  --visual                       Run reference-view visual comparison (forwards remaining flags to visual/cli.ts; --visual --help)
  --lifecycle                    Audit all repo .wasm modules for cold startup, residency, and WAT-vs-TS ROI (#5376)
  --dist <dir>                   Built dist directory to audit with --lifecycle (default apps/web/dist)
  --cold-runs <n>                Samples per module for --lifecycle cold profiling (default 5)
  --preset <name>                Run a named scene preset pack (e.g. macbook)
  --list                         List discovered benchmark scenes and gpu-check specs
  --json                         Print JSON report to stdout
  -h, --help                     Show this help
`;

export function parseBenchArgs(
  argv: readonly string[],
  platform: string = process.platform,
): BenchCliArgs {
  const args: BenchCliArgs = {
    scenes: [],
    direct: false,
    headless: true,
    headlessExplicit: false,
    chromeArgs: [],
    flashCheck: false,
    visual: false,
    visualArgs: [],
    list: false,
    json: false,
    help: false,
  };

  const list = Array.isArray(argv) ? argv : [];
  let i = 0;
  // pnpm forwards a leading `--` when invoked as `pnpm bench -- --flag`.
  if (list[0] === '--') i = 1;

  // When `--visual` is present (and not a value to `--chrome-arg`), forward all remaining flags
  // directly to `tools/bench/visual/cli.ts` so visual options like `--hardware`, `--update`,
  // `--shots`, `--threshold`, `--max-diff`, `--settle-ms`, and `--help` work through `pnpm bench`.
  let visualIndex = -1;
  for (let j = i; j < list.length; j++) {
    const tok = list[j];
    if (typeof tok !== 'string') continue;
    if (tok === '--chrome-arg') {
      j++;
      continue;
    }
    if (tok === '--visual') {
      visualIndex = j;
      break;
    }
  }
  if (visualIndex >= 0) {
    args.visual = true;
    for (let j = i; j < list.length; j++) {
      const tok = list[j];
      if (typeof tok !== 'string' || tok === '--' || tok === '--visual') continue;
      if (tok === '--gpu-check') {
        throw new Error('--visual cannot be combined with --gpu-check');
      }
      if (tok === '--flash-check') {
        throw new Error('--visual cannot be combined with --flash-check');
      }
      if (tok === '--lifecycle') {
        throw new Error('--visual cannot be combined with --lifecycle');
      }
      args.visualArgs.push(tok);
    }
    return args;
  }

  const takeValue = (flag: string, allowDash = false): string => {
    const v = list[++i];
    if (typeof v !== 'string' || v.trim().length === 0 || (!allowDash && v.startsWith('-'))) {
      throw new Error(`${flag} requires a value`);
    }
    return v;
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
      case '--headed':
        args.headless = false;
        args.headlessExplicit = true;
        break;
      case '--headless':
        args.headless = true;
        args.headlessExplicit = true;
        break;
      case '--compare':
        args.compare = takeValue('--compare');
        break;
      case '--fail-on-regression': {
        const raw = takeValue('--fail-on-regression', true);
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--fail-on-regression expects a positive number, got "${raw}"`);
        }
        args.failOnRegressionPct = n;
        break;
      }
      case '--save':
        args.saveBaseline = takeValue('--save');
        break;
      case '--out':
        args.out = takeValue('--out');
        break;
      case '--summary-json':
        args.summaryJson = takeValue('--summary-json');
        break;
      case '--summary-md':
        args.summaryMd = takeValue('--summary-md');
        break;
      case '--url':
        args.url = takeValue('--url');
        break;
      case '--direct':
        args.direct = true;
        break;
      case '--duration': {
        const raw = takeValue('--duration', true);
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`--duration expects a positive number of seconds, got "${raw}"`);
        }
        args.durationS = n;
        break;
      }
      case '--chrome-arg':
        args.chromeArgs.push(takeValue('--chrome-arg', true));
        break;
      case '--gpu-check':
        args.gpuCheck = takeValue('--gpu-check');
        // On macOS, headless Chrome for Testing (`channel: 'chromium'`) acquires Apple Metal
        // without opening a foreground window or stealing desktop focus.
        if (!args.headlessExplicit && platform !== 'darwin') args.headless = false;
        break;
      case '--flash-check':
        args.flashCheck = true;
        break;
      case '--lifecycle':
        args.lifecycle = true;
        break;
      case '--dist':
        args.distDir = takeValue('--dist', true);
        break;
      case '--cold-runs': {
        const raw = takeValue('--cold-runs', true);
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 100) {
          throw new Error(`--cold-runs expects an integer between 1 and 100, got "${raw}"`);
        }
        args.coldRuns = n;
        break;
      }
      case '--preset':
        args.preset = takeValue('--preset');
        break;
      default:
        if (tok.startsWith('-')) {
          throw new Error(`unknown option: ${tok}`);
        }
        args.scenes.push(tok);
        break;
    }
  }

  if (args.flashCheck && args.gpuCheck) {
    throw new Error('--flash-check cannot be combined with --gpu-check');
  }
  if (args.lifecycle && (args.flashCheck || args.gpuCheck)) {
    throw new Error('--lifecycle cannot be combined with --gpu-check or --flash-check');
  }

  return args;
}
