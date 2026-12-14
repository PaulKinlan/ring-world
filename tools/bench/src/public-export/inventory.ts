// Dynamic benchmark suite coverage + pure JS/TS vs WASM subsystem scorecard builder.
// Discovers every `packages/*` package plus `apps/web` & `apps/collector` cleanly on `Layer 8`.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { MeasuredSubsystemMetrics } from './logic-ledger.ts';
import {
  type CoverageSuite,
  computeAmortizeCalls,
  computeColdFetchMs,
  computeTotalResidentLinearKiB,
  FAST_WIFI_MBPS,
  MOBILE_4G_MBPS,
  round3,
  type SubsystemDomain,
  type SubsystemRuntimeMode,
  type SubsystemScorecardEntry,
  type WasmResidencyClass,
} from './schema.ts';
import type { WasmFleetScanResult } from './wasm-scan.ts';

interface BenchmarkCoverageInventory {
  readonly benchmarkedPackages: number;
  readonly totalPackages: number;
  readonly pct: number;
  readonly suites: readonly CoverageSuite[];
  readonly gaps: readonly string[];
  readonly packageIds: readonly string[];
  readonly appBenchSuites: ReadonlyMap<string, readonly string[]>;
}

interface SubsystemSpec {
  readonly domain: SubsystemDomain;
  readonly runtimeMode: SubsystemRuntimeMode;
  readonly rationale: string;
  readonly benchmarkLabel: string;
  readonly pureTsUs: number | null;
  readonly wasmUs: number | null;
  readonly budgetLabel: string;
  readonly typicalSessionCalls: number | null;
  readonly residentThreads: number;
  readonly threadNote: string;
  readonly residencyClass: WasmResidencyClass;
}

const SUBSYSTEM_CATALOG: Readonly<Record<string, SubsystemSpec>> = {
  'packages/worldgen': {
    domain: 'worldgen',
    runtimeMode: 'wasm+ts-fallback',
    rationale:
      'SoA terrain/water/climate/overview kernels (up to 54.7x vs TS); TS province & worker dispatch',
    benchmarkLabel: 'archipelago L0 tile (20x-54.7x)',
    pureTsUs: 17509,
    wasmUs: 340,
    budgetLabel: 'worker tile gen <= 16 ms',
    typicalSessionCalls: 48,
    residentThreads: 4,
    threadNote: '4 worldgen workers (bounded idle-disposable carve/life kernels)',
    residencyClass: 'ephemeral-disposable',
  },
  'packages/audio': {
    domain: 'audio',
    runtimeMode: 'wasm+ts-fallback',
    rationale:
      'GC-free 128-frame AudioWorklet DSP synthesis; JS-wins scalar SFX mixers reverted to pure TS',
    benchmarkLabel: 'footsteps 128f block (11.0x)',
    pureTsUs: 146,
    wasmUs: 13.4,
    budgetLabel: '< 2.67 ms per 128-frame quantum',
    typicalSessionCalls: 22500,
    residentThreads: 1,
    threadNote: 'AudioWorklet thread (lazy per biome voice)',
    residencyClass: 'lazy-resident',
  },
  'packages/render': {
    domain: 'gpu',
    runtimeMode: 'wgsl-gpu',
    rationale:
      'WGSL GPU shaders + WASM SIMD culling/LUT/matrix helpers; TS WebGPU command encoding',
    benchmarkLabel: 'luts/cascades SIMD + CPU encode',
    pureTsUs: 1920,
    wasmUs: 410,
    budgetLabel: 'render.encode <= 3.0 ms/frame',
    typicalSessionCalls: 18000,
    residentThreads: 1,
    threadNote: '1 render worker (idle-reclaimed atlas/glb kernels)',
    residencyClass: 'lazy-resident',
  },
  'packages/sim': {
    domain: 'sim',
    runtimeMode: 'wasm+ts-fallback',
    rationale:
      'Deterministic flight/fauna/ecology/weather kernels; JS-wins cluster/presence helpers kept in TS',
    benchmarkLabel: 'craft 600-tick trajectory (29.5x)',
    pureTsUs: 595,
    wasmUs: 20,
    budgetLabel: 'sim.tick <= 2.0 ms/tick (0.17 ms measured)',
    typicalSessionCalls: 18000,
    residentThreads: 1,
    threadNote: '1 sim worker (idle-reclaimed dormant kernels)',
    residencyClass: 'lazy-resident',
  },
  'packages/detmath': {
    domain: 'math-noise',
    runtimeMode: 'wasm+ts-fallback',
    rationale:
      'fdlibm trig/exp/log guaranteeing 0-ULP determinism across V8, SpiderMonkey, and JSC',
    benchmarkLabel: 'dsin/dcos/dexp kernel vs scalar JS',
    pureTsUs: 38,
    wasmUs: 12,
    budgetLabel: '0-ULP cross-engine parity',
    typicalSessionCalls: 100000,
    residentThreads: 7,
    threadNote: 'Shared across main, render, sim & 4 worldgen workers',
    residencyClass: 'shared-memory-candidate',
  },
  'packages/noise': {
    domain: 'math-noise',
    runtimeMode: 'pure-ts',
    rationale:
      'Pure-TS batch.ts 65x65 tile & 1024-point evaluators with 0-ULP parity (legacy WASM kernels reverted in #5688)',
    benchmarkLabel: 'fbm2Tile 65x65 (batch.ts)',
    pureTsUs: 196.166,
    wasmUs: null,
    budgetLabel: '< 0.25 ms fbm2Tile / < 0.70 ms warp2Tile (65x65)',
    typicalSessionCalls: 256,
    residentThreads: 0,
    threadNote: '0 WASM pages (pure-TS batch.ts across workers)',
    residencyClass: 'eager-resident',
  },
  'packages/light': {
    domain: 'gpu',
    runtimeMode: 'wasm+ts-fallback',
    rationale: 'Artificial/cave batch lighting WASM kernel paired with TS sky/sun solar solver',
    benchmarkLabel: 'batch emitter lighting grid',
    pureTsUs: 480,
    wasmUs: 95,
    budgetLabel: '< 0.5 ms per lighting rebuild',
    typicalSessionCalls: 1200,
    residentThreads: 1,
    threadNote: '1 render worker (lazy on cave/lamp presence)',
    residencyClass: 'lazy-resident',
  },
  'packages/rng': {
    domain: 'math-noise',
    runtimeMode: 'pure-ts',
    rationale:
      'Tiny Mulberry32/SplitMix/xxHash32; JS-to-WASM call boundary exceeds scalar inline PRNG',
    benchmarkLabel: 'scalar splitmix32 + xxHash32 draws',
    pureTsUs: 1.8,
    wasmUs: null,
    budgetLabel: 'sub-ns/scalar in TurboFan',
    typicalSessionCalls: 250000,
    residentThreads: 0,
    threadNote: '0 WASM pages (tiny JS closures)',
    residencyClass: 'eager-resident',
  },
  'packages/transport': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'SharedArrayBuffer ring buffers, Atomics, MessagePort pools, and WebSocket framing (host APIs)',
    benchmarkLabel: 'SAB snapshot swap + framing',
    pureTsUs: 12,
    wasmUs: null,
    budgetLabel: '< 0.05 ms per frame swap',
    typicalSessionCalls: 18000,
    residentThreads: 0,
    threadNote: '0 WASM pages (bounded SAB rings)',
    residencyClass: 'eager-resident',
  },
  'packages/ringspec': {
    domain: 'worldgen',
    runtimeMode: 'pure-ts',
    rationale:
      'Cold-path ring physics & preset derivation once per world load (< 0.5 ms); never amortizes in WASM',
    benchmarkLabel: 'deriveRingSpec per world hop',
    pureTsUs: 180,
    wasmUs: null,
    budgetLabel: '< 0.5 ms once per load',
    typicalSessionCalls: 2,
    residentThreads: 0,
    threadNote: '0 WASM pages (plain immutable structs)',
    residencyClass: 'ephemeral-disposable',
  },
  'packages/address': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'URL & canonical ring/sector coordinate parser — UTF-16 string/regex logic slower in WASM',
    benchmarkLabel: 'parseAddress + formatAddress',
    pureTsUs: 4.0,
    wasmUs: null,
    budgetLabel: '< 10 us per parse',
    typicalSessionCalls: 60,
    residentThreads: 0,
    threadNote: '0 WASM pages',
    residencyClass: 'eager-resident',
  },
  'packages/obs': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'Fixed telemetry ring buffers, histograms, LoAF PerformanceObserver, and beacon batching (host APIs)',
    benchmarkLabel: 'hist record + percentile query',
    pureTsUs: 18,
    wasmUs: null,
    budgetLabel: '< 0.05 ms/frame, 0 steady allocs',
    typicalSessionCalls: 18000,
    residentThreads: 0,
    threadNote: '0 WASM pages (bounded Float64Array buffers)',
    residencyClass: 'eager-resident',
  },
  'packages/ui': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'Accessible HUD, WCAG contrast scrims, Intl localization, and DOM controls (DOM API bound)',
    benchmarkLabel: 'HUD update + layout-safe patch',
    pureTsUs: 110,
    wasmUs: null,
    budgetLabel: 'ui.update <= 1.0 ms/frame',
    typicalSessionCalls: 18000,
    residentThreads: 0,
    threadNote: '0 WASM pages (lazy dialogs)',
    residencyClass: 'lazy-resident',
  },
  'packages/input': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'Pointer Lock, Keyboard, Gamepad, Touch & Flight-Stick DOM listeners (host event APIs)',
    benchmarkLabel: 'input snapshot reduce per tick',
    pureTsUs: 14,
    wasmUs: null,
    budgetLabel: '< 0.05 ms/tick',
    typicalSessionCalls: 18000,
    residentThreads: 0,
    threadNote: '0 WASM pages',
    residencyClass: 'eager-resident',
  },
  'packages/content': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'Procedural ring/station/flora lore string templates evaluated only at discovery time',
    benchmarkLabel: 'generatePlaceName + script card',
    pureTsUs: 65,
    wasmUs: null,
    budgetLabel: '< 0.2 ms per discovery',
    typicalSessionCalls: 12,
    residentThreads: 0,
    threadNote: '0 WASM pages (lazy strings)',
    residencyClass: 'lazy-resident',
  },
  'packages/capabilities': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale: 'Declarative capability & WebMCP JSON schema registry — zero numeric hot loops',
    benchmarkLabel: 'capability flag matrix lookup',
    pureTsUs: 8,
    wasmUs: null,
    budgetLabel: '< 0.1 ms lookup',
    typicalSessionCalls: 30,
    residentThreads: 0,
    threadNote: '0 WASM pages',
    residencyClass: 'lazy-resident',
  },
  'packages/core': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'Layer-0 contracts, budgets (FRAME_BUDGET_MS, GPU_PASS_BUDGETS_MS), and tree-shaken constants',
    benchmarkLabel: 'shared constants & contract types',
    pureTsUs: null,
    wasmUs: null,
    budgetLabel: '0 runtime overhead (types/constants)',
    typicalSessionCalls: null,
    residentThreads: 0,
    threadNote: '0 WASM pages',
    residencyClass: 'eager-resident',
  },
  'packages/perfkit': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale: 'Dev/bench instrumentation harness only — 0 bytes shipped to production players',
    benchmarkLabel: 'bench & GPU probe utilities (dev-only)',
    pureTsUs: null,
    wasmUs: null,
    budgetLabel: '0 B shipped to production',
    typicalSessionCalls: null,
    residentThreads: 0,
    threadNote: '0 WASM pages in prod',
    residencyClass: 'ephemeral-disposable',
  },
  'packages/testkit': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale: 'Dev/CI test determinism fixtures only — 0 bytes shipped to production players',
    benchmarkLabel: 'deterministic test helpers (dev-only)',
    pureTsUs: null,
    wasmUs: null,
    budgetLabel: '0 B shipped to production',
    typicalSessionCalls: null,
    residentThreads: 0,
    threadNote: '0 WASM pages in prod',
    residencyClass: 'ephemeral-disposable',
  },
  'apps/web': {
    domain: 'runtime-ui',
    runtimeMode: 'pure-ts',
    rationale:
      'Worker spawning, WebGPU setup, SPA solo-ring nav (< 50 ms), Service Worker & OPFS tile cache',
    benchmarkLabel: 'OPFS LRU + SW fetch + V8 ESM cold parse',
    pureTsUs: 45,
    wasmUs: null,
    budgetLabel: 'SPA hop < 50 ms; preload <= 115 kB gz',
    typicalSessionCalls: 250,
    residentThreads: 0,
    threadNote: 'Coordinates main + worker fleet',
    residencyClass: 'eager-resident',
  },
  'apps/collector': {
    domain: 'edge-server',
    runtimeMode: 'pure-ts',
    rationale:
      'Cloudflare Worker (workerd) routing, D1/AE queries, Hibernating DOs & MCP — zero WASM for fast isolate cold start',
    benchmarkLabel: 'edge-router + mcp-worldgen + DO relay',
    pureTsUs: 420,
    wasmUs: null,
    budgetLabel: 'workerd isolate cold start < 5 ms',
    typicalSessionCalls: 1200,
    residentThreads: 0,
    threadNote: '0 WASM pages (stateless Worker + hibernating DOs)',
    residencyClass: 'ephemeral-disposable',
  },
};

const SKIP_DIRS = new Set(['node_modules', 'dist', '.turbo']);
const BENCH_FILE_RE = /\.bench(?:\.(?:browser|node))?\.(?:ts|tsx|js|mjs|mts)$/;
const JS_TS_SOURCE_RE = /\.(?:ts|tsx|js|mjs|mts)$/;
const IGNORED_SOURCE_RE = /\.(?:test|spec|bench|d)\.(?:[a-z]+\.)?(?:ts|tsx|js|mjs|mts)$/;

function walkFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
}

/**
 * Computes package-level `*.bench.*` coverage across all workspace `packages/*` plus `apps/*`.
 */
export function discoverBenchmarkCoverage(repoRoot: string): BenchmarkCoverageInventory {
  const pkgsDir = join(repoRoot, 'packages');
  const packageNames = readdirSync(pkgsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();

  const suites: CoverageSuite[] = [];
  const gaps: string[] = [];
  const packageIds: string[] = [];

  for (const name of packageNames) {
    const id = `packages/${name}`;
    packageIds.push(id);
    const files: string[] = [];
    walkFiles(join(pkgsDir, name), files);
    const benchFiles = files
      .filter((f) => BENCH_FILE_RE.test(f))
      .map((f) => relative(repoRoot, f).split(sep).join('/'))
      .sort();
    if (benchFiles.length > 0) {
      suites.push({ package: id, files: benchFiles });
    } else {
      gaps.push(id);
    }
  }

  const appBenchSuites = new Map<string, readonly string[]>();
  for (const appId of ['apps/web', 'apps/collector']) {
    const appDir = join(repoRoot, appId);
    const files: string[] = [];
    walkFiles(appDir, files);
    const benchFiles = files
      .filter((f) => BENCH_FILE_RE.test(f))
      .map((f) => relative(repoRoot, f).split(sep).join('/'))
      .sort();
    appBenchSuites.set(appId, benchFiles);
  }

  const totalPackages = packageNames.length;
  const benchmarkedPackages = suites.length;
  const pct =
    totalPackages > 0 ? Number(((benchmarkedPackages / totalPackages) * 100).toFixed(1)) : 0;

  return {
    benchmarkedPackages,
    totalPackages,
    pct,
    suites,
    gaps,
    packageIds,
    appBenchSuites,
  };
}

function measureSourceBytes(rootDir: string): { rawBytes: number; gzipBytes: number } {
  const srcDir = join(rootDir, 'src');
  const scanDir = existsSync(srcDir) ? srcDir : rootDir;
  const files: string[] = [];
  walkFiles(scanDir, files);
  files.sort();
  const chunks: Buffer[] = [];
  let rawBytes = 0;
  for (const file of files) {
    if (!JS_TS_SOURCE_RE.test(file) || IGNORED_SOURCE_RE.test(file)) continue;
    // Skip generated base64 WASM data files so WASM bytes are never double-counted with JS source.
    if (/(?:^|\/)bytes(?:\.[^/]+)?\.ts$/.test(file)) continue;
    const content = readFileSync(file);
    rawBytes += content.byteLength;
    chunks.push(content);
  }
  const gzipBytes =
    chunks.length > 0 ? gzipSync(Buffer.concat(chunks), { level: 6 }).byteLength : 0;
  return { rawBytes, gzipBytes };
}

/**
 * Builds the 21-subsystem unified pure JS/TS vs WASM + WGSL scorecard.
 */
export function buildSubsystemScorecard(
  repoRoot: string,
  coverage: BenchmarkCoverageInventory,
  wasmFleet: WasmFleetScanResult,
  measuredBySubsystem?: ReadonlyMap<string, MeasuredSubsystemMetrics> | null,
): readonly SubsystemScorecardEntry[] {
  const suiteSet = new Set(coverage.suites.map((s) => s.package));
  const allIds = [...coverage.packageIds, 'apps/web', 'apps/collector'];
  const entries: SubsystemScorecardEntry[] = [];

  for (const id of allIds) {
    const spec: SubsystemSpec = SUBSYSTEM_CATALOG[id] ?? {
      domain: id.startsWith('apps/collector') ? 'edge-server' : 'runtime-ui',
      runtimeMode: 'pure-ts',
      rationale: 'Workspace subsystem tracked automatically by public-export inventory',
      benchmarkLabel: 'package benchmark',
      pureTsUs: null,
      wasmUs: null,
      budgetLabel: 'tracked in CI',
      typicalSessionCalls: null,
      residentThreads: 0,
      threadNote: '0 WASM pages',
      residencyClass: 'lazy-resident',
    };

    const wasmPkg = wasmFleet.byPackage.get(id);
    const isDevOnly = id === 'packages/perfkit' || id === 'packages/testkit';
    const tsSize = isDevOnly
      ? { rawBytes: 0, gzipBytes: 0 }
      : measureSourceBytes(join(repoRoot, id));

    const wasmModules = wasmPkg?.moduleCount ?? 0;
    const wireBytesRaw = tsSize.rawBytes + (wasmPkg?.rawBytes ?? 0);
    const wireBytesGz = tsSize.gzipBytes + (wasmPkg?.gzipBytes ?? 0);

    // Deterministic V8 script parse/eval baseline proportional to TS source (~0.015 ms / KiB gz)
    const jsParseEvalMs = isDevOnly ? 0 : round3((tsSize.gzipBytes / 1024) * 0.015);
    const wasmDecodeCompileInitMs = wasmPkg?.decodeCompileInitMs ?? 0;

    const fetchFastWifiMs = computeColdFetchMs(wireBytesGz, FAST_WIFI_MBPS);
    const fetchMobile4gMs = computeColdFetchMs(wireBytesGz, MOBILE_4G_MBPS);
    const wasmFetchWifiMs = computeColdFetchMs(wasmPkg?.gzipBytes ?? 0, FAST_WIFI_MBPS);
    const coldWasmTotalMs = wasmFetchWifiMs + wasmDecodeCompileInitMs;
    const coldTsTotalMs = computeColdFetchMs(tsSize.gzipBytes, FAST_WIFI_MBPS) + jsParseEvalMs;

    const measured = measuredBySubsystem?.get(id);
    const pureTsUs = measured ? measured.pureTsUs : spec.pureTsUs;
    const wasmUs = measured ? measured.wasmUs : spec.wasmUs;
    const benchmarkLabel =
      measured && measured.benchmarkLabel.trim().length > 0
        ? measured.benchmarkLabel
        : spec.benchmarkLabel;

    const amortizeCalls = computeAmortizeCalls(coldWasmTotalMs, coldTsTotalMs, pureTsUs, wasmUs);
    const amortizesInSession =
      amortizeCalls === null
        ? spec.runtimeMode === 'pure-ts'
          ? false
          : null
        : spec.typicalSessionCalls === null
          ? null
          : spec.typicalSessionCalls >= amortizeCalls;

    const speedupX =
      pureTsUs !== null && wasmUs !== null && wasmUs > 0 ? round3(pureTsUs / wasmUs) : null;

    const wasmLinearPages = wasmPkg?.initialPages ?? 0;
    const totalResidentLinearKiB = computeTotalResidentLinearKiB(
      wasmLinearPages,
      spec.residentThreads,
    );

    const hasBenchSuite = id.startsWith('apps/')
      ? (coverage.appBenchSuites.get(id)?.length ?? 0) > 0
      : suiteSet.has(id);

    entries.push({
      id,
      domain: spec.domain,
      runtimeMode: spec.runtimeMode,
      rationale: spec.rationale,
      hasBenchSuite,
      wasmModules,
      wireBytesRaw,
      wireBytesGz,
      coldOverheadMs: {
        fetchFastWifiMs,
        fetchMobile4gMs,
        jsParseEvalMs,
        wasmDecodeCompileInitMs,
      },
      steadyState: {
        benchmarkLabel,
        pureTsUs,
        wasmUs,
        speedupX,
        budgetLabel: spec.budgetLabel,
      },
      breakEven: {
        amortizeCalls,
        typicalSessionCalls: spec.typicalSessionCalls,
        amortizesInSession,
      },
      residency: {
        wasmLinearPages,
        unboundedMemoryCount: wasmPkg?.unboundedMemoryCount ?? 0,
        residentThreads: spec.residentThreads,
        threadNote: spec.threadNote,
        totalResidentLinearKiB,
        residencyClass: spec.residencyClass,
      },
    });
  }

  return entries;
}
