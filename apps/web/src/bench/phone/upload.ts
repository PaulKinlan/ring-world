// Standardized `/_/perf-run` payload serialization & opt-in upload for `/bench/phone/` (#5449).
import type { PhoneAdapter, PhoneCanvas, PhoneReport } from './summary.ts';

export const PERF_RUN_ENDPOINT = '/_/perf-run';

export interface StandardizedPerfRunPayload {
  readonly v: number;
  readonly run: string;
  readonly source: 'phone';
  readonly deviceClass: 'phone';
  readonly build: string;
  readonly sceneId: string;
  readonly quality: PhoneReport['quality'];
  readonly address: string;
  readonly fpsP50: number;
  readonly avgFps: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly frameP99Ms: number;
  readonly worstMs: number;
  readonly over20Ratio: number;
  readonly coldBootMs: number | null;
  readonly gpuVendor: string;
  readonly gpuArch: string;
  readonly canvas: PhoneCanvas;
  readonly frames: number;
  readonly measuredS: number;
  readonly durationS: number;
  readonly timestamps: boolean;
  readonly features: readonly string[];
}

export interface PhoneUploadResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly skippedReason?:
    | 'telemetry-off'
    | 'endpoint-unavailable'
    | 'http-error'
    | 'network-error';
}

// Exact family names only: even a short driver string can contain a model or device ID.
const VENDORS = new Set(['amd', 'apple', 'arm', 'intel', 'nvidia', 'qualcomm', 'samsung']);
const ARCHITECTURES = new Set([
  'apple-gpu',
  'adreno-6xx',
  'adreno-7xx',
  'adreno-8xx',
  'bifrost',
  'valhall',
]);

/** Shared by the standardized upload and the parallel bench.phone event. */
export function phoneAdapterGroups(adapter: PhoneAdapter) {
  const vendor = adapter.vendor.trim().toLowerCase();
  const architecture = adapter.architecture.trim().toLowerCase();
  return {
    vendor: VENDORS.has(vendor) ? vendor : 'unknown',
    architecture: ARCHITECTURES.has(architecture) ? architecture : 'unknown',
  };
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function nonNeg(n: number): number {
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** Converts a `PhoneReport` into the standardized payload accepted by `POST /_/perf-run`. */
export function serializePhonePerfRun(
  report: PhoneReport,
  build = 'unknown',
): StandardizedPerfRunPayload {
  const cleanBuild = build.trim() || 'unknown';
  const frameP95Ms = nonNeg(report.p95);
  const { vendor, architecture } = phoneAdapterGroups(report.adapter);
  return {
    v: report.v,
    run: report.run,
    source: 'phone',
    deviceClass: 'phone',
    build: cleanBuild,
    sceneId: report.scene,
    quality: report.quality,
    address: report.address,
    fpsP50: nonNeg(report.fps),
    avgFps: nonNeg(report.avgFps),
    frameP50Ms: nonNeg(report.p50),
    frameP95Ms,
    frameP99Ms: frameP95Ms,
    worstMs: nonNeg(report.worst),
    over20Ratio: clamp01(report.over20),
    coldBootMs: report.firstFrameMs === null ? null : nonNeg(report.firstFrameMs),
    gpuVendor: vendor,
    gpuArch: architecture,
    canvas: { ...report.canvas },
    frames: nonNeg(report.frames),
    measuredS: nonNeg(report.measuredS),
    durationS: nonNeg(report.durationS),
    timestamps: Boolean(report.timestamps),
    features: [...report.features],
  };
}

/** Submits a `/bench/phone/` run to `/_/perf-run` strictly when `telemetryAllowed` is true. */
export async function submitPhonePerfRun(
  report: PhoneReport,
  opts: {
    readonly telemetryAllowed: boolean;
    readonly build?: string;
    readonly fetcher?: typeof fetch;
  },
): Promise<PhoneUploadResult> {
  if (!opts.telemetryAllowed) {
    return { ok: false, skippedReason: 'telemetry-off' };
  }
  const fetchFn = opts.fetcher ?? fetch;
  const payload = serializePhonePerfRun(report, opts.build);
  try {
    const res = await fetchFn(PERF_RUN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) return { ok: true, status: res.status };
    if (res.status === 404) {
      return { ok: false, status: 404, skippedReason: 'endpoint-unavailable' };
    }
    return { ok: false, status: res.status, skippedReason: 'http-error' };
  } catch {
    return { ok: false, skippedReason: 'network-error' };
  }
}
