import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseBenchArgs, USAGE } from './args.ts';
import { compareReports, formatMarkdownSummary, formatTable } from './compare.ts';
import { discoverGpuCheckFiles, discoverScenes, REPO_ROOT } from './discover.ts';
import { runBenchmarks, runGpuCheck } from './runner.ts';
import type { BenchRunReport, CompareResult } from './types.ts';

const DEFAULT_OUT_DIR = join(REPO_ROOT, '.logs', 'bench');

function resolveBaselinePath(nameOrPath: string): string {
  if (nameOrPath.endsWith('.json') || existsSync(nameOrPath)) {
    return resolve(nameOrPath);
  }
  return join(DEFAULT_OUT_DIR, `${nameOrPath}.json`);
}

async function main(): Promise<void> {
  const args = parseBenchArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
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

  const report = await runBenchmarks(selected, {
    headless: args.headless,
    chromeArgs: args.chromeArgs,
    ...(args.url ? { url: args.url } : {}),
    ...(args.durationS !== undefined ? { durationS: args.durationS } : {}),
    log: (line) => {
      if (!args.json) console.error(`[bench] ${line}`);
    },
  });

  const outFile = args.out ? resolve(args.out) : join(DEFAULT_OUT_DIR, 'latest.json');
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  if (args.saveBaseline) {
    const savePath = resolveBaselinePath(args.saveBaseline);
    await mkdir(dirname(savePath), { recursive: true });
    await writeFile(savePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  let comparison: CompareResult | undefined;
  if (args.compare) {
    const basePath = resolveBaselinePath(args.compare);
    if (!existsSync(basePath)) {
      console.error(`[bench] baseline not found at ${basePath}; skipping comparison.`);
    } else {
      const baseline = JSON.parse(await readFile(basePath, 'utf8')) as BenchRunReport;
      const threshold = args.failOnRegressionPct ?? 10;
      comparison = compareReports(report, baseline, args.compare, threshold);
    }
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
