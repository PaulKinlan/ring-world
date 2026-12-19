// Shared device capability, backing/internal size, WebGPU adapter limit, and `perf.device`
// telemetry helpers for `?flags=perf-profiler`, bare-`/` Options export, and first-frame obs (#4575).
import type { Quality } from '@arcward/core';
import { gpuVendorGroup } from '@arcward/obs';

export const PERF_DEVICE_EVENT = 'perf.device';

export const RECORDED_ADAPTER_LIMIT_KEYS = [
  'maxTextureDimension2D',
  'maxTextureArrayLayers',
  'maxBindGroups',
  'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
] as const;

export type PerfAdapterLimitKey = (typeof RECORDED_ADAPTER_LIMIT_KEYS)[number];
export type PerfAdapterLimits = Record<PerfAdapterLimitKey, number | null>;

export interface PerfRenderSize {
  readonly width: number;
  readonly height: number;
  readonly capPixels: boolean;
}

export interface PerfAdapterSummary {
  readonly vendor: string;
  readonly architecture: string;
  readonly description: string;
  readonly device?: string;
  readonly limits: PerfAdapterLimits;
}

export interface PerfDeviceInfo {
  readonly quality: Quality;
  readonly tier: 'laptop' | 'hero';
  readonly backingSize: {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
  };
  readonly internalSize: PerfRenderSize | null;
  readonly hardwareConcurrency: number | null;
  readonly deviceMemory: number | null;
  readonly adapter: PerfAdapterSummary;
}

export interface LiveAppDeviceState {
  adapter?: PerfAdapterSummary;
  renderSize?: PerfRenderSize;
  features?: readonly string[];
  isFallbackAdapter?: boolean;
  hasShaderF16?: boolean;
  hasTimestampQuery?: boolean;
}

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|softpipe|basic render driver|microsoft basic|software/i;

const liveDeviceByApp = new WeakMap<object, LiveAppDeviceState>();

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function emptyLimits(): PerfAdapterLimits {
  return {
    maxTextureDimension2D: null,
    maxTextureArrayLayers: null,
    maxBindGroups: null,
    maxUniformBufferBindingSize: null,
    maxStorageBufferBindingSize: null,
    maxBufferSize: null,
    maxComputeWorkgroupStorageSize: null,
    maxComputeInvocationsPerWorkgroup: null,
  };
}

function toPosIntOrNull(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  }
  return null;
}

/** Only legacy events carry a full adapter. Never shadow local ready data with a group. */
export function recordPerfGpuEvent(state: LiveAppDeviceState, data: unknown): void {
  if (ownProp(data, 'vendorGroup') === undefined) state.adapter = parsePerfAdapterSummary(data);
  const features = ownProp(data, 'features');
  if (typeof features === 'string') {
    const list = features
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    state.features = list;
    state.hasShaderF16 = list.includes('shader-f16');
    if (list.includes('timestamp-query')) state.hasTimestampQuery = true;
  }
  const timestamps = ownProp(data, 'timestamps');
  if (typeof timestamps === 'boolean') state.hasTimestampQuery = timestamps;
  const fallback = ownProp(data, 'isFallbackAdapter');
  if (typeof fallback === 'boolean') state.isFallbackAdapter = fallback;
}

/** Parses WebGPU adapter metadata + `device.limits` from `render.on('ready')` or `gpu` obs events. */
export function parsePerfAdapterSummary(raw: unknown): PerfAdapterSummary {
  const limits = emptyLimits();
  for (const key of RECORDED_ADAPTER_LIMIT_KEYS) {
    limits[key] = toPosIntOrNull(ownProp(raw, key));
  }
  const vendorRaw = ownProp(raw, 'vendor');
  const archRaw = ownProp(raw, 'architecture');
  const descRaw = ownProp(raw, 'description');
  const devRaw = ownProp(raw, 'device');
  const device = typeof devRaw === 'string' && devRaw.length > 0 ? devRaw : undefined;
  return {
    vendor: typeof vendorRaw === 'string' ? vendorRaw : '',
    architecture: typeof archRaw === 'string' ? archRaw : '',
    description: typeof descRaw === 'string' ? descRaw : '',
    ...(device ? { device } : {}),
    limits,
  };
}

function readNavSpecNumber(
  nav: unknown,
  key: 'hardwareConcurrency' | 'deviceMemory',
): number | null {
  if (!nav || typeof nav !== 'object' || Array.isArray(nav)) return null;
  let raw: unknown;
  try {
    // WebIDL attributes on `Navigator` live on `Navigator.prototype`, not as own properties.
    raw = (nav as Record<string, unknown>)[key];
  } catch {
    return null;
  }
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
}

/** Reads `navigator.hardwareConcurrency` and non-standard `navigator.deviceMemory` safely. */
export function readNavigatorDeviceSpecs(nav: unknown = globalThis.navigator): {
  hardwareConcurrency: number | null;
  deviceMemory: number | null;
} {
  const coresRaw = readNavSpecNumber(nav, 'hardwareConcurrency');
  const memRaw = readNavSpecNumber(nav, 'deviceMemory');
  const hardwareConcurrency = coresRaw !== null ? Math.round(coresRaw) : null;
  const deviceMemory = memRaw;
  return { hardwareConcurrency, deviceMemory };
}

/** Returns true when adapter metadata or an explicit flag indicates a software fallback GPU. */
export function isFallbackAdapterSummary(
  adapter: Pick<PerfAdapterSummary, 'vendor' | 'architecture' | 'description'> | null | undefined,
  explicit?: boolean,
): boolean {
  if (typeof explicit === 'boolean') return explicit;
  if (!adapter) return false;
  const text = `${adapter.vendor} ${adapter.architecture} ${adapter.description}`;
  return SOFTWARE_ADAPTER_RE.test(text);
}

/** Records the render worker's `ready` adapter info, limits & features for a running `App`. */
export function recordAppRenderReady(
  app: object | null | undefined,
  adapter: unknown,
  features?: readonly string[],
): void {
  if (!app || typeof app !== 'object') return;
  const prev = liveDeviceByApp.get(app) ?? {};
  prev.adapter = parsePerfAdapterSummary(adapter);
  if (Array.isArray(features)) {
    const clean = features.filter((f): f is string => typeof f === 'string' && f.length > 0);
    prev.features = clean;
    prev.hasShaderF16 = clean.includes('shader-f16');
    prev.hasTimestampQuery = clean.includes('timestamp-query');
  }
  liveDeviceByApp.set(app, prev);
}

/** Records `render.adapter` capability flags (`isFallbackAdapter`, `hasShaderF16`, `hasTimestampQuery`). */
export function recordAppRenderAdapterFlags(app: object | null | undefined, data: unknown): void {
  if (!app || typeof app !== 'object') return;
  const isFallback = ownProp<unknown>(data, 'isFallbackAdapter');
  const hasF16 = ownProp<unknown>(data, 'hasShaderF16');
  const hasTs = ownProp<unknown>(data, 'hasTimestampQuery');
  const prev = liveDeviceByApp.get(app) ?? {};
  if (typeof isFallback === 'boolean') prev.isFallbackAdapter = isFallback;
  if (typeof hasF16 === 'boolean') prev.hasShaderF16 = hasF16;
  if (typeof hasTs === 'boolean') prev.hasTimestampQuery = hasTs;
  liveDeviceByApp.set(app, prev);
}

/** Records the latest `render.size` event emitted by `Renderer` for a running `App`. */
export function recordAppRenderSize(app: object | null | undefined, data: unknown): void {
  if (!app || typeof app !== 'object') return;
  const iw = toPosIntOrNull(ownProp(data, 'iw'));
  const ih = toPosIntOrNull(ownProp(data, 'ih'));
  if (iw === null || iw <= 0 || ih === null || ih <= 0) return;
  const cap = ownProp(data, 'cap') !== false;
  const prev = liveDeviceByApp.get(app) ?? {};
  prev.renderSize = { width: iw, height: ih, capPixels: cap };
  liveDeviceByApp.set(app, prev);
}

export function getRecordedAppDeviceState(
  app: object | null | undefined,
): LiveAppDeviceState | undefined {
  if (!app || typeof app !== 'object') return undefined;
  return liveDeviceByApp.get(app);
}

export interface AppDeviceLike {
  readonly quality?: Quality;
  readonly backingSize?: {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
  };
}

/** Builds a normalized `PerfDeviceInfo` snapshot for `app` plus optional `obs` overrides. */
export function buildPerfDeviceInfo(
  app: AppDeviceLike | null | undefined,
  overrides?: LiveAppDeviceState,
  nav: unknown = globalThis.navigator,
): PerfDeviceInfo {
  const recorded = getRecordedAppDeviceState(app as object | undefined);
  const backing = app?.backingSize;
  const quality: Quality = app?.quality ?? 'high';
  const tier = quality === 'low' ? 'laptop' : 'hero';
  const width =
    backing && Number.isFinite(backing.width) && backing.width > 0 ? Math.round(backing.width) : 0;
  const height =
    backing && Number.isFinite(backing.height) && backing.height > 0
      ? Math.round(backing.height)
      : 0;
  const dpr = backing && Number.isFinite(backing.dpr) && backing.dpr > 0 ? backing.dpr : 1;
  const navSpecs = readNavigatorDeviceSpecs(nav);
  return {
    quality,
    tier,
    backingSize: { width, height, dpr },
    internalSize: overrides?.renderSize ?? recorded?.renderSize ?? null,
    hardwareConcurrency: navSpecs.hardwareConcurrency,
    deviceMemory: navSpecs.deviceMemory,
    adapter: overrides?.adapter ?? recorded?.adapter ?? parsePerfAdapterSummary(null),
  };
}

/** Formats flat primitive telemetry fields for `obs.event('perf.device', ...)`. */
export function formatPerfDeviceEventFields(info: PerfDeviceInfo): Record<string, unknown> {
  const vendor = gpuVendorGroup(info.adapter.vendor);
  const fields: Record<string, unknown> = {
    quality: info.quality,
    tier: info.tier,
    bw: info.backingSize.width,
    bh: info.backingSize.height,
    dpr: Math.round(info.backingSize.dpr * 100) / 100,
    cores: info.hardwareConcurrency ?? 0,
    gpu: vendor,
    vendor,
  };
  if (info.deviceMemory !== null) fields.memGb = info.deviceMemory;
  if (info.internalSize) {
    fields.iw = info.internalSize.width;
    fields.ih = info.internalSize.height;
    fields.cap = info.internalSize.capPixels;
  }
  const lim = info.adapter.limits;
  if (lim.maxTextureDimension2D !== null) fields.maxTex2d = lim.maxTextureDimension2D;
  if (lim.maxBufferSize !== null) {
    fields.maxBufMb = Math.round(lim.maxBufferSize / (1024 * 1024));
  }
  if (lim.maxStorageBufferBindingSize !== null) {
    fields.maxStorageMb = Math.round(lim.maxStorageBufferBindingSize / (1024 * 1024));
  }
  if (lim.maxUniformBufferBindingSize !== null) {
    fields.maxUniformKb = Math.round(lim.maxUniformBufferBindingSize / 1024);
  }
  if (lim.maxComputeWorkgroupStorageSize !== null) {
    fields.maxWgBytes = lim.maxComputeWorkgroupStorageSize;
  }
  if (lim.maxComputeInvocationsPerWorkgroup !== null) {
    fields.maxWgInvoc = lim.maxComputeInvocationsPerWorkgroup;
  }
  return fields;
}
