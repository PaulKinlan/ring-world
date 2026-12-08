import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { runVisualCli } from '../visual/cli.ts';
import { parseBenchArgs, USAGE } from './args.ts';
import { compareReports, formatMarkdownSummary, formatTable } from './compare.ts';
import { discoverGpuCheckFiles, discoverScenes, REPO_ROOT } from './discover.ts';
import { runBenchmarks, runGpuCheck } from './runner.ts';
import type { BenchRunReport, CompareResult } from './types.ts';

const DEFAULT_OUT_DIR = join(REPO_ROOT, '.logs', 'bench');

export function resolveBaselinePath(nameOrPath: string, outDir = DEFAULT_OUT_DIR): string {
  if (nameOrPath.endsWith('.json') || existsSync(nameOrPath)) {
    return resolve(nameOrPath);
  }
  return join(outDir, `${nameOrPath}.json`);
}

/**
 * Loads an existing baseline JSON file BEFORE writing any new report or `--save` output,
 * so `--compare main --save main` and `--compare latest` always compare against the prior run.
 */
export async function readBaselineBeforeSave(
  compareArg: string | undefined,
  outDir = DEFAULT_OUT_DIR,
): Promise<{ path: string; report: BenchRunReport } | null> {
  if (!compareArg) return null;
  const basePath = resolveBaselinePath(compareArg, outDir);
  if (!existsSync(basePath)) return null;
  const report = JSON.parse(await readFile(basePath, 'utf8')) as BenchRunReport;
  return { path: basePath, report };
}

async function main(): Promise<void> {
  const args = parseBenchArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }

  if (args.visual) {
    const code = await runVisualCli(args.visualArgs);
    if (code !== 0) process.exitCode = code;
    return;
  }

  const allScenes = await discoverScenes();

  if (args.list) {
    console.log('Scenes (tools/bench/scenes/):');
    for (const s of allScenes) {
      console.log(
        `  ${s.id.padEnd(22)} ${String(s.durationS).padStart(3)}s  ${s.quality.padEnd(5)} ${s.description}`,
      );
    }
    const checks = [...discoverGpuCheckFiles().keys()];
    console.log('\nGPU checks (tools/bench/gpu-checks/):');
    if (checks.length === 0) console.log('  (none registered yet)');
    else for (const id of checks) console.log(`  ${id}`);
    return;
  }

  if (args.gpuCheck) {
    const res = await runGpuCheck(args.gpuCheck, {
      headless: args.headless,
      direct: args.direct,
      chromeArgs: args.chromeArgs,
      ...(args.url ? { url: args.url } : {}),
      ...(args.durationS !== undefined ? { durationS: args.durationS } : {}),
      log: (line) => console.error(`[gpu-check] ${line}`),
    });
    console.log(`GPU check complete: ${res.logFile}`);
    return;
  }

  const byId = new Map(allScenes.map((s) => [s.id, s]));
  const selected =
    args.scenes.length > 0
      ? args.scenes.map((id) => {
          const found = byId.get(id);
          if (!found) {
            throw new Error(
              `unknown scene "${id}". Available: ${allScenes.map((s) => s.id).join(', ')}`,
            );
          }
          return found;
        })
      : allScenes;

  // Read any existing baseline BEFORE running/saving so `--compare main --save main`
  // or `--compare latest` never overwrites the baseline before comparing against it.
  const loadedBaseline = await readBaselineBeforeSave(args.compare);
  if (args.compare && !loadedBaseline) {
    console.error(
      `[bench] baseline not found at ${resolveBaselinePath(args.compare)}; skipping comparison.`,
    );
  }

  const report = await runBenchmarks(selected, {
    headless: args.headless,
    direct: args.direct,
    chromeArgs: args.chromeArgs,
    ...(args.url ? { url: args.url } : {}),
    ...(args.durationS !== undefined ? { durationS: args.durationS } : {}),
    log: (line) => {
      if (!args.json) console.error(`[bench] ${line}`);
    },
  });

  let comparison: CompareResult | undefined;
  if (args.compare && loadedBaseline) {
    const threshold = args.failOnRegressionPct ?? 10;
    comparison = compareReports(report, loadedBaseline.report, args.compare, threshold);
  }

  const outFile = args.out ? resolve(args.out) : join(DEFAULT_OUT_DIR, 'latest.json');
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (args.saveBaseline) {
    const savePath = resolveBaselinePath(args.saveBaseline);
    await mkdir(dirname(savePath), { recursive: true });
    await writeFile(savePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  if (args.summaryMd) {
    const mdPath = resolve(args.summaryMd);
    await mkdir(dirname(mdPath), { recursive: true });
    await writeFile(mdPath, `${formatMarkdownSummary(report, comparison)}\n`, 'utf8');
  }

  if (args.json) {
    console.log(JSON.stringify({ report, comparison }, null, 2));
  } else {
    console.log(formatTable(report, comparison));
    console.log(`\nJSON written to ${outFile}`);
  }

  if (comparison && args.failOnRegressionPct !== undefined && comparison.regressions.length > 0) {
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(`[bench] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
