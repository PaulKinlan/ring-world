// CLI entrypoint for First-Minute Arrival & Playability Benchmark (#5981).
import { resolve } from 'node:path';
import { FIRST_MINUTE_SAMPLES } from './cohort.ts';
import { runSyntheticControlProof } from './controls.ts';
import { formatFirstMinuteMarkdown } from './report.ts';
import { runFirstMinuteSuite, writeFirstMinuteOutputs } from './runner.ts';
import { OBSERVATION_WINDOW_MS } from './signals.ts';
import { buildFirstMinuteReport } from './stats.ts';

export interface FirstMinuteCliArgs {
  readonly url?: string;
  readonly out?: string;
  readonly md?: string;
  readonly screenshotDir?: string;
  readonly verifyControls: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export function parseFirstMinuteArgs(argv: readonly string[]): FirstMinuteCliArgs {
  let url: string | undefined;
  let out: string | undefined;
  let md: string | undefined;
  let screenshotDir: string | undefined;
  let verifyControls = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--verify-controls') verifyControls = true;
    else if (a === '--json') json = true;
    else if (a === '-h' || a === '--help') help = true;
    else if (a === '--url' && argv[i + 1]) url = argv[++i];
    else if (a === '--out' && argv[i + 1]) out = argv[++i];
    else if (a === '--md' && argv[i + 1]) md = argv[++i];
    else if (a === '--screenshots' && argv[i + 1]) screenshotDir = argv[++i];
  }
  return { url, out, md, screenshotDir, verifyControls, json, help };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseFirstMinuteArgs(argv);
  if (args.help) {
    console.log(
      'Usage: node tools/bench/src/first-minute/cli.ts [--url <base>] [--out <json>] [--md <md>] [--screenshots <dir>] [--verify-controls] [--json]',
    );
    return;
  }

  const report = args.verifyControls
    ? buildFirstMinuteReport(runSyntheticControlProof(), 'synthetic', OBSERVATION_WINDOW_MS)
    : await runFirstMinuteSuite({
        url: args.url,
        samples: FIRST_MINUTE_SAMPLES,
        screenshotDir: args.screenshotDir ? resolve(args.screenshotDir) : undefined,
        log: (line) => console.error(`[first-minute] ${line}`),
      });

  const markdown = formatFirstMinuteMarkdown(report);
  await writeFirstMinuteOutputs(
    report,
    {
      jsonOut: args.out ? resolve(args.out) : undefined,
      mdOut: args.md ? resolve(args.md) : undefined,
    },
    markdown,
  );

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(markdown);
  }
  if (!report.controlsPassed) {
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  await main();
}
