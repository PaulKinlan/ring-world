import type { AdapterInfo, BenchQuality } from '../types.ts';
import { finiteOrNull } from './metrics.ts';
import type {
  AttributionFeatureProfile,
  ColdBootPhaseMetrics,
  FirstUsePhaseMetrics,
  ResidencyPointMetrics,
  SteadyPlayPhaseMetrics,
  TrialEvidence,
} from './types.ts';

export interface InPageProbeState {
  loafs: Array<{ startMs: number; durationMs: number; blockingMs: number }>;
  longTasks: Array<{ startMs: number; durationMs: number }>;
  marks: Record<string, number>;
  firstFrameAtMs: number | null;
}

export interface RawPageTelemetrySnapshot {
  nav: {
    responseEndMs: number | null;
    domContentLoadedMs: number | null;
    loadEventMs: number | null;
    transferBytes: number | null;
  } | null;
  resources: Array<{
    name: string;
    initiatorType: string;
    transferSize: number;
    encodedBodySize: number;
    duration: number;
  }>;
  probe: InPageProbeState;
  jsHeapUsedBytes: number | null;
  uaMemoryBytes: number | null;
  skeletonFlags: string[];
  firstMovementMs: number | null;
}

export interface BrowserSceneResultPayload {
  scene: string;
  address: string;
  quality: BenchQuality;
  durationS: number;
  elapsedMs: number;
  firstFrameMs: number | null;
  adapter: AdapterInfo;
  isSoftwareAdapter: boolean;
  timestamps: boolean;
  threads: Record<string, { count: number; p50: number; p95: number; p99: number; max: number }>;
  passes: Record<string, { count: number; p50: number; p95: number; p99: number; max: number }>;
  counts: Record<string, number>;
  errors: string[];
  gpuSumP50Ms?: number;
  gpuSumP95Ms?: number;
  coalescedGpuPasses?: Record<string, string[]>;
}

export function resolveEffectiveDefaultFlags(
  requestedFlags: readonly string[],
  quality: BenchQuality,
): string[] {
  const req = new Set(requestedFlags);
  const defaults = new Set<string>([
    'render-sky',
    'render-atmosphere',
    'render-terrain',
    'surfaces',
    'render-shadows',
    'render-water',
    'render-reflections',
    'render-trees',
    'render-ground-cover',
    'render-clouds',
    'render-ambient',
    'render-waterfalls',
    'overview-skirt',
    'taa',
    'render-post',
    'atmo-hifi',
    'render-hifi',
    ...(quality === 'high'
      ? [
          'fauna',
          'ecology',
          'weather',
          'weather-precip',
          'weather-coupled',
          'underground-caves',
          'caves-lighting',
          'habitat-lights',
          'hero-landmarks',
          'models',
          'world-markings',
          'echo-stones',
          'building',
          'lore-decoder',
        ]
      : []),
  ]);
  for (const f of req) {
    if (f.startsWith('no-')) defaults.delete(f.slice(3));
    else if (f.startsWith('-')) defaults.delete(f.slice(1));
    else defaults.add(f);
  }
  return [...defaults].sort();
}

function summarizeTransferredBytes(snap: RawPageTelemetrySnapshot): {
  jsBytes: number | null;
  wasmBytes: number | null;
  totalBytes: number | null;
} {
  if (!snap.nav && snap.resources.length === 0) {
    return { jsBytes: null, wasmBytes: null, totalBytes: null };
  }
  let jsBytes = 0;
  let wasmBytes = 0;
  let totalBytes = snap.nav?.transferBytes ?? 0;
  for (const r of snap.resources) {
    const sz = r.transferSize > 0 ? r.transferSize : r.encodedBodySize;
    totalBytes += sz;
    if (/\.wasm(?:$|\?)/i.test(r.name)) wasmBytes += sz;
    else if (r.initiatorType === 'script' || /\.(?:m?js)(?:$|\?)/i.test(r.name)) jsBytes += sz;
  }
  return { jsBytes, wasmBytes, totalBytes };
}

export function buildMetricsFromBenchPayload(opts: {
  readonly profile: AttributionFeatureProfile;
  readonly bench: BrowserSceneResultPayload;
  readonly snap: RawPageTelemetrySnapshot;
}): {
  readonly coldBoot: ColdBootPhaseMetrics;
  readonly firstUse: FirstUsePhaseMetrics;
  readonly steadyPlay: SteadyPlayPhaseMetrics;
  readonly residencyPoint: ResidencyPointMetrics;
  readonly evidence: TrialEvidence;
} {
  const { profile, bench, snap } = opts;
  const xfer = summarizeTransferredBytes(snap);
  const firstFrameMs = finiteOrNull(bench.firstFrameMs);
  const parseCompileMs =
    snap.nav?.domContentLoadedMs !== null &&
    snap.nav?.domContentLoadedMs !== undefined &&
    snap.nav?.responseEndMs !== null &&
    snap.nav?.responseEndMs !== undefined
      ? Math.max(
          0,
          Math.round((snap.nav.domContentLoadedMs - snap.nav.responseEndMs) * 1000) / 1000,
        )
      : null;

  const coldCutoffMs = firstFrameMs ?? 3000;
  const firstUseEndMs = coldCutoffMs + 1500;
  const coldLoafs = snap.probe.loafs.filter((l) => l.startMs <= coldCutoffMs);
  const firstUseLoafs = snap.probe.loafs.filter(
    (l) => l.startMs > coldCutoffMs && l.startMs <= firstUseEndMs,
  );
  const coldLongTasks = snap.probe.longTasks.filter((t) => t.startMs <= coldCutoffMs);

  const renderFrame = bench.threads['render.frame'];
  const renderInterval = bench.threads['render.interval'];
  const simTick = bench.threads['sim.tickMs'];
  const renderEncode = bench.passes['render.encode'];
  const primaryFrame = renderInterval ?? renderFrame;
  const loafHist = bench.threads['main.loaf'];

  const gpuPassesP50: Record<string, number> = {};
  const gpuPassesP95: Record<string, number> = {};
  if (!bench.isSoftwareAdapter) {
    for (const [k, v] of Object.entries(bench.passes)) {
      if (!k.startsWith('gpu.')) continue;
      gpuPassesP50[k] = v.p50;
      gpuPassesP95[k] = v.p95;
    }
  }

  let targetPassP50Ms: number | null = null;
  let targetPassP95Ms: number | null = null;
  if (!bench.isSoftwareAdapter) {
    for (const key of profile.expectedPassMetrics) {
      const hit = bench.passes[key];
      if (hit && hit.count > 0) {
        targetPassP50Ms = hit.p50;
        targetPassP95Ms = hit.p95;
        break;
      }
    }
  }

  const workers = new Set<string>();
  for (const key of Object.keys(bench.counts)) {
    const colon = key.indexOf(':');
    if (colon > 0) workers.add(key.slice(0, colon));
  }

  return {
    coldBoot: {
      transferredJsBytes: xfer.jsBytes,
      transferredWasmBytes: xfer.wasmBytes,
      totalTransferredBytes: xfer.totalBytes,
      parseCompileMs,
      workerReadinessMs: finiteOrNull(bench.counts['main:boot.workerReadyMs'] ?? null),
      firstFrameMs,
      firstMovementMs: snap.firstMovementMs,
      coldLoafMaxMs:
        coldLoafs.length > 0
          ? Math.max(...coldLoafs.map((l) => l.durationMs))
          : (loafHist?.max ?? null),
      coldLongTaskCount: coldLongTasks.length,
    },
    firstUse: {
      pipelineOrShaderStallMs:
        firstUseLoafs.length > 0 ? Math.max(...firstUseLoafs.map((l) => l.durationMs)) : null,
      firstUseLongestFrameMs: finiteOrNull(primaryFrame?.max),
      firstUseLoafCount: firstUseLoafs.length,
      firstUseRenderMaxMs: finiteOrNull(renderFrame?.max),
    },
    steadyPlay: {
      frameTimeP50Ms: finiteOrNull(primaryFrame?.p50),
      frameTimeP95Ms: finiteOrNull(primaryFrame?.p95),
      frameTimeP99Ms: finiteOrNull(primaryFrame?.p99),
      frameTimeMaxMs: finiteOrNull(primaryFrame?.max),
      longFrameCount: finiteOrNull(loafHist?.count ?? null),
      simTickP50Ms: finiteOrNull(simTick?.p50),
      simTickP95Ms: finiteOrNull(simTick?.p95),
      renderEncodeP50Ms: finiteOrNull(renderEncode?.p50),
      renderEncodeP95Ms: finiteOrNull(renderEncode?.p95),
      gpuSumP50Ms: bench.isSoftwareAdapter ? null : finiteOrNull(bench.gpuSumP50Ms),
      gpuSumP95Ms: bench.isSoftwareAdapter ? null : finiteOrNull(bench.gpuSumP95Ms),
      targetPassP50Ms,
      targetPassP95Ms,
      gpuPassesP50,
      gpuPassesP95,
    },
    residencyPoint: {
      workerWasmMemoryBytes: snap.uaMemoryBytes,
      workerWasmMemoryMethod: snap.uaMemoryBytes !== null ? 'ua-memory' : 'unavailable',
      jsHeapUsedBytes: snap.jsHeapUsedBytes,
      gpuMemoryEstBytes: finiteOrNull(bench.counts['render:mem.gpu.est']),
      gpuResourceCount: finiteOrNull(bench.counts['render:gpu.resources']),
      resourceCount: snap.resources.length,
    },
    evidence: {
      requestedFlags: [],
      effectiveFlags: [],
      observedPasses: Object.keys(bench.passes).sort(),
      observedCoalescedPasses: bench.coalescedGpuPasses ?? {},
      observedCounts: bench.counts,
      observedWorkers: [...workers].sort(),
    },
  };
}

export function createEmptyPhaseRecords(): {
  coldBoot: ColdBootPhaseMetrics;
  firstUse: FirstUsePhaseMetrics;
  steadyPlay: SteadyPlayPhaseMetrics;
  residencyPoint: ResidencyPointMetrics;
} {
  return {
    coldBoot: {
      transferredJsBytes: null,
      transferredWasmBytes: null,
      totalTransferredBytes: null,
      parseCompileMs: null,
      workerReadinessMs: null,
      firstFrameMs: null,
      firstMovementMs: null,
      coldLoafMaxMs: null,
      coldLongTaskCount: null,
    },
    firstUse: {
      pipelineOrShaderStallMs: null,
      firstUseLongestFrameMs: null,
      firstUseLoafCount: null,
      firstUseRenderMaxMs: null,
    },
    steadyPlay: {
      frameTimeP50Ms: null,
      frameTimeP95Ms: null,
      frameTimeP99Ms: null,
      frameTimeMaxMs: null,
      longFrameCount: null,
      simTickP50Ms: null,
      simTickP95Ms: null,
      renderEncodeP50Ms: null,
      renderEncodeP95Ms: null,
      gpuSumP50Ms: null,
      gpuSumP95Ms: null,
      targetPassP50Ms: null,
      targetPassP95Ms: null,
      gpuPassesP50: {},
      gpuPassesP95: {},
    },
    residencyPoint: {
      workerWasmMemoryBytes: null,
      workerWasmMemoryMethod: 'unavailable',
      jsHeapUsedBytes: null,
      gpuMemoryEstBytes: null,
      gpuResourceCount: null,
      resourceCount: null,
    },
  };
}
