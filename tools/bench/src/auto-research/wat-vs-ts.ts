// Objective WAT/WASM vs JS/TS decision harness and repository kernel scanner
// (`docs/design/64-perf-dashboard-and-hill-climbing.md`, issue #5376).
// Layer 8: Node built-ins only (zero `@arcward/*` workspace imports).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO_ROOT } from '../discover.ts';
import { buildInterleavedSchedule, type SampleSummary, summarizeSamples } from './hillclimb.ts';
import {
  computeWasmBreakEven,
  type RepoWasmLifecycleReport,
  type ScannedWasmLifecycleEntry,
  WASM_PAGE_BYTES,
  type WasmResidencyClass,
  type WasmSimdTier,
} from './lifecycle.ts';

export const SYNC_WASM_BYTE_CAP = 4_096;

export type WatVsTsVerdict =
  | 'WAT_RECOMMENDED'
  | 'WAT_CONSOLIDATE_SHARED_MODULE'
  | 'ALGO_TS_FIRST'
  | 'SKIP';
export type WatParityMode = '0-ulp' | 'lt-1e-12' | 'lt-1e-3' | 'exact-int';

export interface ScannedWasmKernel {
  readonly wasmPath: string;
  readonly watPath: string | null;
  readonly hasSiblingWat: boolean;
  readonly byteLength: number;
  readonly withinSyncCap: boolean;
  readonly valid: boolean;
  readonly importsCount: number;
  readonly exportsCount: number;
}

export interface WatVsTsCandidateInput {
  readonly name: string;
  readonly packageName: string;
  readonly domain: 'worldgen' | 'sim' | 'render.encode' | 'audio';
  readonly pureTsMs: number;
  readonly wasmMs: number | null;
  readonly expectedSpeedup?: number;
  readonly estimatedWasmBytes: number;
  readonly importsCount?: number;
  readonly callsPerFrame?: number;
  readonly callsHostCallbacks: boolean;
  readonly hasHeapAllocations: boolean;
  readonly parityMode: WatParityMode;
  readonly requiresDeterministicZeroUlp?: boolean;
  readonly decodeMs?: number;
  readonly compileMs?: number;
  readonly instantiateMs?: number;
  readonly jsColdOffsetMs?: number;
  readonly sessionCalls?: number;
  readonly threadFanOut?: number;
  readonly compiledPerWorker?: boolean;
  readonly initialMemoryPages?: number;
  readonly residencyClass?: WasmResidencyClass;
  readonly wasmRelPath?: string;
  readonly notes?: string;
}

export interface WatVsTsDecision extends WatVsTsCandidateInput {
  readonly speedupRatio: number;
  readonly savedMsPerCall: number;
  readonly savedMsPerFrame: number;
  readonly coldOverheadMs: number;
  readonly breakEvenCalls: number;
  readonly amortizedNetMs: number | null;
  readonly threadFanOut: number;
  readonly estimatedResidentRamBytes: number;
  readonly ramToCodeRatio: number;
  readonly savedMsPerMiBResident: number;
  readonly simdTier: WasmSimdTier;
  readonly fitsSyncCap: boolean;
  readonly zeroImports: boolean;
  readonly roiScore: number;
  readonly verdict: WatVsTsVerdict;
  readonly reasons: readonly string[];
  readonly scannedKernel?: ScannedWasmKernel;
}

export interface WatVsTsReport {
  readonly generatedAt: string;
  readonly repoRoot: string;
  readonly scannedKernelCount: number;
  readonly syncCapViolations: number;
  readonly nonZeroImportViolations: number;
  readonly decisions: readonly WatVsTsDecision[];
  readonly kernels: readonly ScannedWasmKernel[];
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function walkWasmFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkWasmFiles(full, out);
    else if (entry.name.endsWith('.wasm')) out.push(full);
  }
}

/**
 * Scans all checked-in `.wasm` binaries under `packages/` and `apps/`, inspecting
 * sibling `.wat` presence, `<= 4,096 B` synchronous compile cap, `WebAssembly.validate`,
 * and zero external WASM imports.
 */
export function scanRepoWasmKernels(repoRoot = REPO_ROOT): ScannedWasmKernel[] {
  const files: string[] = [];
  walkWasmFiles(join(repoRoot, 'packages'), files);
  walkWasmFiles(join(repoRoot, 'apps'), files);
  files.sort();

  const out: ScannedWasmKernel[] = [];
  for (const absPath of files) {
    const wasmPath = toPosix(relative(repoRoot, absPath));
    const absWat = absPath.replace(/\.wasm$/, '.wat');
    const hasSiblingWat = existsSync(absWat);
    const bytes = new Uint8Array(readFileSync(absPath));
    const valid = WebAssembly.validate(bytes);
    let importsCount = 0;
    let exportsCount = 0;
    if (valid) {
      try {
        const mod = new WebAssembly.Module(bytes);
        importsCount = WebAssembly.Module.imports(mod).length;
        exportsCount = WebAssembly.Module.exports(mod).length;
      } catch {
        importsCount = -1;
      }
    }
    out.push({
      wasmPath,
      watPath: hasSiblingWat ? toPosix(relative(repoRoot, absWat)) : null,
      hasSiblingWat,
      byteLength: bytes.byteLength,
      withinSyncCap: bytes.byteLength <= SYNC_WASM_BYTE_CAP,
      valid,
      importsCount,
      exportsCount,
    });
  }
  return out;
}

/**
 * Evaluates a single pure-TS vs WAT/WASM kernel or hotspot candidate using Design 64's
 * runtime ROI rubric plus amortized cold-boot lifecycle & multi-thread memory residency.
 */
export function classifyWatVsTsCandidate(
  input: WatVsTsCandidateInput,
  scannedKernel?: ScannedWasmKernel,
  lifecycle?: ScannedWasmLifecycleEntry,
): WatVsTsDecision {
  const actualBytes =
    lifecycle?.binary.byteLength ??
    (scannedKernel ? scannedKernel.byteLength : input.estimatedWasmBytes);
  const actualImports =
    lifecycle?.binary.importsCount ??
    (scannedKernel ? scannedKernel.importsCount : (input.importsCount ?? 0));
  const fitsSyncCap = actualBytes > 0 && actualBytes <= SYNC_WASM_BYTE_CAP;
  const zeroImports = actualImports === 0;
  const speedupRatio =
    input.wasmMs !== null && input.wasmMs > 0 && input.pureTsMs > 0
      ? input.pureTsMs / input.wasmMs
      : (input.expectedSpeedup ?? 1);
  const savedMsPerCall =
    input.wasmMs !== null && input.wasmMs >= 0
      ? Math.max(0, input.pureTsMs - input.wasmMs)
      : Math.max(0, input.pureTsMs * (1 - 1 / Math.max(1, speedupRatio)));
  const callsPerFrame =
    typeof input.callsPerFrame === 'number' && Number.isFinite(input.callsPerFrame)
      ? Math.max(0, input.callsPerFrame)
      : 1;
  const savedMsPerFrame = savedMsPerCall * callsPerFrame;

  const threadFanOut = Math.max(1, input.threadFanOut ?? lifecycle?.threadFanOut ?? 1);
  const initialMemoryPages = input.initialMemoryPages ?? lifecycle?.binary.memory.initialPages ?? 1;
  const estimatedResidentRamBytes = initialMemoryPages * WASM_PAGE_BYTES * threadFanOut;
  const { coldOverheadMs, breakEvenCalls, amortizedNetMs } = computeWasmBreakEven({
    decodeMs: input.decodeMs ?? lifecycle?.coldCost.decodeMs ?? 0,
    compileMs: input.compileMs ?? lifecycle?.coldCost.compileMs ?? 0,
    instantiateMs: input.instantiateMs ?? lifecycle?.coldCost.instantiateMs ?? 0,
    jsColdOffsetMs: input.jsColdOffsetMs ?? 0,
    savedMsPerCall,
    ...(input.sessionCalls !== undefined ? { sessionCalls: input.sessionCalls } : {}),
    threadFanOut,
    ...(input.compiledPerWorker !== undefined
      ? { compiledPerWorker: input.compiledPerWorker }
      : {}),
  });

  const reasons: string[] = [];
  if (input.parityMode === '0-ulp') {
    reasons.push('Deterministic 0-ULP cross-engine parity required (non-speed validity reason)');
  }
  if (input.callsHostCallbacks) {
    reasons.push('Requires JS host callbacks inside loop — extract/cache before WASM');
  }
  if (input.hasHeapAllocations) {
    reasons.push('Allocates JS objects/Maps/strings — refactor to flat typed arrays first');
  }
  if (!fitsSyncCap) {
    reasons.push(
      `Exceeds ${SYNC_WASM_BYTE_CAP} B synchronous cap (${actualBytes} B) — split or trim kernel`,
    );
  }
  if (!zeroImports) {
    reasons.push(`Declares ${actualImports} WASM imports — new kernels must declare 0 imports`);
  }
  const unamortizedCold = amortizedNetMs !== null && amortizedNetMs <= 0;
  const highThreadRam =
    threadFanOut >= 4 && estimatedResidentRamBytes >= 256 * 1024 && savedMsPerFrame < 0.05;
  if (unamortizedCold) {
    reasons.push(
      `Cold startup (${coldOverheadMs.toFixed(3)} ms across ${threadFanOut}x, break-even ${breakEvenCalls}) > ${input.sessionCalls} session calls`,
    );
  } else if (highThreadRam) {
    reasons.push(
      `Per-worker linear memory (${(estimatedResidentRamBytes / 1024).toFixed(0)} KiB across ${threadFanOut}x threads) favors sharing a consolidated module`,
    );
  }

  let verdict: WatVsTsVerdict;
  if (input.callsHostCallbacks || input.hasHeapAllocations) {
    verdict = 'ALGO_TS_FIRST';
  } else if (input.requiresDeterministicZeroUlp && fitsSyncCap && zeroImports) {
    verdict = unamortizedCold ? 'WAT_CONSOLIDATE_SHARED_MODULE' : 'WAT_RECOMMENDED';
    reasons.push(
      'Retained for deterministic 0-ULP IEEE-754 bit parity regardless of runtime delta',
    );
  } else if (input.pureTsMs < 0.25 && savedMsPerFrame < 0.05) {
    verdict = 'SKIP';
    reasons.push('Cold/sub-0.25 ms path where JS->WASM boundary marshaling dominates');
  } else if (speedupRatio < 1.3) {
    verdict = 'SKIP';
    reasons.push(`Observed/expected speedup ${speedupRatio.toFixed(2)}x < 1.3x threshold`);
  } else if (!fitsSyncCap || !zeroImports || speedupRatio < 2.5) {
    verdict = 'ALGO_TS_FIRST';
    if (speedupRatio < 2.5) {
      reasons.push(`Speedup ${speedupRatio.toFixed(2)}x < 2.5x — algorithmic win preferred first`);
    }
  } else if (unamortizedCold || highThreadRam) {
    verdict = 'WAT_CONSOLIDATE_SHARED_MODULE';
    reasons.push(
      `${speedupRatio.toFixed(2)}x math win, but standalone cold/memory (${(estimatedResidentRamBytes / 1024).toFixed(0)} KiB) favors shared module`,
    );
  } else {
    verdict = 'WAT_RECOMMENDED';
    reasons.push(
      `${speedupRatio.toFixed(2)}x speedup, ${actualBytes} B <= ${SYNC_WASM_BYTE_CAP} B, 0 imports`,
    );
  }

  const impactWeight = Math.max(savedMsPerFrame, savedMsPerCall * 0.25);
  const capHeadroomBonus = fitsSyncCap ? 1.0 : 0.35;
  const algoPenalty = input.hasHeapAllocations || input.callsHostCallbacks ? 0.25 : 1.0;
  const roiScore = Math.round(
    speedupRatio * (1 + impactWeight) * capHeadroomBonus * algoPenalty * 10,
  );

  const ramToCodeRatio = actualBytes > 0 ? Math.round(estimatedResidentRamBytes / actualBytes) : 0;
  const sessionSavedMs = savedMsPerCall * (input.sessionCalls ?? Math.max(1, callsPerFrame * 3600));
  const residentMiB = estimatedResidentRamBytes / (1024 * 1024);
  const savedMsPerMiBResident = residentMiB > 0 ? sessionSavedMs / residentMiB : 0;
  const simdTier: WasmSimdTier = lifecycle?.binary.simdTier ?? 'scalar';

  return {
    ...input,
    estimatedWasmBytes: actualBytes,
    importsCount: actualImports,
    speedupRatio,
    savedMsPerCall,
    savedMsPerFrame,
    coldOverheadMs,
    breakEvenCalls,
    amortizedNetMs,
    threadFanOut,
    estimatedResidentRamBytes,
    ramToCodeRatio,
    savedMsPerMiBResident,
    simdTier,
    fitsSyncCap,
    zeroImports,
    roiScore,
    verdict,
    reasons,
    ...(scannedKernel ? { scannedKernel } : {}),
  };
}

/** Canonical shipped WAT/WASM vs pure-TS matrix plus top candidate hotspots across Arcward. */
export const CANONICAL_WAT_VS_TS_MATRIX: readonly WatVsTsCandidateInput[] = [
  {
    name: 'oneill-banded-v1 overview (4096x64)',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 203.48,
    wasmMs: 3.72,
    estimatedWasmBytes: 3874,
    callsPerFrame: 0.01,
    sessionCalls: 1,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wasm',
  },
  {
    name: 'oneill-habitat-v1 overview (4096x64)',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 351.68,
    wasmMs: 6.47,
    estimatedWasmBytes: 3874,
    callsPerFrame: 0.01,
    sessionCalls: 1,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wasm',
  },
  {
    name: 'topopolis-v1 overview (4096x64)',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 404.96,
    wasmMs: 9.31,
    estimatedWasmBytes: 3874,
    callsPerFrame: 0.01,
    sessionCalls: 1,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wasm',
  },
  {
    name: 'telescopeView & telescopePatch',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 8.59,
    wasmMs: 0.365,
    estimatedWasmBytes: 3656,
    callsPerFrame: 0.05,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/worldgen/src/telescope/wasm/telescope-base-kernel.wasm',
  },
  {
    name: 'hullSurfaceInto (1,024 fine probes)',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 2.81,
    wasmMs: 0.26,
    estimatedWasmBytes: 4053,
    callsPerFrame: 0.1,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/worldgen/src/hull/wasm/hull-kernel.wasm',
  },
  {
    name: 'sim/fauna stepFauna + steer (72 herds)',
    packageName: '@arcward/sim',
    domain: 'sim',
    pureTsMs: 0.277,
    wasmMs: 0.032,
    estimatedWasmBytes: 3780,
    callsPerFrame: 1,
    sessionCalls: 3600,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/sim/src/fauna/herd-wasm/herd-kernel.wasm',
  },
  {
    name: 'sim/atlas 512-feature scan',
    packageName: '@arcward/sim',
    domain: 'sim',
    pureTsMs: 0.00334,
    wasmMs: 0.00039,
    estimatedWasmBytes: 2560,
    callsPerFrame: 1,
    requiresDeterministicZeroUlp: true,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/sim/src/atlas/wasm/atlas-kernel.wasm',
  },
  {
    name: 'sim/rim-ascender climb+reentry',
    packageName: '@arcward/sim',
    domain: 'sim',
    pureTsMs: 0.0522,
    wasmMs: 0.0153,
    estimatedWasmBytes: 2048,
    callsPerFrame: 1,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: 'lt-1e-12',
    wasmRelPath: 'packages/sim/src/rim-ascender/wasm/rim-ascender-kernel.wasm',
  },
  {
    name: 'worldgen/weather weatherBand cold probe',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 0.38,
    wasmMs: 0.09,
    estimatedWasmBytes: 1142,
    callsPerFrame: 0.02,
    sessionCalls: 1,
    threadFanOut: 3,
    initialMemoryPages: 8,
    decodeMs: 0.04,
    compileMs: 0.12,
    instantiateMs: 0.02,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    wasmRelPath: 'packages/worldgen/src/weather/wasm/weather-band-kernel.wasm',
    notes: 'High worker memory (8 pages/worker) & rare calls: share utility module',
  },
  {
    name: 'worldgen/journeys migrationJourneys orchestration',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 63.5,
    wasmMs: null,
    expectedSpeedup: 3.5,
    estimatedWasmBytes: 4096,
    callsPerFrame: 0.002,
    callsHostCallbacks: true,
    hasHeapAllocations: true,
    parityMode: '0-ulp',
    notes: 'Calls featuresNear/groundAndWaterAt with object arrays — cache/SOA first',
  },
  {
    name: 'worldgen/groves grovePlants (8 groves)',
    packageName: '@arcward/worldgen',
    domain: 'worldgen',
    pureTsMs: 0.348,
    wasmMs: null,
    expectedSpeedup: 1.2,
    estimatedWasmBytes: 2200,
    callsPerFrame: 0.05,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode: '0-ulp',
    notes: 'Already sub-ms; skip WAT complexity',
  },
];

/** Builds a complete WAT/WASM vs JS/TS decision report combining live repo scans, lifecycle & ROI. */
export function buildWatVsTsReport(opts?: {
  readonly repoRoot?: string;
  readonly candidates?: readonly WatVsTsCandidateInput[];
  readonly lifecycleReport?: RepoWasmLifecycleReport;
  readonly timestamp?: string;
}): WatVsTsReport {
  const repoRoot = opts?.repoRoot ?? REPO_ROOT;
  const kernels = scanRepoWasmKernels(repoRoot);
  const byPath = new Map(kernels.map((k) => [k.wasmPath, k]));
  const lifecycleByPath = new Map(
    (opts?.lifecycleReport?.modules ?? []).map((m) => [m.wasmPath, m]),
  );
  const candidates = opts?.candidates ?? CANONICAL_WAT_VS_TS_MATRIX;
  const decisions = candidates
    .map((c) =>
      classifyWatVsTsCandidate(
        c,
        c.wasmRelPath ? byPath.get(c.wasmRelPath) : undefined,
        c.wasmRelPath ? lifecycleByPath.get(c.wasmRelPath) : undefined,
      ),
    )
    .sort((a, b) => b.roiScore - a.roiScore);

  return {
    generatedAt: opts?.timestamp ?? new Date().toISOString(),
    repoRoot: '.',
    scannedKernelCount: kernels.length,
    syncCapViolations: kernels.filter((k) => !k.withinSyncCap || !k.valid).length,
    nonZeroImportViolations: kernels.filter((k) => k.importsCount !== 0).length,
    decisions,
    kernels,
  };
}

/** Measures pure-TS vs WASM functions in an interleaved `BAAB` schedule and classifies ROI. */
export function benchmarkWatVsTsPair(opts: {
  readonly name: string;
  readonly packageName: string;
  readonly domain: WatVsTsCandidateInput['domain'];
  readonly estimatedWasmBytes: number;
  readonly parityMode: WatParityMode;
  readonly runTs: () => void;
  readonly runWasm: () => void;
  readonly cycles?: number;
  readonly warmups?: number;
}): {
  readonly decision: WatVsTsDecision;
  readonly tsSummary: SampleSummary;
  readonly wasmSummary: SampleSummary;
} {
  const warmups = opts.warmups ?? 3;
  for (let i = 0; i < warmups; i++) {
    opts.runTs();
    opts.runWasm();
  }
  const schedule = buildInterleavedSchedule('BAAB', opts.cycles ?? 3);
  const tsSamples: number[] = [];
  const wasmSamples: number[] = [];
  for (const arm of schedule) {
    const t0 = process.hrtime.bigint();
    if (arm === 'A') opts.runTs();
    else opts.runWasm();
    const ms = Number(process.hrtime.bigint() - t0) / 1_000_000;
    if (arm === 'A') tsSamples.push(ms);
    else wasmSamples.push(ms);
  }
  const tsSummary = summarizeSamples(tsSamples);
  const wasmSummary = summarizeSamples(wasmSamples);
  const { name, packageName, domain, estimatedWasmBytes, parityMode } = opts;
  const decision = classifyWatVsTsCandidate({
    name,
    packageName,
    domain,
    pureTsMs: tsSummary.median,
    wasmMs: wasmSummary.median,
    estimatedWasmBytes,
    callsHostCallbacks: false,
    hasHeapAllocations: false,
    parityMode,
  });
  return { decision, tsSummary, wasmSummary };
}

/** Renders a concise Markdown matrix for PR logs and design docs. */
export function formatWatVsTsMarkdown(report: WatVsTsReport): string {
  const lines: string[] = [
    '| Target | Package | Pure TS | WAT/WASM | Speedup | `.wasm` Bytes | Fan-out / RAM | Break-Even | Verdict |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const d of report.decisions) {
    const wasmStr = d.wasmMs !== null ? `${d.wasmMs.toFixed(3)} ms` : '—';
    const ramStr = `${d.threadFanOut}x / ${(d.estimatedResidentRamBytes / 1024).toFixed(0)} KiB`;
    const beStr = Number.isFinite(d.breakEvenCalls) ? `${d.breakEvenCalls} calls` : '∞';
    lines.push(
      `| ${d.name} | \`${d.packageName}\` | ${d.pureTsMs.toFixed(3)} ms | ${wasmStr} | ${d.speedupRatio.toFixed(2)}x | ${d.estimatedWasmBytes} B | ${ramStr} | ${beStr} | \`${d.verdict}\` |`,
    );
  }
  return lines.join('\n');
}
