import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { runVisualCli } from '../visual/cli.ts';
import { parseBenchArgs, USAGE } from './args.ts';
import {
  formatRepoWasmLifecycleMarkdown,
  scanRepoWasmLifecycle,
} from './auto-research/lifecycle.ts';
import { buildWatVsTsReport, formatWatVsTsMarkdown } from './auto-research/wat-vs-ts.ts';
import { compareReports, formatMarkdownSummary, formatTable } from './compare.ts';
import { discoverGpuCheckFiles, discoverScenes, REPO_ROOT } from './discover.ts';
import { formatFlashCheckTable } from './flash.ts';
import { JOURNEY_BUDGETS_MS, journeyBudgetFailures } from './great-journey.ts';
import { BENCH_PRESET_PACKS, MACBOOK_RETINA_SCENES } from './presets.ts';
import { runBenchmarks, runFlashCheck, runGpuCheck } from './runner.ts';
import { buildBenchSummary, formatDeltaHighlights, normalizeBaselineReport } from './summary.ts';
import type { BenchRunReport, CompareResult } from './types.ts';

const DEFAULT_OUT_DIR = join(REPO_ROOT, '.logs', 'bench');

export function resolveBaselinePath(nameOrPath: string, outDir = DEFAULT_OUT_DIR): string {
  if (
    typeof nameOrPath !== 'string' ||
    nameOrPath.trim().length === 0 ||
    nameOrPath.includes('\0')
  ) {
    throw new Error(`invalid baseline name or path: "${String(nameOrPath)}"`);
  }
  const trimmed = nameOrPath.trim();
  if (trimmed.endsWith('.json') || existsSync(trimmed)) {
    return resolve(trimmed);
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new Error(
      `invalid baseline name "${trimmed}": pass a plain name or an explicit .json path`,
    );
  }
  const root = resolve(outDir);
  const resolved = resolve(root, `${trimmed}.json`);
  if (!resolved.startsWith(`${root}${sep}`)) {
    throw new Error(`invalid baseline name "${trimmed}": path escapes ${root}`);
  }
  return resolved;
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
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(basePath, 'utf8'));
  } catch (err) {
    throw new Error(
      `invalid JSON in benchmark baseline ${basePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const report = normalizeBaselineReport(raw, basePath);
  return { path: basePath, report };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseBenchArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return;
  }

  if (args.visual) {
    const code = await runVisualCli(args.visualArgs);
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (args.lifecycle) {
    const lifecycle = scanRepoWasmLifecycle({
      ...(args.distDir ? { distDir: args.distDir } : {}),
      ...(args.coldRuns !== undefined ? { samples: args.coldRuns } : {}),
    });
    const watVsTs = buildWatVsTsReport({ lifecycleReport: lifecycle });
    const payload = { lifecycle, watVsTs };
    if (args.out) {
      const target = resolve(args.out);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }
    if (args.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(formatRepoWasmLifecycleMarkdown(lifecycle));
      console.log('\n## WAT/WASM vs JS/TS Decision Matrix\n');
      console.log(formatWatVsTsMarkdown(watVsTs));
    }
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
    console.log('\nPreset packs (--preset <name>):');
    for (const [presetName, presetScenes] of Object.entries(BENCH_PRESET_PACKS)) {
      console.log(`  ${presetName.padEnd(22)} (${presetScenes.length} scenes)`);
      for (const s of presetScenes) {
        const dpr = s.viewport?.deviceScaleFactor ?? 1;
        const dims = s.viewport ? `${s.viewport.width}x${s.viewport.height}@${dpr}x` : 'default';
        console.log(
          `    ${s.id.padEnd(28)} ${String(s.durationS).padStart(2)}s  ${s.quality.padEnd(5)} ${dims}`,
        );
      }
    }
    console.log('\nGPU checks (tools/bench/gpu-checks/):');
    if (checks.length === 0) console.log('  (none registered yet)');
    else for (const id of checks) console.log(`  ${id}`);
    return;
  }

  if (args.gpuCheck) {
    // Load baseline BEFORE running so `--compare docs/log/gpu/<today>-<task>.json` reads the prior run.
    const loadedBaseline = await readBaselineBeforeSave(args.compare);
    if (args.compare && !loadedBaseline) {
      console.error(
        `[gpu-check] baseline not found at ${resolveBaselinePath(args.compare)}; skipping comparison.`,
      );
    }
    const res = await runGpuCheck(args.gpuCheck, {
      headless: args.headless,
      direct: args.direct,
      chromeArgs: args.chromeArgs,
      ...(args.url ? { url: args.url } : {}),
      ...(args.durationS !== undefined ? { durationS: args.durationS } : {}),
      ...(args.compare && loadedBaseline
        ? {
            baseline: { label: args.compare, report: loadedBaseline.report },
            regressionThresholdPct: args.failOnRegressionPct ?? 10,
          }
        : {}),
      log: (line) => {
        if (!args.json) console.error(`[gpu-check] ${line}`);
      },
    });
    const extraSummaryPaths = new Set(
      [args.out, args.summaryJson].filter((p): p is string => Boolean(p)).map((p) => resolve(p)),
    );
    for (const target of extraSummaryPaths) {
      if (target === res.jsonFile) continue;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(res.summary, null, 2)}\n`, 'utf8');
    }
    if (args.json) {
      console.log(
        JSON.stringify(
          {
            logFile: res.logFile,
            jsonFile: res.jsonFile,
            summary: res.summary,
            comparison: res.comparison,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`GPU check complete: ${res.logFile}`);
      console.log(`JSON summary written to ${res.jsonFile}`);
      if (res.comparison) {
        const highlights = formatDeltaHighlights(res.comparison, res.scenes.length > 1);
        if (highlights)
          console.log(`Deltas (p95 vs ${res.comparison.baselineLabel}): ${highlights}`);
        if (res.comparison.regressions.length > 0) {
          console.log(
            `REGRESSIONS > ${res.comparison.thresholdPct}% vs ${res.comparison.baselineLabel}: ${res.comparison.regressions.length}`,
          );
        } else {
          console.log(
            `No regressions > ${res.comparison.thresholdPct}% vs ${res.comparison.baselineLabel} (${res.comparison.deltas.length} metrics compared).`,
          );
        }
      } else if (args.compare && loadedBaseline) {
        console.error(
          '[gpu-check] baseline comparison skipped: check emitted no structured scene histograms.',
        );
      }
    }
    if (
      res.comparison &&
      args.failOnRegressionPct !== undefined &&
      res.comparison.regressions.length > 0
    ) {
      process.exitCode = 2;
    }
    return;
  }

  const byId = new Map([...allScenes, ...MACBOOK_RETINA_SCENES].map((s) => [s.id, s]));
  const presetScenes = args.preset ? BENCH_PRESET_PACKS[args.preset] : undefined;
  if (args.preset && !presetScenes) {
    throw new Error(
      `unknown preset "${args.preset}". Available: ${Object.keys(BENCH_PRESET_PACKS).join(', ')}`,
    );
  }
  const basePool = presetScenes ?? allScenes;
  const selected =
    args.scenes.length > 0
      ? args.scenes.map((id) => {
          const found = byId.get(id);
          if (!found) {
            throw new Error(`unknown scene "${id}". Available: ${[...byId.keys()].join(', ')}`);
          }
          return found;
        })
      : args.flashCheck
        ? basePool.filter((s) => s.id === 'flash-eclipse-pan' || !s.id.startsWith('ref-'))
        : [...basePool];

  if (args.flashCheck) {
    const flashReport = await runFlashCheck(selected, {
      headless: args.headless,
      direct: args.direct,
      chromeArgs: args.chromeArgs,
      ...(args.url ? { url: args.url } : {}),
      ...(args.durationS !== undefined ? { durationS: args.durationS } : {}),
      log: (line) => {
        if (!args.json) console.error(`[flash-check] ${line}`);
      },
    });
    if (args.out) {
      const target = resolve(args.out);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(flashReport, null, 2)}\n`, 'utf8');
    }
    if (args.json) {
      console.log(JSON.stringify(flashReport, null, 2));
    } else {
      console.log(formatFlashCheckTable(flashReport));
    }
    if (!flashReport.passed) process.exitCode = 2;
    return;
  }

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

  if (args.summaryJson) {
    const summaryPath = resolve(args.summaryJson);
    const firstScene = report.scenes[0];
    const summary = buildBenchSummary({
      commit: report.gitSha,
      budgetsMs: JOURNEY_BUDGETS_MS,
      adapter: firstScene?.adapter ?? { vendor: '', architecture: '', description: 'unknown' },
      timestamps: report.scenes.some((s) => s.timestamps),
      timestamp: report.timestamp,
      scenes: report.scenes,
    });
    await mkdir(dirname(summaryPath), { recursive: true });
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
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
    if (comparison) {
      const highlights = formatDeltaHighlights(comparison, report.scenes.length > 1);
      if (highlights) console.log(`\nDeltas (p95 vs ${comparison.baselineLabel}): ${highlights}`);
    }
    console.log(`\nJSON written to ${outFile}`);
  }

  for (const scene of report.scenes) {
    if (scene.scene !== 'great-journey') continue;
    for (const failure of journeyBudgetFailures(scene.threads)) {
      console.error(`[bench] ${failure}`);
      process.exitCode = 2;
    }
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
