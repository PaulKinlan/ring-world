// `/_/perf-run` ingestion endpoint for `/bench/phone/` and synthetic benchmark summaries (#5448).
import type { Env } from '../env.ts';
import { hasOptedOut } from '../headers.ts';
import { json, methodNotAllowed, noContent, readLimited, TooLarge } from '../lib/body.ts';
import { telemetryDb } from '../lib/d1.ts';
import { hasControlChars, scrubAddress, scrubFreeText, scrubJsonValue } from '../lib/privacy.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';

export const PERF_RUN_ENDPOINT = '/_/perf-run';
export const MAX_PERF_RUN_BYTES = 64 * 1024;

const ACCEPTED_TYPES = new Set(['', 'application/json', 'text/plain']);
const ALLOWED_SOURCES = new Set(['phone', 'synthetic']);
const ALLOWED_DEVICE_CLASSES = new Set(['phone', 'tablet', 'desktop', 'unknown']);
const ALLOWED_QUALITIES = new Set(['low', 'medium', 'high', 'ultra']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const idLimiter = new RateLimiter(10, 0.2);
const ipLimiter = new RateLimiter(60, 1);

interface PerfRunHandlerOptions {
  readonly idLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
}

interface ParsedPerfRun {
  readonly build: string;
  readonly source: 'phone' | 'synthetic';
  readonly deviceClass: string;
  readonly gpuVendor: string;
  readonly gpuArch: string;
  readonly sceneId: string;
  readonly quality: string;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly frameP99Ms: number;
  readonly worstMs: number;
  readonly over20Ratio: number;
  readonly coldBootMs: number | null;
  readonly sanitizedPayload: Record<string, unknown>;
}

function hasForbiddenKeys(value: unknown, depth = 0): boolean {
  if (depth > 16 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeys(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeys(Object.getOwnPropertyDescriptor(record, key)?.value, depth + 1)) {
      return true;
    }
  }
  return false;
}

function readBoundedString(
  raw: unknown,
  label: string,
  maxLen: number,
  fallback?: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined) {
    return fallback !== undefined
      ? { ok: true, value: fallback }
      : { ok: false, error: `${label}: required string` };
  }
  if (typeof raw !== 'string') return { ok: false, error: `${label}: must be a string` };
  const trimmed = raw.trim();
  if (!trimmed) {
    return fallback !== undefined
      ? { ok: true, value: fallback }
      : { ok: false, error: `${label}: must be non-empty` };
  }
  if (trimmed.length > maxLen || hasControlChars(trimmed)) {
    return { ok: false, error: `${label}: invalid length or control characters` };
  }
  return { ok: true, value: trimmed };
}

function readFiniteNonNeg(
  raw: unknown,
  label: string,
  max = 3_600_000,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > max) {
    return { ok: false, error: `${label}: expected finite number in 0..${max}` };
  }
  return { ok: true, value: raw };
}

async function parsePerfRunPayload(
  data: unknown,
): Promise<{ ok: true; value: ParsedPerfRun } | { ok: false; error: string }> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'payload must be a JSON object' };
  }
  if (hasForbiddenKeys(data)) {
    return { ok: false, error: 'forbidden object key' };
  }
  const obj = data as Record<string, unknown>;

  const rawSource = obj.source === undefined ? 'phone' : obj.source;
  if (typeof rawSource !== 'string' || !ALLOWED_SOURCES.has(rawSource)) {
    return { ok: false, error: 'source: expected "phone" or "synthetic"' };
  }
  const source = rawSource as 'phone' | 'synthetic';

  const rawDeviceClass =
    obj.deviceClass ?? obj.device_class ?? (source === 'phone' ? 'phone' : 'unknown');
  if (typeof rawDeviceClass !== 'string' || !ALLOWED_DEVICE_CLASSES.has(rawDeviceClass)) {
    return { ok: false, error: 'deviceClass: invalid value' };
  }

  const rawQuality = obj.quality ?? 'low';
  if (typeof rawQuality !== 'string' || !ALLOWED_QUALITIES.has(rawQuality)) {
    return { ok: false, error: 'quality: invalid value' };
  }

  const build = readBoundedString(obj.build, 'build', 128, 'unknown');
  if (!build.ok) return build;

  const scene = readBoundedString(obj.sceneId ?? obj.scene_id ?? obj.scene, 'scene', 128);
  if (!scene.ok) return scene;

  const adapter =
    obj.adapter && typeof obj.adapter === 'object' && !Array.isArray(obj.adapter)
      ? (obj.adapter as Record<string, unknown>)
      : undefined;
  const vendor = readBoundedString(
    obj.gpuVendor ?? obj.gpu_vendor ?? adapter?.vendor,
    'gpuVendor',
    128,
    'unknown',
  );
  if (!vendor.ok) return vendor;
  const arch = readBoundedString(
    obj.gpuArch ?? obj.gpu_arch ?? adapter?.architecture,
    'gpuArch',
    128,
    'unknown',
  );
  if (!arch.ok) return arch;

  const fpsP50 = readFiniteNonNeg(obj.fpsP50 ?? obj.fps_p50 ?? obj.fps, 'fpsP50', 1000);
  if (!fpsP50.ok) return fpsP50;
  const frameP50 = readFiniteNonNeg(obj.frameP50Ms ?? obj.frame_p50_ms ?? obj.p50, 'frameP50Ms');
  if (!frameP50.ok) return frameP50;
  const frameP95 = readFiniteNonNeg(obj.frameP95Ms ?? obj.frame_p95_ms ?? obj.p95, 'frameP95Ms');
  if (!frameP95.ok) return frameP95;
  const rawP99 = obj.frameP99Ms ?? obj.frame_p99_ms ?? obj.p99 ?? frameP95.value;
  const frameP99 = readFiniteNonNeg(rawP99, 'frameP99Ms');
  if (!frameP99.ok) return frameP99;
  const worst = readFiniteNonNeg(
    obj.worstMs ?? obj.worst_ms ?? obj.worst ?? frameP99.value,
    'worstMs',
  );
  if (!worst.ok) return worst;
  const over20 = readFiniteNonNeg(
    obj.over20Ratio ?? obj.over20_ratio ?? obj.over20 ?? 0,
    'over20Ratio',
    1,
  );
  if (!over20.ok) return over20;

  const rawBoot = obj.coldBootMs ?? obj.cold_boot_ms ?? obj.firstFrameMs;
  let coldBootMs: number | null = null;
  if (rawBoot !== undefined && rawBoot !== null) {
    const bootCheck = readFiniteNonNeg(rawBoot, 'coldBootMs');
    if (!bootCheck.ok) return bootCheck;
    coldBootMs = bootCheck.value;
  }

  const scrubbed = (await scrubJsonValue(obj)) as Record<string, unknown>;
  if (typeof scrubbed.address === 'string') {
    scrubbed.address = await scrubAddress(scrubbed.address);
  }
  const [cleanBuild, gpuVendor, gpuArch, sceneId] = await Promise.all([
    scrubFreeText(build.value, 128),
    scrubFreeText(vendor.value, 128),
    scrubFreeText(arch.value, 128),
    scrubFreeText(scene.value, 128),
  ]);

  return {
    ok: true,
    value: {
      build: cleanBuild,
      source,
      deviceClass: rawDeviceClass,
      gpuVendor,
      gpuArch,
      sceneId,
      quality: rawQuality,
      fpsP50: fpsP50.value,
      frameP50Ms: frameP50.value,
      frameP95Ms: frameP95.value,
      frameP99Ms: frameP99.value,
      worstMs: worst.value,
      over20Ratio: over20.value,
      coldBootMs,
      sanitizedPayload: scrubbed,
    },
  };
}

/** Handles `POST /_/perf-run` device and synthetic benchmark ingestion. */
export async function handlePerfRun(
  request: Request,
  env: Env,
  opts: PerfRunHandlerOptions = {},
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (hasOptedOut(request)) return noContent();

  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ACCEPTED_TYPES.has(ct)) {
    return json({ error: 'unsupported content type' }, 415);
  }

  let text: string;
  try {
    text = await readLimited(request, MAX_PERF_RUN_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) return json({ error: 'payload exceeds 64 KiB' }, 413);
    return json({ error: 'invalid body' }, 400);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return json({ error: 'body is not JSON' }, 400);
  }

  const parsed = await parsePerfRunPayload(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const now = (opts.now ?? Date.now)();
  const run = parsed.value;
  const rlIdentity = `perf-run:${run.build}:${run.sceneId}`;
  const ipKey = clientIpRateKey(request);
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(opts.idLimiter ?? idLimiter, rlIdentity, now),
    ipMemory: tokenBucketQuota(opts.ipLimiter ?? ipLimiter, ipKey, now),
    identityBinding: { binding: env.RL_TELEMETRY_ID, key: `perf-run:id:${rlIdentity}` },
    ipBinding: { binding: env.RL_TELEMETRY_IP, key: `perf-run:ip:${ipKey}` },
  });
  if (!rl.allowed) return json({ error: 'rate limited' }, 429);

  const id = crypto.randomUUID();
  const payloadJson = JSON.stringify(run.sanitizedPayload);
  await telemetryDb(env)
    .prepare(
      'INSERT INTO perf_runs (id, received_at, build, source, device_class, gpu_vendor, gpu_arch, scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms, worst_ms, over20_ratio, cold_boot_ms, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      id,
      now,
      run.build,
      run.source,
      run.deviceClass,
      run.gpuVendor,
      run.gpuArch,
      run.sceneId,
      run.quality,
      run.fpsP50,
      run.frameP50Ms,
      run.frameP95Ms,
      run.frameP99Ms,
      run.worstMs,
      run.over20Ratio,
      run.coldBootMs,
      payloadJson,
    )
    .run();

  return json({ ok: true, id, build: run.build, received_at: now }, 201);
}
