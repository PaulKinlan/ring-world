// Compiles verified Apple Metal 3 GPU runs, coverage inventory, pure JS/TS vs WASM scorecard,
// WASM fleet residency, and cold-boot timeline into `PublicBenchmarksSnapshot` (`v: 1`).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { formatAdapter } from '../compare.ts';
import { REPO_ROOT } from '../discover.ts';
import { SCOREBOARD_FRAME_BUDGET_MS, SCOREBOARD_PASS_BUDGETS_MS } from '../scoreboard.ts';
import type { AdapterInfo, HistSummary } from '../types.ts';
import { buildSubsystemScorecard, discoverBenchmarkCoverage } from './inventory.ts';
import { loadMeasuredSubsystems } from './logic-ledger.ts';
import {
  type ColdBootTimelinePoint,
  type GpuLedgerEntry,
  type GpuPassSummary,
  type HardwareBudgetTier,
  isSoftwareAdapterLabel,
  MAX_PUBLIC_SNAPSHOT_GZIP_BYTES,
  MAX_PUBLIC_SNAPSHOT_RAW_BYTES,
  type PassVerdict,
  PUBLIC_BENCHMARKS_SNAPSHOT_VERSION,
  type PublicBenchmarksSnapshot,
  round3,
  type SnapshotQuality,
  validatePublicBenchmarksSnapshot,
} from './schema.ts';
import { scanRepoWasmFleet } from './wasm-scan.ts';

const FRAME_BUDGET_MS = 16.6;
const MAX_ACTIVE_PASSES_PER_ENTRY = 10;

const HARDWARE_TIERS: readonly HardwareBudgetTier[] = [
  {
    id: 'mobile',
    target: 'Phone / Tablet (4G/Wi-Fi)',
    resolution: '960x540 (scaled DPR)',
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.laptop,
    stretchGpuBudgetMs: 12,
  },
  {
    id: 'laptop',
    target: 'Laptop (M1/M2/M4 Low Preset)',
    resolution: '1280x720 - 1367x854',
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.laptop,
  },
  {
    id: 'desktop',
    target: 'Desktop / Apple Silicon High',
    resolution: '1920x1080',
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.hero,
  },
  {
    id: 'retina',
    target: 'MacBook Retina / 1440p Hero',
    resolution: '2560x1440',
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.hero,
  },
];

// Cold-boot ratchet baselines verified across `tools/check/src/ratchets/bundle-budget.ts` and `docs/log/`.
const COLD_BOOT_BUDGETS = {
  initialHtmlAndPreloadGz: 75_000,
  onboardingBootGz: 50_000,
  firstViewMs: 5_000,
} as const;

const HISTORICAL_COLD_BOOT_POINTS: readonly ColdBootTimelinePoint[] = [
  {
    date: '2026-12-12',
    commit: 'f9b2d910d',
    label: 'Wave 33 Baseline Ratchet',
    initialHtmlAndPreloadGz: 159_584,
    onboardingBootGz: 84_129,
    firstFrameP50Ms: null,
    note: 'Baseline index.html + 13 modulepreload assets before manifest elimination.',
  },
  {
    date: '2026-12-12',
    commit: '9f64e2986',
    label: 'Deep Sweep Rank #4 (Boot Preloads)',
    initialHtmlAndPreloadGz: 135_229,
    onboardingBootGz: 84_098,
    firstFrameP50Ms: null,
    note: 'Split dormant boot scripts out of initial bare `/` preload graph.',
  },
  {
    date: '2026-12-12',
    commit: 'a41505da4',
    label: 'Deep Sweep Rank #3 (Lazy Flag Manifest)',
    initialHtmlAndPreloadGz: 110_639,
    onboardingBootGz: 84_098,
    firstFrameP50Ms: null,
    note: 'Replaced eager 177-flag glob with virtual AST manifest; lowered budget cap 170 kB -> 115 kB gz.',
  },
  {
    date: '2026-12-13',
    commit: '31ae6c043',
    label: 'Wave 37 Dormant Kernel Isolation (#5751)',
    initialHtmlAndPreloadGz: 99_700,
    onboardingBootGz: 45_500,
    firstFrameP50Ms: 1_448.2,
    note: 'Virtual Flag Hub catalog + Rolldown boot-shared split; zero dormant WASM leaks on bare `/`.',
  },
  {
    date: '2026-12-14',
    commit: '979a5be32',
    label: 'Round-3 Cold-Boot Diet & 102 kB Ratchet (#6295/#6296/#6301/#6302)',
    initialHtmlAndPreloadGz: 95_800,
    onboardingBootGz: 46_239,
    firstFrameP50Ms: null,
    note: 'Dropped Zod schema & /w/ shared-worlds preload off bare / (-15.3 kB gz) plus gesture LoAF fixes (#6239/#6241/#6249/#6281); tightened budget cap 115 -> 102 kB gz (#6304).',
  },
  {
    date: '2026-12-15',
    commit: '3b615ce4b',
    label: 'Sub-90 kB Bare / & 92 kB Ratchet (#6318/#6321/#6328/#6362)',
    initialHtmlAndPreloadGz: 87_070,
    onboardingBootGz: 46_622,
    firstFrameP50Ms: null,
    note: 'Lazy CraftPass, sim-boot 6.75 ms (#6318/#6351/#6362), and declarative boot cut bare / to 87,070 B gz (-45.4% from baseline); tightened budget cap 102 -> 92 kB gz (#6339).',
  },
  {
    date: '2026-12-15',
    commit: 'bdeb94507',
    label: 'Wave 62-63 Bare / 75 kB & Frame-1 Pass Split (#6403/#6406/#6412/#6422)',
    initialHtmlAndPreloadGz: 70_587,
    onboardingBootGz: 46_598,
    firstFrameP50Ms: null,
    note: 'Lazy obs/input + boot-deferred cut bare / to 70,587 B gz (-55.8%); Stage-2 split cut Frame-1 default-passes -62% to 285 kB gz; budgets 75 kB / 310 kB (#6434).',
  },
  {
    date: '2026-12-15',
    commit: '79c236e36',
    label: 'Boot-Chunk Ratchets & Asset Diet (#6435/#6448/#6480/#6484)',
    initialHtmlAndPreloadGz: 70_904,
    onboardingBootGz: 46_698,
    firstFrameP50Ms: null,
    note: 'worldgen-boot -72.5% to 43,151 B gz and boot-features -36.2% to 134,671 B gz now ratcheted (46 kB / 144 kB); onboarding 50 kB and Frame-1 300 kB caps; -83 MB deployed assets (#6529).',
  },
  {
    date: '2026-12-15',
    commit: '8b5361dd9',
    label: 'WGSL Strip, Shared Workers & Boot-Features Defer (#6536/#6539/#6546/#6570)',
    initialHtmlAndPreloadGz: 71_235,
    onboardingBootGz: 46_660,
    firstFrameP50Ms: null,
    note: 'default-passes -37% to 179.3 kB gz (#6536), render-boot -35% to 273.0 kB (#6539), worldgen-boot -83% to 7.3 kB (#6546), boot-features -32% to 90.9 kB (#6570); caps 198/12/102 kB (#6602).',
  },
  {
    date: '2026-12-15',
    commit: 'f43a9092b',
    label: 'Render-Boot -53%, Boot-Features -26% & Sim/Audio/DO Wins (#6634/#6649)',
    initialHtmlAndPreloadGz: 71_820,
    onboardingBootGz: 46_875,
    firstFrameP50Ms: null,
    note: 'render-boot -53% to 128.3 kB gz (#6634), boot-features -26% to 67.7 kB (#6649), start-view decoupled (#6619); transit 24 us (#6632), building-128 6.2 us pure-TS (#6656, 23 sim WASMs), DO fan-out 10.8 us (#6648), /_/obs 2.1x (#6657).',
  },
  {
    date: '2026-12-15',
    commit: '2593323d3',
    label: 'V2 Terrain/Flora SIMD, Atmos LUTs, Glyph Atlas & Fauna Grounding (#6668-#6684)',
    initialHtmlAndPreloadGz: 71_789,
    onboardingBootGz: 47_026,
    firstFrameP50Ms: null,
    note: 'Bare / 71,789 B gz; V2 terrain SIMD 242-265 us (-71% RAM, #6679), placePlants-L2-v2 49.4x (#6668), atmosHifi LUTs 129/11.4 us (#6676), glyphAtlas 291 us (#6684), keydown LoAF (#6671), optics merge (#6674), fauna grounding (#6682).',
  },
  {
    date: '2026-12-16',
    commit: '9f9fe3f9e',
    label: '24/24 Biome SIMD, Life/Render/Waterfalls SIMD & Waves 53-56 (#6696-#6788)',
    initialHtmlAndPreloadGz: 71_825,
    onboardingBootGz: 47_444,
    firstFrameP50Ms: null,
    note: 'Bare / 71,825 B gz (7 preloads); boot-shell LoAFs & chunks pruned, 105/149 WASM SIMD (-56 pgs), 24/24 biome + placement/shapes/fauna/trees/water/waterfalls/atmos/dig SIMD, Waves 53-56 Water House + mobile UI.',
  },
  {
    date: '2026-12-16',
    commit: '58fc3e93d',
    label: '100% Runtime SIMD, 128/128 Idle Disposal & Guard Ratchets (#6791-#6843)',
    initialHtmlAndPreloadGz: 71_910,
    onboardingBootGz: 47_597,
    firstFrameP50Ms: null,
    note: 'Bare / 71,910 B gz (7 preloads); 144/149 SIMD (100% guard #6818), 128/128 idle WASM disposal, 9 allowlists ratcheted to 0 + -44,091 god-file LOC, light 8-21x SIMD (#6841), LoAF maxMs 189->61 ms.',
  },
  {
    date: '2026-12-16',
    commit: 'eaa1d8ca4',
    label: 'Cold-Boot Diet (-42 kB gz), Batched SIMD & 42 God-Files Split (#6858-#7007)',
    initialHtmlAndPreloadGz: 71_127,
    onboardingBootGz: 46_406,
    firstFrameP50Ms: null,
    note: 'Bare / 71,127 B gz (7/8 preloads, cap 72.5 kB); boot-features -44% to 51.4 kB, css-strip -11.6 kB & 100% WGSL strip; evalBaseHeightBatch v128 SIMD + collector MCP batching; -78,960 cap LOC across 42 files (489 remain, 399,329 LOC; 0 >2,000 LOC, 0 render/src >1,000 LOC).',
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asFiniteNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatAnyAdapter(adapter: unknown): string {
  if (typeof adapter === 'string') return adapter.trim() || 'unknown';
  if (isRecord(adapter)) return formatAdapter(adapter as unknown as AdapterInfo);
  return 'unknown';
}

function inferQuality(sceneName: string, explicitQuality: unknown): SnapshotQuality {
  if (
    explicitQuality === 'low' ||
    explicitQuality === 'medium' ||
    explicitQuality === 'high' ||
    explicitQuality === 'ultra'
  ) {
    return explicitQuality;
  }
  const lower = sceneName.toLowerCase();
  if (lower.includes('low') || lower.includes('laptop')) return 'low';
  if (lower.includes('medium')) return 'medium';
  if (lower.includes('ultra')) return 'ultra';
  return 'high';
}

function resolveHostClass(adapter: string, fallback = 'apple-silicon-metal-3'): string {
  return adapter.toLowerCase().includes('apple') ? 'apple-silicon-metal-3' : fallback;
}

function resolveCommitPrefix(commit: unknown, fallback: string): string {
  return typeof commit === 'string' && commit.trim().length > 0
    ? commit.trim().slice(0, 9)
    : fallback;
}

function buildPassSummaries(
  passMetrics: ReadonlyArray<[string, HistSummary]>,
  quality: SnapshotQuality,
): { passes: readonly GpuPassSummary[]; sumP50Ms: number; sumP95Ms: number } {
  const tierKey = quality === 'low' ? 'laptop' : 'hero';
  const tierBudgets = SCOREBOARD_PASS_BUDGETS_MS[tierKey];
  let sumP50Ms = 0;
  let sumP95Ms = 0;
  const active: GpuPassSummary[] = [];

  for (const [metric, hist] of passMetrics) {
    if (!metric.startsWith('gpu.') || metric === 'gpu.frame') continue;
    const p50Ms = round3(Math.max(0, hist.p50));
    const p95Ms = round3(Math.max(0, hist.p95));
    sumP50Ms += p50Ms;
    sumP95Ms += p95Ms;

    const explicitBudget = asFiniteNum((hist as unknown as Record<string, unknown>).budget);
    const budgetMs = explicitBudget ?? tierBudgets[metric] ?? null;
    const verdict: PassVerdict =
      budgetMs === null ? 'unknown' : p50Ms <= budgetMs ? 'pass' : 'over';

    if (p50Ms >= 0.005 || verdict === 'over') {
      active.push({ pass: metric, p50Ms, p95Ms, budgetMs, verdict });
    }
  }

  active.sort((a, b) => b.p50Ms - a.p50Ms || a.pass.localeCompare(b.pass));
  return {
    passes: active.slice(0, MAX_ACTIVE_PASSES_PER_ENTRY),
    sumP50Ms: round3(sumP50Ms),
    sumP95Ms: round3(sumP95Ms),
  };
}

function extractEntryFromSceneMap(
  raw: Record<string, unknown>,
  adapter: string,
  out: GpuLedgerEntry[],
): void {
  const scenes = raw.scenes;
  if (!isRecord(scenes)) return;
  const commit = resolveCommitPrefix(raw.commit, 'unknown');
  const recordedAt =
    typeof raw.timestamp === 'string' && !Number.isNaN(Date.parse(raw.timestamp))
      ? raw.timestamp
      : '2026-12-08T00:00:00.000Z';
  const resolution = typeof raw.resolution === 'string' ? raw.resolution : '1280x720';

  for (const sceneName of Object.keys(scenes).sort()) {
    const metrics = scenes[sceneName];
    if (!isRecord(metrics)) continue;
    const pairs: Array<[string, HistSummary]> = [];
    for (const key of Object.keys(metrics)) {
      const m = metrics[key];
      if (isRecord(m) && typeof m.p50 === 'number' && typeof m.p95 === 'number') {
        pairs.push([key, m as unknown as HistSummary]);
      }
    }
    const quality = inferQuality(sceneName, raw.quality);
    const { passes, sumP50Ms, sumP95Ms } = buildPassSummaries(pairs, quality);
    const gpuFrame = isRecord(metrics['gpu.frame']) ? metrics['gpu.frame'] : null;
    const frameP50Ms = round3(asFiniteNum(gpuFrame?.p50) ?? sumP50Ms);
    const frameP95Ms = round3(asFiniteNum(gpuFrame?.p95) ?? sumP95Ms);

    out.push({
      commit,
      recordedAt,
      adapter,
      hostClass: resolveHostClass(adapter),
      scene: sceneName,
      quality,
      resolution,
      frameP50Ms,
      frameP95Ms,
      gpuSumP50Ms: sumP50Ms > 0 ? sumP50Ms : frameP50Ms,
      gpuSumP95Ms: sumP95Ms > 0 ? sumP95Ms : frameP95Ms,
      passes,
    });
  }
}

function extractEntriesFromPixelCapRun(
  raw: Record<string, unknown>,
  fallbackDate: string,
  out: GpuLedgerEntry[],
): void {
  for (const variant of ['capped', 'uncapped'] as const) {
    const block = raw[variant];
    if (!isRecord(block) || !Array.isArray(block.scenes)) continue;
    const recordedAt =
      typeof block.timestamp === 'string' && !Number.isNaN(Date.parse(block.timestamp))
        ? block.timestamp
        : `${fallbackDate}T00:00:00.000Z`;
    for (const item of block.scenes) {
      if (!isRecord(item) || typeof item.scene !== 'string') continue;
      const adapter = formatAnyAdapter(item.adapter);
      if (item.isSoftwareAdapter === true || isSoftwareAdapterLabel(adapter)) continue;
      const quality = inferQuality(item.scene, item.quality);
      const passesRecord = isRecord(item.passes) ? item.passes : {};
      const pairs: Array<[string, HistSummary]> = [];
      for (const [k, v] of Object.entries(passesRecord)) {
        if (isRecord(v) && typeof v.p50 === 'number' && typeof v.p95 === 'number') {
          pairs.push([k, v as unknown as HistSummary]);
        }
      }
      const { passes, sumP50Ms, sumP95Ms } = buildPassSummaries(pairs, quality);
      const rs = isRecord(item.renderSize) ? item.renderSize : null;
      const w = asFiniteNum(rs?.settledInternalWidth) ?? asFiniteNum(rs?.outputWidth);
      const h = asFiniteNum(rs?.settledInternalHeight) ?? asFiniteNum(rs?.outputHeight);
      const resolution = w && h ? `${w}x${h}` : '1367x854';
      const gpuSumP50Ms = round3(asFiniteNum(item.gpuSumP50Ms) ?? sumP50Ms);
      const gpuSumP95Ms = round3(asFiniteNum(item.gpuSumP95Ms) ?? sumP95Ms);

      out.push({
        commit: 'perf-4575',
        recordedAt,
        adapter,
        hostClass: `${resolveHostClass(adapter)}-retina-${variant}`,
        scene: item.scene,
        quality,
        resolution,
        frameP50Ms: gpuSumP50Ms,
        frameP95Ms: gpuSumP95Ms,
        gpuSumP50Ms,
        gpuSumP95Ms,
        passes,
      });
    }
  }
}

function extractStandalonePreviewReport(
  relPath: string,
  raw: Record<string, unknown>,
  adapter: string,
  out: GpuLedgerEntry[],
): void {
  const dateMatch = relPath.match(/(\d{4}-\d{2}-\d{2})/);
  const recordedAt = `${dateMatch?.[1] ?? '2026-12-08'}T18:00:00.000Z`;
  if (isRecord(raw.standalonePreviewLaptop) || isRecord(raw.standalonePreviewHero)) {
    for (const [key, q, passName] of [
      ['standalonePreviewLaptop', 'low', 'gpu.terrain'] as const,
      ['standalonePreviewHero', 'high', 'gpu.terrain'] as const,
    ]) {
      const sub = raw[key];
      if (!isRecord(sub)) continue;
      const p50 = asFiniteNum(sub.p50Ms);
      const p95 = asFiniteNum(sub.p95Ms);
      if (p50 === null || p95 === null) continue;
      const budgetMs =
        SCOREBOARD_PASS_BUDGETS_MS[q === 'low' ? 'laptop' : 'hero'][passName] ?? null;
      out.push({
        commit: 'standalone',
        recordedAt,
        adapter,
        hostClass: `${resolveHostClass(adapter)}-standalone`,
        scene: `surface-materials-${q}`,
        quality: q,
        resolution: typeof sub.resolution === 'string' ? sub.resolution : '1280x720',
        frameP50Ms: round3(p50),
        frameP95Ms: round3(p95),
        gpuSumP50Ms: round3(p50),
        gpuSumP95Ms: round3(p95),
        passes: [
          {
            pass: passName,
            p50Ms: round3(p50),
            p95Ms: round3(p95),
            budgetMs,
            verdict: budgetMs === null ? 'unknown' : p50 <= budgetMs ? 'pass' : 'over',
          },
        ],
      });
    }
    return;
  }

  const p50 = asFiniteNum(raw.standalonePreviewGpuP50Ms);
  const p95 = asFiniteNum(raw.standalonePreviewGpuP95Ms);
  if (p50 !== null && p95 !== null) {
    const budgetMs = SCOREBOARD_PASS_BUDGETS_MS.hero['gpu.trees'] ?? null;
    out.push({
      commit: 'standalone',
      recordedAt,
      adapter,
      hostClass: `${resolveHostClass(adapter)}-standalone`,
      scene: 'vegetation-look-preview',
      quality: 'high',
      resolution: typeof raw.resolution === 'string' ? raw.resolution : '1280x720',
      frameP50Ms: round3(p50),
      frameP95Ms: round3(p95),
      gpuSumP50Ms: round3(p50),
      gpuSumP95Ms: round3(p95),
      passes: [
        {
          pass: 'gpu.trees',
          p50Ms: round3(p50),
          p95Ms: round3(p95),
          budgetMs,
          verdict: budgetMs === null ? 'unknown' : p50 <= budgetMs ? 'pass' : 'over',
        },
      ],
    });
  }
}

function walkJsonFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkJsonFiles(full, out);
    else if (entry.name.endsWith('.json')) out.push(full);
  }
}

/**
 * Collects verified hardware GPU runs from `docs/log/gpu` JSON logs,
 * strictly rejecting any software/CPU rasteriser adapter (`SwiftShader`, `llvmpipe`, etc.).
 */
function collectVerifiedGpuLedger(repoRoot: string): readonly GpuLedgerEntry[] {
  const gpuRoot = join(repoRoot, 'docs', 'log', 'gpu');
  const jsonFiles: string[] = [];
  walkJsonFiles(gpuRoot, jsonFiles);
  jsonFiles.sort();

  const entries: GpuLedgerEntry[] = [];
  for (const filePath of jsonFiles) {
    const rel = relative(repoRoot, filePath).split(sep).join('/');
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;

    if (isRecord(parsed.capped) || isRecord(parsed.uncapped)) {
      const dateMatch = rel.match(/(\d{4}-\d{2}-\d{2})/);
      extractEntriesFromPixelCapRun(parsed, dateMatch?.[1] ?? '2026-12-10', entries);
      continue;
    }

    const adapter = formatAnyAdapter(parsed.adapter);
    if (parsed.isSoftwareAdapter === true || isSoftwareAdapterLabel(adapter)) continue;

    if (isRecord(parsed.scenes)) {
      extractEntryFromSceneMap(parsed, adapter, entries);
    } else {
      extractStandalonePreviewReport(rel, parsed, adapter, entries);
    }
  }

  entries.sort(
    (a, b) =>
      a.recordedAt.localeCompare(b.recordedAt) ||
      a.commit.localeCompare(b.commit) ||
      a.scene.localeCompare(b.scene),
  );
  return entries;
}

interface BuildPublicSnapshotOptions {
  readonly repoRoot?: string;
  readonly generatedAt?: string;
  readonly commit?: string;
  readonly measureCompile?: boolean;
  readonly logicLedgerPath?: string;
  readonly logicLedger?: unknown;
}

/**
 * Deterministically constructs a `PublicBenchmarksSnapshot` (`v: 1`) from verified repo state.
 */
export function buildPublicBenchmarksSnapshot(
  options: BuildPublicSnapshotOptions = {},
): PublicBenchmarksSnapshot {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const generatedAt = options.generatedAt ?? '2026-12-13T18:00:00.000Z';
  const commit = options.commit ?? 'unknown';

  const gpuLedger = collectVerifiedGpuLedger(repoRoot);
  const wasmFleet = scanRepoWasmFleet(repoRoot, { measureCompile: options.measureCompile });
  const coverage = discoverBenchmarkCoverage(repoRoot);
  const measuredSubsystems = loadMeasuredSubsystems({
    repoRoot,
    logicLedgerPath: options.logicLedgerPath,
    logicLedger: options.logicLedger,
  });
  const subsystems = buildSubsystemScorecard(repoRoot, coverage, wasmFleet, measuredSubsystems);

  const snapshot: PublicBenchmarksSnapshot = {
    v: PUBLIC_BENCHMARKS_SNAPSHOT_VERSION,
    generatedAt,
    commit,
    hardwareBudgets: {
      frameBudgetMs: FRAME_BUDGET_MS,
      tiers: HARDWARE_TIERS,
      passBudgetsMs: SCOREBOARD_PASS_BUDGETS_MS,
    },
    gpuLedger,
    coverage: {
      benchmarkedPackages: coverage.benchmarkedPackages,
      totalPackages: coverage.totalPackages,
      pct: coverage.pct,
      suites: coverage.suites,
      gaps: coverage.gaps,
    },
    subsystems,
    wasmFleetSummary: wasmFleet.summary,
    coldBootTimeline: {
      budgets: COLD_BOOT_BUDGETS,
      points: HISTORICAL_COLD_BOOT_POINTS,
    },
  };

  const errors = validatePublicBenchmarksSnapshot(snapshot);
  if (errors.length > 0) {
    throw new Error(`Invalid public benchmarks snapshot:\n${errors.join('\n')}`);
  }
  return snapshot;
}

/** Serializes the snapshot to deterministic compact JSON and enforces raw/gzip size ceilings. */
export function serializePublicBenchmarksSnapshot(snapshot: PublicBenchmarksSnapshot): {
  readonly json: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
} {
  const json = `${JSON.stringify(snapshot)}\n`;
  const rawBuf = Buffer.from(json, 'utf8');
  const rawBytes = rawBuf.byteLength;
  const gzipBytes = gzipSync(rawBuf, { level: 9 }).byteLength;

  if (rawBytes > MAX_PUBLIC_SNAPSHOT_RAW_BYTES) {
    throw new Error(
      `Snapshot raw size ${rawBytes} B exceeds ${MAX_PUBLIC_SNAPSHOT_RAW_BYTES} B limit`,
    );
  }
  if (gzipBytes > MAX_PUBLIC_SNAPSHOT_GZIP_BYTES) {
    throw new Error(
      `Snapshot gzip size ${gzipBytes} B exceeds ${MAX_PUBLIC_SNAPSHOT_GZIP_BYTES} B limit`,
    );
  }
  return { json, rawBytes, gzipBytes };
}
