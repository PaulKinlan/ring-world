// Read-only public `GET /_/benchmarks/summary` edge API (#5628, Design 69 §3.4 & Design 32).
// Returns strictly k-anonymized (k >= 5) community GPU-tier performance summaries with a closed
// vendor allowlist, anti-differencing query validation, edge caching, and per-IP rate limiting.
import type { Env } from '../env.ts';
import {
  executeAnalyticsSql,
  hasAnalyticsEngineConfig,
  MAX_AE_DATETIME_S,
  resolveDataset,
} from '../lib/analytics-sql.ts';
import { json, methodNotAllowed, parseRequestUrl } from '../lib/body.ts';
import { telemetryDb } from '../lib/d1.ts';
import { fnv1a64Hex, getEdgeCache, matchesEtag } from '../lib/edge-cache.ts';
import { hasControlChars } from '../lib/privacy.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';

export const BENCHMARKS_SUMMARY_ENDPOINT = '/_/benchmarks/summary';
export const MIN_ANONYMITY_K = 5;
export const MIN_AE_WINDOWS = 25;
export const MIN_AE_SAMPLES = 500;

export const CANONICAL_GPU_VENDORS = [
  'apple',
  'nvidia',
  'amd',
  'intel',
  'qualcomm',
  'arm',
  'google',
  'mesa',
  'other',
] as const;

export type CanonicalGpuVendor = (typeof CANONICAL_GPU_VENDORS)[number];
type CanonicalDeviceClass = 'phone' | 'tablet' | 'desktop' | 'unknown';
type CanonicalQuality = 'low' | 'medium' | 'high' | 'ultra' | 'unknown';
type BenchmarksSummaryWindowDays = 7 | 30 | 90;
type BenchmarksSummarySource = 'd1' | 'd1+ae' | 'empty';

interface CommunityTierSummary {
  readonly gpuVendor: CanonicalGpuVendor;
  readonly deviceClass: CanonicalDeviceClass;
  readonly quality: CanonicalQuality;
  readonly runs: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly over20Ratio: number;
  readonly coldBootP50Ms: number | null;
}

interface RumGpuTierSummary {
  readonly gpuVendor: CanonicalGpuVendor;
  readonly windows: number;
  readonly samples: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
}

export interface PublicBenchmarksSummaryResponse {
  readonly v: 1;
  readonly generatedAt: string;
  readonly windowDays: BenchmarksSummaryWindowDays;
  readonly minK: typeof MIN_ANONYMITY_K;
  readonly source: BenchmarksSummarySource;
  readonly communityTiers: readonly CommunityTierSummary[];
  readonly rumGpuTiers: readonly RumGpuTierSummary[];
  readonly suppressedBuckets: number;
}

export interface BenchmarksSummaryOptions {
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
  readonly fetchFn?: typeof fetch;
  readonly aeTimeoutMs?: number;
  readonly cache?: Cache | null;
}

const MIN_HISTS_SAMPLES = 100;
const DAY_MS = 86_400_000;
const MAX_PERF_RUN_SCAN = 10_000;
const DEFAULT_AE_SUMMARY_TIMEOUT_MS = 4_000;
const MAX_GPU_RAW_LEN = 128;
const PUBLIC_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=60';

const WINDOW_MAP: Readonly<Record<string, BenchmarksSummaryWindowDays>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const ALLOWED_DEVICE_CLASSES = new Set<CanonicalDeviceClass>([
  'phone',
  'tablet',
  'desktop',
  'unknown',
]);
const ALLOWED_QUALITIES = new Set<CanonicalQuality>(['low', 'medium', 'high', 'ultra', 'unknown']);

const UNSAFE_GPU_CHARS_RE = /[<>;@]|(?:javascript|data|https?):/i;

const VENDOR_PATTERNS: ReadonlyArray<readonly [CanonicalGpuVendor, RegExp]> = [
  ['apple', /(?:^|[^a-z0-9])apple(?:$|[^a-z0-9])/],
  ['nvidia', /(?:^|[^a-z0-9])(?:nvidia|geforce|quadro|rtx|gtx)(?:$|[^a-z0-9])/],
  ['amd', /(?:^|[^a-z0-9])(?:amd|radeon|ati)(?:$|[^a-z0-9])/],
  ['intel', /(?:^|[^a-z0-9])(?:intel|iris)(?:$|[^a-z0-9])/],
  ['qualcomm', /(?:^|[^a-z0-9])(?:qualcomm|adreno)(?:$|[^a-z0-9])/],
  ['arm', /(?:^|[^a-z0-9])(?:arm|mali|immortalis)(?:$|[^a-z0-9])/],
  ['mesa', /(?:^|[^a-z0-9])(?:mesa|llvmpipe|radv|lavapipe|anv)(?:$|[^a-z0-9])/],
  ['google', /(?:^|[^a-z0-9])(?:google|swiftshader)(?:$|[^a-z0-9])/],
];

const defaultIpLimiter = new RateLimiter(60, 1);

/** Maps any raw GPU vendor/adapter string into the closed 9-value allowlist (`other` fallback). */
export function canonicalizeGpuVendor(raw: unknown): CanonicalGpuVendor {
  if (typeof raw !== 'string') return 'other';
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_GPU_RAW_LEN ||
    hasControlChars(trimmed) ||
    UNSAFE_GPU_CHARS_RE.test(trimmed)
  ) {
    return 'other';
  }
  const lower = trimmed.toLowerCase();
  for (const [vendor, pattern] of VENDOR_PATTERNS) {
    if (pattern.test(lower)) return vendor;
  }
  return 'other';
}

function canonicalizeDeviceClass(raw: unknown): CanonicalDeviceClass {
  if (typeof raw !== 'string') return 'unknown';
  const norm = raw.trim().toLowerCase() as CanonicalDeviceClass;
  return ALLOWED_DEVICE_CLASSES.has(norm) ? norm : 'unknown';
}

function canonicalizeQuality(raw: unknown): CanonicalQuality {
  if (typeof raw !== 'string') return 'unknown';
  const norm = raw.trim().toLowerCase() as CanonicalQuality;
  return ALLOWED_QUALITIES.has(norm) ? norm : 'unknown';
}

function parseWindowDays(url: URL): BenchmarksSummaryWindowDays | null {
  let seenWindow = 0;
  let windowRaw: string | null = null;
  for (const [key, value] of url.searchParams.entries()) {
    if (key !== 'window') return null;
    seenWindow += 1;
    if (seenWindow > 1) return null;
    windowRaw = value;
  }
  if (seenWindow === 0) return 30;
  return windowRaw !== null && Object.hasOwn(WINDOW_MAP, windowRaw)
    ? (WINDOW_MAP[windowRaw] ?? null)
    : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function finiteNonNeg(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function fpsFromFrameMs(frameMs: number): number {
  if (!Number.isFinite(frameMs) || frameMs <= 0) return 0;
  return round1(Math.min(240, 1000 / frameMs));
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/no such table/i.test(msg)) return true;
  const cause =
    err instanceof Error && 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
  if (cause !== undefined) {
    const causeMsg = cause instanceof Error ? cause.message : String(cause ?? '');
    if (/no such table/i.test(causeMsg)) return true;
  }
  return false;
}

async function safeAll<T>(
  db: D1Database,
  sql: string,
  params: readonly (string | number)[] = [],
): Promise<T[]> {
  try {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const res = await stmt.all<T>();
    return Array.isArray(res.results) ? res.results : [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

interface PerfRunAggRow {
  gpu_vendor: unknown;
  device_class: unknown;
  quality: unknown;
  fps_p50: unknown;
  frame_p50_ms: unknown;
  frame_p95_ms: unknown;
  over20_ratio: unknown;
  cold_boot_ms: unknown;
}

interface PerfRunBucket {
  readonly gpuVendor: CanonicalGpuVendor;
  readonly deviceClass: CanonicalDeviceClass;
  readonly quality: CanonicalQuality;
  runs: number;
  readonly fpsP50: number[];
  readonly frameP50Ms: number[];
  readonly frameP95Ms: number[];
  readonly over20Ratio: number[];
  readonly coldBootMs: number[];
}

async function queryCommunityTiers(
  db: D1Database,
  sinceMs: number,
  nowMs: number,
): Promise<{ readonly tiers: CommunityTierSummary[]; readonly suppressed: number }> {
  // Selects strictly coarse aggregate metrics — NEVER id, payload_json, scene_id, gpu_arch, build, or received_at.
  const rows = await safeAll<PerfRunAggRow>(
    db,
    `SELECT gpu_vendor, device_class, quality,
            fps_p50, frame_p50_ms, frame_p95_ms, over20_ratio, cold_boot_ms
     FROM perf_runs
     WHERE received_at >= ? AND received_at <= ?
     ORDER BY received_at DESC
     LIMIT ${MAX_PERF_RUN_SCAN}`,
    [sinceMs, nowMs],
  );

  const buckets = new Map<string, PerfRunBucket>();
  for (const row of rows) {
    const fps = finiteNonNeg(row.fps_p50);
    const p50 = finiteNonNeg(row.frame_p50_ms);
    const p95 = finiteNonNeg(row.frame_p95_ms);
    const over20 = finiteNonNeg(row.over20_ratio);
    if (fps === null || p50 === null || p95 === null || over20 === null) continue;

    const gpuVendor = canonicalizeGpuVendor(row.gpu_vendor);
    const deviceClass = canonicalizeDeviceClass(row.device_class);
    const quality = canonicalizeQuality(row.quality);
    const key = `${gpuVendor}|${deviceClass}|${quality}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        gpuVendor,
        deviceClass,
        quality,
        runs: 0,
        fpsP50: [],
        frameP50Ms: [],
        frameP95Ms: [],
        over20Ratio: [],
        coldBootMs: [],
      };
      buckets.set(key, bucket);
    }
    bucket.runs += 1;
    bucket.fpsP50.push(fps);
    bucket.frameP50Ms.push(p50);
    bucket.frameP95Ms.push(p95);
    bucket.over20Ratio.push(Math.min(1, over20));
    const coldBoot = finiteNonNeg(row.cold_boot_ms);
    if (coldBoot !== null) bucket.coldBootMs.push(coldBoot);
  }

  const tiers: CommunityTierSummary[] = [];
  let suppressed = 0;
  for (const b of buckets.values()) {
    if (b.runs < MIN_ANONYMITY_K) {
      suppressed += 1;
      continue;
    }
    tiers.push({
      gpuVendor: b.gpuVendor,
      deviceClass: b.deviceClass,
      quality: b.quality,
      runs: b.runs,
      fpsP50: round1(median(b.fpsP50)),
      frameP50Ms: round1(median(b.frameP50Ms)),
      frameP95Ms: round1(median(b.frameP95Ms)),
      over20Ratio: round3(median(b.over20Ratio)),
      coldBootP50Ms: b.coldBootMs.length > 0 ? round1(median(b.coldBootMs)) : null,
    });
  }

  tiers.sort(
    (a, b) =>
      b.runs - a.runs ||
      a.gpuVendor.localeCompare(b.gpuVendor) ||
      a.deviceClass.localeCompare(b.deviceClass) ||
      a.quality.localeCompare(b.quality),
  );
  return { tiers, suppressed };
}

interface HistAggRow {
  gpu_vendor: unknown;
  windows: unknown;
  distinct_sessions: unknown;
  samples: unknown;
  frame_p50_ms: unknown;
  frame_p95_ms: unknown;
}

// SQL-side canonical GPU grouping ensures COUNT(DISTINCT session) is evaluated per canonical vendor
// inside SQLite so zero raw session IDs ever leave D1 and single-session multi-GPU floods fail k >= 5.
const HISTS_CANONICAL_GPU_SQL = `
  SELECT
    CASE
      WHEN gpu IS NULL OR length(gpu) > ${MAX_GPU_RAW_LEN}
        OR instr(gpu, '<') > 0 OR instr(gpu, '>') > 0 OR instr(gpu, '@') > 0 OR instr(gpu, ';') > 0
        OR instr(lower(gpu), 'javascript:') > 0 OR instr(lower(gpu), 'data:') > 0
        THEN 'other'
      WHEN lower(gpu) = 'apple' OR lower(gpu) LIKE 'apple %'
        OR (' ' || lower(gpu) || ' ') LIKE '% apple %'
        OR lower(gpu) LIKE '%(apple%' OR lower(gpu) LIKE '%/apple%' THEN 'apple'
      WHEN lower(gpu) LIKE '%nvidia%' OR lower(gpu) LIKE '%geforce%' OR lower(gpu) LIKE '%quadro%'
        OR (' ' || lower(gpu) || ' ') LIKE '% rtx %' OR (' ' || lower(gpu) || ' ') LIKE '% gtx %'
        THEN 'nvidia'
      WHEN (' ' || lower(gpu) || ' ') LIKE '% amd %' OR lower(gpu) LIKE 'amd %'
        OR lower(gpu) = 'amd' OR lower(gpu) LIKE '%radeon%' THEN 'amd'
      WHEN lower(gpu) LIKE '%intel%' OR lower(gpu) LIKE '%iris%' THEN 'intel'
      WHEN lower(gpu) LIKE '%qualcomm%' OR lower(gpu) LIKE '%adreno%' THEN 'qualcomm'
      WHEN lower(gpu) LIKE '%mali%' OR lower(gpu) LIKE '%immortalis%'
        OR (' ' || lower(gpu) || ' ') LIKE '% arm %' OR lower(gpu) = 'arm'
        OR lower(gpu) LIKE 'arm %' OR lower(gpu) LIKE '%(arm%' OR lower(gpu) LIKE '%/arm%'
        THEN 'arm'
      WHEN lower(gpu) LIKE '%mesa%' OR lower(gpu) LIKE '%llvmpipe%'
        OR lower(gpu) LIKE '%radv%' OR lower(gpu) LIKE '%lavapipe%' THEN 'mesa'
      WHEN lower(gpu) LIKE '%google%' OR lower(gpu) LIKE '%swiftshader%' THEN 'google'
      ELSE 'other'
    END AS gpu_vendor,
    COUNT(*) AS windows,
    COUNT(DISTINCT session) AS distinct_sessions,
    COALESCE(SUM(count), 0) AS samples,
    CASE
      WHEN COALESCE(SUM(count), 0) > 0 THEN SUM(p50 * count) / SUM(count)
      ELSE AVG(p50)
    END AS frame_p50_ms,
    CASE
      WHEN COALESCE(SUM(count), 0) > 0 THEN SUM(p95 * count) / SUM(count)
      ELSE AVG(p95)
    END AS frame_p95_ms
  FROM hists
  WHERE received_at >= ? AND received_at <= ?
    AND name IN ('render.interval', 'render.frame')
  GROUP BY gpu_vendor
`;

async function queryD1RumTiers(
  db: D1Database,
  sinceMs: number,
  nowMs: number,
): Promise<{ readonly tiers: RumGpuTierSummary[]; readonly suppressed: number }> {
  const rows = await safeAll<HistAggRow>(db, HISTS_CANONICAL_GPU_SQL, [sinceMs, nowMs]);
  const tiers: RumGpuTierSummary[] = [];
  let suppressed = 0;

  for (const row of rows) {
    const windows = Math.floor(finiteNonNeg(row.windows) ?? 0);
    const distinctSessions = Math.floor(finiteNonNeg(row.distinct_sessions) ?? 0);
    const samples = Math.floor(finiteNonNeg(row.samples) ?? 0);
    if (windows <= 0) continue;
    if (distinctSessions < MIN_ANONYMITY_K || samples < MIN_HISTS_SAMPLES) {
      suppressed += 1;
      continue;
    }
    const p50 = finiteNonNeg(row.frame_p50_ms);
    const p95 = finiteNonNeg(row.frame_p95_ms);
    if (p50 === null || p95 === null) {
      suppressed += 1;
      continue;
    }
    const gpuVendor = canonicalizeGpuVendor(row.gpu_vendor);
    tiers.push({
      gpuVendor,
      windows,
      samples,
      fpsP50: fpsFromFrameMs(p50),
      frameP50Ms: round1(p50),
      frameP95Ms: round1(p95),
    });
  }

  tiers.sort((a, b) => b.samples - a.samples || a.gpuVendor.localeCompare(b.gpuVendor));
  return { tiers, suppressed };
}

interface AeVendorAcc {
  windows: number;
  samples: number;
  weightedP50: number;
  weightedP95: number;
}

async function queryAnalyticsRumTiers(
  env: Env,
  sinceMs: number,
  nowMs: number,
  opts: BenchmarksSummaryOptions,
): Promise<{ readonly tiers: RumGpuTierSummary[]; readonly suppressed: number } | null> {
  if (!hasAnalyticsEngineConfig(env)) return null;
  const accountId = env.CF_ACCOUNT_ID?.trim() ?? '';
  const apiToken = env.AE_API_TOKEN?.trim() ?? '';
  if (!accountId || !apiToken) return null;

  try {
    const dataset = resolveDataset(env.AE_DATASET);
    const sinceS = Math.min(MAX_AE_DATETIME_S, Math.max(0, Math.floor(sinceMs / 1000)));
    const nowS = Math.min(MAX_AE_DATETIME_S, Math.max(sinceS, Math.ceil(nowMs / 1000)));

    // Groups strictly by blob5 (gpu) alone — NEVER selects or groups by build (blob4) or ring (blob6).
    const sql = [
      'SELECT blob5 AS gpu, sum(_sample_interval) AS windows, sum(double5 * _sample_interval) AS samples,',
      '  sum(double1 * double5 * _sample_interval) / if(sum(double5 * _sample_interval) > 1, sum(double5 * _sample_interval), 1) AS p50,',
      '  sum(double2 * double5 * _sample_interval) / if(sum(double5 * _sample_interval) > 1, sum(double5 * _sample_interval), 1) AS p95',
      `FROM ${dataset}`,
      `WHERE blob1 = 'hist' AND blob2 IN ('render.interval', 'render.frame') AND timestamp >= toDateTime(${sinceS}) AND timestamp <= toDateTime(${nowS})`,
      'GROUP BY gpu ORDER BY samples DESC LIMIT 200 FORMAT JSON',
    ].join('\n');

    const rows = await executeAnalyticsSql(
      {
        accountId,
        apiToken,
        dataset,
        timeoutMs: opts.aeTimeoutMs ?? DEFAULT_AE_SUMMARY_TIMEOUT_MS,
      },
      sql,
      opts.fetchFn,
    );

    const byVendor = new Map<CanonicalGpuVendor, AeVendorAcc>();
    for (const row of rows) {
      const windows = finiteNonNeg(Object.hasOwn(row, 'windows') ? row.windows : undefined);
      const samples = finiteNonNeg(Object.hasOwn(row, 'samples') ? row.samples : undefined);
      const p50 = finiteNonNeg(Object.hasOwn(row, 'p50') ? row.p50 : undefined);
      const p95 = finiteNonNeg(Object.hasOwn(row, 'p95') ? row.p95 : undefined);
      if (windows === null || samples === null || p50 === null || p95 === null || windows <= 0) {
        continue;
      }
      const gpuVendor = canonicalizeGpuVendor(Object.hasOwn(row, 'gpu') ? row.gpu : undefined);
      const acc = byVendor.get(gpuVendor) ?? {
        windows: 0,
        samples: 0,
        weightedP50: 0,
        weightedP95: 0,
      };
      acc.windows += windows;
      acc.samples += samples;
      acc.weightedP50 += p50 * samples;
      acc.weightedP95 += p95 * samples;
      byVendor.set(gpuVendor, acc);
    }

    const tiers: RumGpuTierSummary[] = [];
    let suppressed = 0;
    for (const [gpuVendor, acc] of byVendor.entries()) {
      const windows = Math.round(acc.windows);
      const samples = Math.round(acc.samples);
      if (windows < MIN_AE_WINDOWS || samples < MIN_AE_SAMPLES) {
        suppressed += 1;
        continue;
      }
      const p50 = acc.samples > 0 ? acc.weightedP50 / acc.samples : 0;
      const p95 = acc.samples > 0 ? acc.weightedP95 / acc.samples : 0;
      tiers.push({
        gpuVendor,
        windows,
        samples,
        fpsP50: fpsFromFrameMs(p50),
        frameP50Ms: round1(p50),
        frameP95Ms: round1(p95),
      });
    }

    tiers.sort((a, b) => b.samples - a.samples || a.gpuVendor.localeCompare(b.gpuVendor));
    return { tiers, suppressed };
  } catch {
    return null;
  }
}

/** Handles read-only `GET`/`HEAD /_/benchmarks/summary` with strict k >= 5 anonymity and rate limiting. */
export async function handleBenchmarksSummary(
  request: Request,
  env: Env,
  opts: BenchmarksSummaryOptions = {},
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }

  const url = parseRequestUrl(request);
  if (!url) return json({ error: 'invalid request url' }, 400);

  const windowDays = parseWindowDays(url);
  if (windowDays === null) {
    return json({ error: 'invalid query parameters: only ?window=7d|30d|90d is supported' }, 400);
  }

  const rawNow = (opts.now ?? Date.now)();
  const nowMs = Number.isFinite(rawNow) && rawNow >= 0 ? rawNow : Date.now();
  const ipKey = clientIpRateKey(request);
  const rl = await checkDualRateLimit({
    ipMemory: tokenBucketQuota(opts.ipLimiter ?? defaultIpLimiter, ipKey, nowMs),
    ipBinding: { binding: env.RL_TELEMETRY_IP, key: `bench-summary:ip:${ipKey}` },
  });
  if (!rl.allowed) return json({ error: 'rate limited' }, 429);

  const cache = opts.cache === undefined ? getEdgeCache() : opts.cache;
  const cacheUrl = new URL(BENCHMARKS_SUMMARY_ENDPOINT, url.origin);
  cacheUrl.searchParams.set('window', `${windowDays}d`);
  const cacheKey = cache ? new Request(cacheUrl.href, { method: 'GET' }) : null;
  if (cache && cacheKey) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const hitEtag = hit.headers.get('ETag');
        if (hitEtag && matchesEtag(request.headers.get('If-None-Match'), hitEtag)) {
          void hit.body?.cancel().catch(() => {});
          return new Response(null, {
            status: 304,
            headers: {
              'Cache-Control': hit.headers.get('Cache-Control') ?? PUBLIC_CACHE_CONTROL,
              ETag: hitEtag,
              'X-Content-Type-Options': 'nosniff',
              'Cross-Origin-Resource-Policy': 'same-origin',
            },
          });
        }
        if (request.method === 'HEAD') {
          void hit.body?.cancel().catch(() => {});
          return new Response(null, { status: 200, headers: hit.headers });
        }
        return hit;
      }
    } catch {
      // Edge cache lookup failures must never block fresh summary generation.
    }
  }

  const sinceMs = Math.max(0, nowMs - windowDays * DAY_MS);
  const db = telemetryDb(env);
  const communityPromise = db
    ? queryCommunityTiers(db, sinceMs, nowMs)
    : Promise.resolve({ tiers: [] as CommunityTierSummary[], suppressed: 0 });

  const aePromise = hasAnalyticsEngineConfig(env)
    ? queryAnalyticsRumTiers(env, sinceMs, nowMs, opts)
    : Promise.resolve(null);

  const [community, aeResult] = await Promise.all([communityPromise, aePromise]);

  let rum: { readonly tiers: RumGpuTierSummary[]; readonly suppressed: number };
  let source: BenchmarksSummarySource;
  if (aeResult !== null) {
    rum = aeResult;
    source = 'd1+ae';
  } else if (db) {
    rum = await queryD1RumTiers(db, sinceMs, nowMs);
    source = 'd1';
  } else {
    rum = { tiers: [], suppressed: 0 };
    source = 'empty';
  }

  const payload: PublicBenchmarksSummaryResponse = {
    v: 1,
    generatedAt: new Date(nowMs).toISOString(),
    windowDays,
    minK: MIN_ANONYMITY_K,
    source,
    communityTiers: community.tiers,
    rumGpuTiers: rum.tiers,
    suppressedBuckets: community.suppressed + rum.suppressed,
  };

  const etag = `W/"bs-${fnv1a64Hex(
    JSON.stringify({
      v: payload.v,
      windowDays: payload.windowDays,
      minK: payload.minK,
      source: payload.source,
      communityTiers: payload.communityTiers,
      rumGpuTiers: payload.rumGpuTiers,
      suppressedBuckets: payload.suppressedBuckets,
    }),
  )}"`;
  const baseHeaders = {
    'Cache-Control': PUBLIC_CACHE_CONTROL,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  const bodyJson = JSON.stringify(payload);
  const fullHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    ...baseHeaders,
  };
  const isNotModified = matchesEtag(request.headers.get('If-None-Match'), etag);
  const isHead = request.method === 'HEAD';
  if (isNotModified || isHead) {
    if (cache && cacheKey) {
      try {
        await cache.put(cacheKey, new Response(bodyJson, { status: 200, headers: fullHeaders }));
      } catch {
        // Ignore cache write errors in quota-constrained or test environments.
      }
    }
    if (isNotModified) {
      return new Response(null, { status: 304, headers: baseHeaders });
    }
    return new Response(null, { status: 200, headers: fullHeaders });
  }
  const res200 = new Response(bodyJson, { status: 200, headers: fullHeaders });
  if (cache && cacheKey) {
    try {
      await cache.put(cacheKey, res200.clone());
    } catch {
      // Ignore cache write errors in quota-constrained or test environments.
    }
  }
  return res200;
}
