// Automated WebGPU / Apple Metal 3 per-pass GPU scoreboard builder & formatters (#2280).
// Budgets mirror `FRAME_BUDGET_MS` / `GPU_PASS_BUDGETS_MS` in `packages/core/src/budgets.ts`;
// `@arcward/tool-bench` sits in layer 8 with zero `@arcward/*` package dependencies.

import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { formatAdapter, isSoftwareAdapter } from './compare.ts';
import { REPO_ROOT } from './discover.ts';
import type { BenchQuality, BenchRunReport, HistSummary, SceneReport } from './types.ts';

/** Whole-frame GPU budgets (ms) matching `FRAME_BUDGET_MS.gpu` (laptop) and `FRAME_BUDGET_MS.gpuHero` (hero). */
export const SCOREBOARD_FRAME_BUDGET_MS = {
  laptop: 8,
  hero: 12,
} as const;

/**
 * Per-pass GPU budgets (ms) matching `GPU_PASS_BUDGETS_MS` in `packages/core/src/budgets.ts`.
 * Sub-passes within a budget group map to their governing group ceiling so every `gpu.*` metric
 * has a clear, actionable threshold.
 */
export const SCOREBOARD_PASS_BUDGETS_MS: Readonly<
  Record<'laptop' | 'hero', Readonly<Record<string, number>>>
> = {
  laptop: {
    'gpu.prepare': 0.4,
    'gpu.shadows': 0.6,
    'gpu.sky': 0.5,
    'gpu.hifi-sky': 0.5,
    'gpu.prepass': 0.4,
    'gpu.ambient': 0,
    'gpu.contact-shadows': 0,
    'gpu.terrain': 1.8,
    'gpu.trees': 1.3,
    'gpu.groundcover': 1.3,
    'gpu.reflections': 0.2,
    'gpu.scene-copy': 0.2,
    'gpu.water': 0.6,
    'gpu.atmosphere': 0.4,
    'gpu.atmosphere-hifi': 0.4,
    'gpu.atmo-hifi-apply': 0.4,
    'gpu.clouds': 0.9,
    'gpu.resolve': 0.7,
    'gpu.post': 0.7,
    'gpu.tonemap': 0.7,
  },
  hero: {
    'gpu.prepare': 0.6,
    'gpu.shadows': 1.2,
    'gpu.sky': 0.6,
    'gpu.hifi-sky': 0.6,
    'gpu.prepass': 0.4,
    'gpu.ambient': 0.6,
    'gpu.contact-shadows': 0.6,
    'gpu.terrain': 2.2,
    'gpu.trees': 2.2,
    'gpu.groundcover': 2.2,
    'gpu.reflections': 0.5,
    'gpu.scene-copy': 0.5,
    'gpu.water': 1.2,
    'gpu.atmosphere': 0.5,
    'gpu.atmosphere-hifi': 0.5,
    'gpu.atmo-hifi-apply': 0.5,
    'gpu.clouds': 1.4,
    'gpu.resolve': 0.6,
    'gpu.post': 0.6,
    'gpu.tonemap': 0.6,
  },
};

export type ScoreboardBudgetVerdict = 'pass' | 'over' | 'software-untrusted' | 'unknown';

/**
 * Group budgets (ms) mirrored from `GPU_PASS_BUDGETS_MS` in `packages/core/src/budgets.ts`
 * for passes the renderer may merge or that share one ceiling (#4731).
 */
export const SCOREBOARD_GROUP_BUDGETS_MS: Readonly<
  Record<
    'laptop' | 'hero',
    Readonly<{ terrain: number; treesAndGroundCover: number; resolveAndPost: number }>
  >
> = {
  laptop: { terrain: 1.8, treesAndGroundCover: 1.3, resolveAndPost: 0.7 },
  hero: { terrain: 2.2, treesAndGroundCover: 2.2, resolveAndPost: 0.6 },
};

/** Metrics that share the `resolveAndPost` ceiling; their p50s are summed for the group verdict. */
export const RESOLVE_AND_POST_METRICS: readonly string[] = ['gpu.resolve', 'gpu.post'];

/** Note attached to `gpu.terrain` when it also draws trees and ground cover in the same pass. */
export const COALESCED_TERRAIN_NOTE =
  'coalesced terrain + trees + groundcover color pass: budget = terrain + treesAndGroundCover';

export interface ScoreboardPassRow {
  rank: number;
  metric: string;
  count: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  sharePct: number;
  budgetMs: number | null;
  budgetDeltaMs: number | null;
  verdict: ScoreboardBudgetVerdict;
  /** Why this row uses a group budget instead of its own line, or `null`. */
  budgetNote: string | null;
}

/** A budget group verdict computed from the summed p50 of its member passes. */
export interface ScoreboardGroupRow {
  group: 'resolveAndPost';
  /** Members present in this scene, in `RESOLVE_AND_POST_METRICS` order. */
  metrics: string[];
  p50Ms: number;
  budgetMs: number;
  budgetDeltaMs: number;
  verdict: ScoreboardBudgetVerdict;
}

export interface SceneGpuScoreboard {
  scene: string;
  quality: BenchQuality;
  adapter: string;
  isSoftwareAdapter: boolean;
  timestamps: boolean;
  totalGpuP50Ms: number;
  totalGpuP95SumMs: number;
  frameBudgetMs: number;
  frameDeltaMs: number;
  frameVerdict: ScoreboardBudgetVerdict;
  passes: ScoreboardPassRow[];
  /** Group budget verdicts (`resolveAndPost`), alongside the individual pass rows. */
  groups: ScoreboardGroupRow[];
}

export interface ScoreboardBottleneck {
  rank: number;
  metric: string;
  worstScene: string;
  worstP50Ms: number;
  worstP95Ms: number;
  worstSharePct: number;
  budgetMs: number | null;
  overBudgetMs: number | null;
}

export interface GpuScoreboard {
  v: 1;
  gitSha: string;
  branch: string;
  platform: string;
  chromeVersion: string;
  gpuMode: BenchRunReport['gpuMode'];
  timestamp: string;
  anySoftwareAdapter: boolean;
  softwareAdapterWarning: string | null;
  scenes: SceneGpuScoreboard[];
  topBottlenecks: ScoreboardBottleneck[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidGpuHist(h: unknown): h is HistSummary {
  if (!isPlainRecord(h)) return false;
  return (
    typeof h.count === 'number' &&
    typeof h.p50 === 'number' &&
    typeof h.p95 === 'number' &&
    typeof h.p99 === 'number' &&
    typeof h.max === 'number' &&
    Number.isFinite(h.count) &&
    h.count > 0 &&
    Number.isFinite(h.p50) &&
    h.p50 >= 0 &&
    Number.isFinite(h.p95) &&
    h.p95 >= 0 &&
    Number.isFinite(h.p99) &&
    h.p99 >= 0 &&
    Number.isFinite(h.max) &&
    h.max >= 0
  );
}

function roundMs(n: number): number {
  const rounded = Math.round(n * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function roundPct(n: number): number {
  const rounded = Math.round(n * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** Returns the default tier per-pass GPU budget table for `'low'` (laptop) or `'high'` (hero). */
export function defaultScoreboardBudgets(quality: BenchQuality): Readonly<Record<string, number>> {
  return quality === 'low' ? SCOREBOARD_PASS_BUDGETS_MS.laptop : SCOREBOARD_PASS_BUDGETS_MS.hero;
}

function resolvePassBudget(
  metric: string,
  tierDefaults: Readonly<Record<string, number>>,
  overrideBudgets: Readonly<Record<string, number>> | undefined,
): number | null {
  if (overrideBudgets && Object.hasOwn(overrideBudgets, metric)) {
    const val = overrideBudgets[metric];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
  }
  if (Object.hasOwn(tierDefaults, metric)) {
    const val = tierDefaults[metric];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
  }
  return null;
}

function collectSceneGpuPasses(scene: SceneReport): Array<[string, HistSummary]> {
  const raw = new Map<string, HistSummary>();
  if (isPlainRecord(scene.passes)) {
    for (const key of Object.keys(scene.passes)) {
      if (!key.startsWith('gpu.')) continue;
      const hist = Object.hasOwn(scene.passes, key) ? scene.passes[key] : undefined;
      if (isValidGpuHist(hist)) raw.set(key, hist);
    }
  }
  // Fall back to `hists['gpu.*']` or `hists['render:gpu.*']` if `passes` did not mirror GPU entries.
  if (raw.size === 0 && isPlainRecord(scene.hists)) {
    for (const key of Object.keys(scene.hists)) {
      const metric = key.startsWith('render:gpu.') ? key.slice('render:'.length) : key;
      if (!metric.startsWith('gpu.')) continue;
      const hist = Object.hasOwn(scene.hists, key) ? scene.hists[key] : undefined;
      if (isValidGpuHist(hist) && !raw.has(metric)) raw.set(metric, hist);
    }
  }
  return [...raw.entries()].sort((a, b) => {
    if (b[1].p50 !== a[1].p50) return b[1].p50 - a[1].p50;
    if (b[1].p95 !== a[1].p95) return b[1].p95 - a[1].p95;
    return a[0].localeCompare(b[0]);
  });
}

function verdictFor(sw: boolean, p50: number, budgetMs: number | null): ScoreboardBudgetVerdict {
  if (sw) return 'software-untrusted';
  if (budgetMs === null) return 'unknown';
  return p50 <= budgetMs ? 'pass' : 'over';
}

/**
 * True when `gpu.terrain` also shades trees and ground cover: neither `gpu.trees` nor
 * `gpu.groundcover` reports its own color pass time (absent or `p50 === 0`).
 */
function isCoalescedTerrain(entries: ReadonlyArray<[string, HistSummary]>): boolean {
  let hasTerrain = false;
  for (const [metric, h] of entries) {
    if (metric === 'gpu.terrain') hasTerrain = true;
    if ((metric === 'gpu.trees' || metric === 'gpu.groundcover') && h.p50 > 0) return false;
  }
  return hasTerrain;
}

function scoreScene(
  scene: SceneReport,
  overrideBudgets?: Readonly<Record<string, number>>,
): SceneGpuScoreboard {
  const quality: BenchQuality = scene.quality === 'low' ? 'low' : 'high';
  const tier = quality === 'low' ? 'laptop' : 'hero';
  const sw =
    Boolean(scene.isSoftwareAdapter) || (scene.adapter ? isSoftwareAdapter(scene.adapter) : false);
  const tierDefaults = defaultScoreboardBudgets(quality);
  const groupBudgets = SCOREBOARD_GROUP_BUDGETS_MS[tier];
  const frameBudgetMs =
    quality === 'low' ? SCOREBOARD_FRAME_BUDGET_MS.laptop : SCOREBOARD_FRAME_BUDGET_MS.hero;

  const entries = collectSceneGpuPasses(scene);
  let totalGpuP50Raw = 0;
  let totalGpuP95Raw = 0;
  for (const [, h] of entries) {
    totalGpuP50Raw += h.p50;
    totalGpuP95Raw += h.p95;
  }

  // An explicit override for `gpu.terrain` always wins over the coalesced group budget.
  const terrainOverridden = Boolean(
    overrideBudgets && Object.hasOwn(overrideBudgets, 'gpu.terrain'),
  );
  const coalescedTerrain = !terrainOverridden && isCoalescedTerrain(entries);
  const coalescedTerrainBudgetMs = roundMs(groupBudgets.terrain + groupBudgets.treesAndGroundCover);

  const passes: ScoreboardPassRow[] = entries.map(([metric, h], index) => {
    const sharePct = totalGpuP50Raw > 0 ? roundPct((h.p50 / totalGpuP50Raw) * 100) : 0;
    let budgetMs = resolvePassBudget(metric, tierDefaults, overrideBudgets);
    let budgetNote: string | null = null;
    if (metric === 'gpu.terrain' && coalescedTerrain) {
      budgetMs = coalescedTerrainBudgetMs;
      budgetNote = COALESCED_TERRAIN_NOTE;
    }
    const budgetDeltaMs = budgetMs !== null ? roundMs(h.p50 - budgetMs) : null;
    return {
      rank: index + 1,
      metric,
      count: h.count,
      p50Ms: roundMs(h.p50),
      p95Ms: roundMs(h.p95),
      p99Ms: roundMs(h.p99),
      maxMs: roundMs(h.max),
      sharePct,
      budgetMs,
      budgetDeltaMs,
      verdict: verdictFor(sw, h.p50, budgetMs),
      budgetNote,
    };
  });

  const groups: ScoreboardGroupRow[] = [];
  const rpMembers = entries.filter(([metric]) => RESOLVE_AND_POST_METRICS.includes(metric));
  if (rpMembers.length > 0) {
    const order = (m: string) => RESOLVE_AND_POST_METRICS.indexOf(m);
    let rpP50Raw = 0;
    for (const [, h] of rpMembers) rpP50Raw += h.p50;
    groups.push({
      group: 'resolveAndPost',
      metrics: rpMembers.map(([metric]) => metric).sort((a, b) => order(a) - order(b)),
      p50Ms: roundMs(rpP50Raw),
      budgetMs: groupBudgets.resolveAndPost,
      budgetDeltaMs: roundMs(rpP50Raw - groupBudgets.resolveAndPost),
      verdict: verdictFor(sw, rpP50Raw, groupBudgets.resolveAndPost),
    });
  }

  const totalGpuP50Ms = roundMs(totalGpuP50Raw);
  const totalGpuP95SumMs = roundMs(totalGpuP95Raw);
  const frameDeltaMs = roundMs(totalGpuP50Raw - frameBudgetMs);
  const frameVerdict: ScoreboardBudgetVerdict = sw
    ? 'software-untrusted'
    : totalGpuP50Raw <= frameBudgetMs
      ? 'pass'
      : 'over';

  return {
    scene: typeof scene.scene === 'string' ? scene.scene : 'unknown',
    quality,
    adapter: formatAdapter(scene.adapter),
    isSoftwareAdapter: sw,
    timestamps: Boolean(scene.timestamps),
    totalGpuP50Ms,
    totalGpuP95SumMs,
    frameBudgetMs,
    frameDeltaMs,
    frameVerdict,
    passes,
    groups,
  };
}

/**
 * Extracts every valid `gpu.*` metric from each scene in `report`, computes descending `p50`
 * rankings, pass share percentages, and budget verdicts, and surfaces cross-scene bottlenecks.
 */
export function buildGpuScoreboard(
  report: BenchRunReport,
  budgets?: Readonly<Record<string, number>>,
): GpuScoreboard {
  const safeScenes = Array.isArray(report?.scenes) ? report.scenes : [];
  const scored = safeScenes
    .filter((s): s is SceneReport => Boolean(s && typeof s === 'object'))
    .map((s) => scoreScene(s, budgets));

  const anySoftwareAdapter = scored.some((s) => s.isSoftwareAdapter);
  const softwareAdapterWarning = anySoftwareAdapter
    ? 'Software rasteriser detected (SwiftShader/llvmpipe/CPU) — GPU pass timings are not hardware baselines (decision 2026-12-08-rr4-real-gpu-checks).'
    : null;

  // Prefer hardware scenes when ranking cross-scene optimization targets; fall back to all scenes
  // if only software scenes are present so the structure remains inspectable.
  const hardwareScenes = scored.filter((s) => !s.isSoftwareAdapter);
  const bottleneckSource = hardwareScenes.length > 0 ? hardwareScenes : scored;
  const byMetric = new Map<string, Omit<ScoreboardBottleneck, 'rank'>>();
  for (const s of bottleneckSource) {
    for (const p of s.passes) {
      const prev = byMetric.get(p.metric);
      if (!prev || p.p50Ms > prev.worstP50Ms) {
        byMetric.set(p.metric, {
          metric: p.metric,
          worstScene: s.scene,
          worstP50Ms: p.p50Ms,
          worstP95Ms: p.p95Ms,
          worstSharePct: p.sharePct,
          budgetMs: p.budgetMs,
          overBudgetMs: p.budgetDeltaMs,
        });
      }
    }
  }

  const topBottlenecks: ScoreboardBottleneck[] = [...byMetric.values()]
    .sort((a, b) => {
      if (b.worstP50Ms !== a.worstP50Ms) return b.worstP50Ms - a.worstP50Ms;
      if (b.worstP95Ms !== a.worstP95Ms) return b.worstP95Ms - a.worstP95Ms;
      return a.metric.localeCompare(b.metric);
    })
    .map((entry, idx) => ({ rank: idx + 1, ...entry }));

  return {
    v: 1,
    gitSha: typeof report?.gitSha === 'string' ? report.gitSha : 'unknown',
    branch: typeof report?.branch === 'string' ? report.branch : 'unknown',
    platform: typeof report?.platform === 'string' ? report.platform : 'unknown',
    chromeVersion: typeof report?.chromeVersion === 'string' ? report.chromeVersion : 'unknown',
    gpuMode: report?.gpuMode ?? 'headless',
    timestamp: typeof report?.timestamp === 'string' ? report.timestamp : '',
    anySoftwareAdapter,
    softwareAdapterWarning,
    scenes: scored,
    topBottlenecks,
  };
}

function fmtMs(n: number | null): string {
  return n !== null && Number.isFinite(n) ? n.toFixed(3) : '—';
}

function fmtSignedMs(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(3)}`;
}

/** Formats a deterministic Markdown GPU scoreboard report from `buildGpuScoreboard(...)`. */
export function formatScoreboardMarkdown(scoreboard: GpuScoreboard): string {
  const lines: string[] = [];
  lines.push(`# GPU Pass Scoreboard (\`${scoreboard.gitSha}\`)`);
  lines.push('');
  lines.push(
    `- **Branch:** \`${scoreboard.branch}\` · **Platform:** \`${scoreboard.platform}\` · **Chrome:** \`${scoreboard.chromeVersion}\` · **Mode:** \`${scoreboard.gpuMode}\``,
  );
  if (scoreboard.timestamp) {
    lines.push(`- **Timestamp:** \`${scoreboard.timestamp}\``);
  }
  if (scoreboard.softwareAdapterWarning) {
    lines.push('');
    lines.push(`> **WARNING:** ${scoreboard.softwareAdapterWarning}`);
  }

  for (const s of scoreboard.scenes) {
    lines.push('');
    lines.push(
      `## Scene \`${s.scene}\` (${s.quality}, adapter: ${s.adapter}, timestamps: ${s.timestamps ? 'yes' : 'no'})`,
    );
    lines.push('');
    lines.push(
      `- **Total \`gpu.*\` p50:** \`${fmtMs(s.totalGpuP50Ms)} ms\` · **Sum p95:** \`${fmtMs(s.totalGpuP95SumMs)} ms\` · **Frame GPU budget:** \`${s.frameBudgetMs.toFixed(1)} ms\` (${fmtSignedMs(s.frameDeltaMs)} ms, **${s.frameVerdict}**)`,
    );
    lines.push('');
    if (s.passes.length === 0) {
      lines.push('_No finite `gpu.*` pass histograms recorded._');
      continue;
    }
    lines.push(
      '| Rank | Pass | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Share (%) | Budget (ms) | Delta (ms) | Verdict |',
    );
    lines.push('| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const p of s.passes) {
      lines.push(
        `| ${p.rank} | \`${p.metric}\` | ${p.count} | ${fmtMs(p.p50Ms)} | ${fmtMs(p.p95Ms)} | ${fmtMs(p.p99Ms)} | ${fmtMs(p.maxMs)} | ${p.sharePct.toFixed(1)}% | ${fmtMs(p.budgetMs)} | ${fmtSignedMs(p.budgetDeltaMs)} | ${p.verdict} |`,
      );
    }
    for (const p of s.passes) {
      if (p.budgetNote) {
        lines.push('');
        lines.push(`_\`${p.metric}\`: ${p.budgetNote} = ${fmtMs(p.budgetMs)} ms._`);
      }
    }
    const groups = Array.isArray(s.groups) ? s.groups : [];
    if (groups.length > 0) {
      lines.push('');
      lines.push('| Group | Passes | p50 (ms) | Budget (ms) | Delta (ms) | Verdict |');
      lines.push('| --- | --- | ---: | ---: | ---: | --- |');
      for (const g of groups) {
        lines.push(
          `| \`${g.group}\` | ${g.metrics.map((m) => `\`${m}\``).join(' + ')} | ${fmtMs(g.p50Ms)} | ${fmtMs(g.budgetMs)} | ${fmtSignedMs(g.budgetDeltaMs)} | ${g.verdict} |`,
        );
      }
    }
  }

  if (scoreboard.topBottlenecks.length > 0) {
    lines.push('');
    lines.push('## Cross-Scene Top Bottlenecks');
    lines.push('');
    lines.push(
      '| Rank | Pass | Worst Scene | Worst p50 (ms) | Worst p95 (ms) | Share (%) | Budget (ms) | Over (ms) |',
    );
    lines.push('| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |');
    for (const b of scoreboard.topBottlenecks) {
      lines.push(
        `| ${b.rank} | \`${b.metric}\` | \`${b.worstScene}\` | ${fmtMs(b.worstP50Ms)} | ${fmtMs(b.worstP95Ms)} | ${b.worstSharePct.toFixed(1)}% | ${fmtMs(b.budgetMs)} | ${fmtSignedMs(b.overBudgetMs)} |`,
      );
    }
  }

  return lines.join('\n');
}

/** Formats deterministic JSON for a `GpuScoreboard`. */
export function formatScoreboardJson(scoreboard: GpuScoreboard): string {
  return JSON.stringify(scoreboard, null, 2);
}

export interface ScoreboardCliArgs {
  input: string;
  json: boolean;
  out?: string;
  md?: string;
  help: boolean;
}

export const SCOREBOARD_USAGE = `Usage:
  node tools/bench/src/scoreboard.ts [options] [<bench-report.json>]

Options:
  --input <file>   BenchRunReport JSON file (default .logs/bench/latest.json)
  --json           Print scoreboard JSON to stdout
  --out <file>     Write scoreboard JSON to <file>
  --md <file>      Write scoreboard Markdown to <file>
  -h, --help       Show this help
`;

export function parseScoreboardArgs(argv: readonly string[]): ScoreboardCliArgs {
  const args: ScoreboardCliArgs = {
    input: join(REPO_ROOT, '.logs', 'bench', 'latest.json'),
    json: false,
    help: false,
  };
  const list = Array.isArray(argv) ? argv : [];
  let i = list[0] === '--' ? 1 : 0;
  const take = (flag: string): string => {
    const v = list[++i];
    if (typeof v !== 'string' || v.trim().length === 0 || v.startsWith('-')) {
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
      case '--json':
        args.json = true;
        break;
      case '--input':
        args.input = resolve(take('--input'));
        break;
      case '--out':
        args.out = resolve(take('--out'));
        break;
      case '--md':
        args.md = resolve(take('--md'));
        break;
      default:
        if (tok.startsWith('-')) {
          throw new Error(`unknown option: ${tok}`);
        }
        args.input = resolve(tok);
        break;
    }
  }
  return args;
}

export async function runScoreboardCli(argv: readonly string[]): Promise<number> {
  const args = parseScoreboardArgs(argv);
  if (args.help) {
    console.log(SCOREBOARD_USAGE);
    return 0;
  }
  const raw = JSON.parse(await readFile(args.input, 'utf8')) as BenchRunReport;
  const scoreboard = buildGpuScoreboard(raw);
  const mdText = `${formatScoreboardMarkdown(scoreboard)}\n`;
  const jsonText = `${formatScoreboardJson(scoreboard)}\n`;
  if (args.out) await writeFile(args.out, jsonText, 'utf8');
  if (args.md) await writeFile(args.md, mdText, 'utf8');
  console.log(args.json ? jsonText.trimEnd() : mdText.trimEnd());
  return 0;
}

if (import.meta.main) {
  runScoreboardCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(`[scoreboard] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
