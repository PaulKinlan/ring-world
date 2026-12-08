#!/usr/bin/env node
// Standalone CLI for running visual reference-view captures and side-by-side HTML comparisons.
// Run directly via `node tools/bench/visual/cli.ts [--hardware] [--update] [--shots ref-first-light] [--out dir]`.
import { pathToFileURL } from 'node:url';
import { runVisualSuite, type VisualMode } from './runner.ts';

export interface VisualCliArgs {
  mode: VisualMode;
  updateBaselines: boolean;
  allowHardwareForSoftware: boolean;
  shots: string[];
  outDir?: string;
  channelThreshold?: number;
  maxDiffRatio?: number;
  settleMs?: number;
  help: boolean;
}

export function parseVisualArgs(argv: readonly string[]): VisualCliArgs {
  const out: VisualCliArgs = {
    mode: 'software',
    updateBaselines: false,
    allowHardwareForSoftware: false,
    shots: [],
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--hardware') {
      out.mode = 'hardware';
    } else if (arg === '--headless' || arg === '--software') {
      out.mode = 'software';
    } else if (arg === '--update' || arg === '--update-baselines') {
      out.updateBaselines = true;
    } else if (arg === '--allow-hardware-baseline') {
      out.allowHardwareForSoftware = true;
    } else if (arg === '--shots' || arg === '--scene') {
      const val = argv[++i];
      if (!val) throw new Error(`${arg} requires a comma-separated list of reference view IDs`);
      out.shots.push(
        ...val
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (arg === '--out') {
      const val = argv[++i];
      if (!val) throw new Error('--out requires a directory path');
      out.outDir = val;
    } else if (arg === '--threshold') {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val < 0)
        throw new Error('--threshold requires a non-negative number');
      out.channelThreshold = val;
    } else if (arg === '--max-diff') {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val < 0 || val > 1) {
        throw new Error('--max-diff requires a number between 0 and 1');
      }
      out.maxDiffRatio = val;
    } else if (arg === '--settle-ms') {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val < 0)
        throw new Error('--settle-ms requires a non-negative number');
      out.settleMs = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return out;
}

export async function runVisualCli(argv: readonly string[]): Promise<number> {
  const args = parseVisualArgs(argv);
  if (args.help) {
    console.log(
      [
        'Usage: node tools/bench/visual/cli.ts [options]',
        '',
        'Options:',
        '  --software / --headless   Capture low-res (320x180) baselines/checks (default)',
        '  --hardware                Capture full-res (1920x1080) real-GPU baselines/checks (headless Metal on macOS)',
        '  --update                     Write current captures as the new baseline PNGs',
        '  --allow-hardware-baseline    Allow --software --update on a hardware GPU adapter',
        '  --shots <id1,id2>            Run only matching ref-* view IDs',
        '  --out <dir>               Output directory for comparison HTML + diff PNGs',
        '  --threshold <0-255>       Per-channel delta threshold (default: 16)',
        '  --max-diff <0-1>          Max differing pixel fraction (default: 0.025)',
        '  --settle-ms <ms>          Post-first-frame settle wait in ms',
      ].join('\n'),
    );
    return 0;
  }

  const result = await runVisualSuite({
    mode: args.mode,
    updateBaselines: args.updateBaselines,
    allowHardwareForSoftware: args.allowHardwareForSoftware,
    ...(args.shots.length > 0 ? { shots: args.shots } : {}),
    ...(args.outDir ? { outDir: args.outDir } : {}),
    ...(args.channelThreshold !== undefined ? { channelThreshold: args.channelThreshold } : {}),
    ...(args.maxDiffRatio !== undefined ? { maxDiffRatio: args.maxDiffRatio } : {}),
    ...(args.settleMs !== undefined ? { settleMs: args.settleMs } : {}),
  });

  console.log(`Visual comparison report: ${result.htmlPath}`);
  return result.allPassed ? 0 : 1;
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntry) {
  runVisualCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
