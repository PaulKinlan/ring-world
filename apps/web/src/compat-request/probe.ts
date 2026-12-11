// web-compat-request (#4918, idea W10, design 50): asks the browser for a WebGPU
// compatibility-mode adapter and describes what came back. Compatibility mode is a
// slightly restricted WebGPU that runs on older graphics APIs (OpenGL ES 3.1, Direct3D 11);
// Chrome shipped it in Chrome 146. The game does not draw with it: this only finds out
// whether it exists on a machine where the normal request failed. The caller
// (`watch.ts`) decides when to ask; this never throws.

/**
 * An adapter with this feature can make a full ("core") WebGPU device. Chrome hands back a
 * core-capable adapter for a compatibility request whenever the hardware allows it, so a
 * machine is "compatibility only" when the adapter exists and this feature is missing.
 */
export const CORE_FEATURE = 'core-features-and-limits';

/** The limits compatibility mode lowers, plus the ones the renderer leans on. */
export const COMPAT_LIMITS = [
  'maxTextureDimension2D',
  'maxTextureArrayLayers',
  'maxBindGroups',
  'maxColorAttachments',
  'maxSampledTexturesPerShaderStage',
  'maxStorageBuffersPerShaderStage',
  'maxStorageBuffersInVertexStage',
  'maxStorageBuffersInFragmentStage',
  'maxStorageTexturesPerShaderStage',
  'maxStorageTexturesInVertexStage',
  'maxStorageTexturesInFragmentStage',
  'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize',
  'maxBufferSize',
  'maxInterStageShaderVariables',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
] as const;

const INFO_KEYS = ['vendor', 'architecture', 'device', 'description'] as const;
/** Driver strings can be long; telemetry keeps this many characters. */
const INFO_MAX = 120;

export interface CompatProbeResult {
  /** The browser returned an adapter for `featureLevel: 'compatibility'`. */
  readonly found: boolean;
  /** Found, and it cannot do full WebGPU: the machine a compatibility level would rescue. */
  readonly compatOnly: boolean;
  /** Found, and it could do full WebGPU after all (the first failure was something else). */
  readonly core: boolean;
  /** vendor, architecture, device, description. Empty when nothing was found. */
  readonly info: Readonly<Record<string, string>>;
  /** The adapter's value for each of `COMPAT_LIMITS` it reports. */
  readonly limits: Readonly<Record<string, number>>;
  /** The browser's words when the request itself failed. */
  readonly error?: string;
}

/** The part of `navigator.gpu` the probe uses. */
export interface CompatGpu {
  requestAdapter(options?: { featureLevel?: string }): Promise<unknown>;
}

const NOT_FOUND: CompatProbeResult = {
  found: false,
  compatOnly: false,
  core: false,
  info: {},
  limits: {},
};

interface AdapterLike {
  features?: { has?(name: string): boolean };
  limits?: Record<string, unknown>;
  info?: Record<string, unknown>;
}

function hasCore(adapter: AdapterLike): boolean {
  try {
    return adapter.features?.has?.(CORE_FEATURE) === true;
  } catch {
    return false;
  }
}

/**
 * Requests an adapter with `featureLevel: 'compatibility'`. Call it only after the normal
 * request has failed. Resolves with `found: false` when there is no WebGPU, no adapter, or
 * the request was refused.
 */
export async function probeCompatibility(
  gpu: CompatGpu | undefined = (globalThis as { navigator?: { gpu?: CompatGpu } }).navigator?.gpu,
): Promise<CompatProbeResult> {
  if (!gpu || typeof gpu.requestAdapter !== 'function') return NOT_FOUND;
  let adapter: AdapterLike | null | undefined;
  try {
    adapter = (await gpu.requestAdapter({ featureLevel: 'compatibility' })) as AdapterLike | null;
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, INFO_MAX);
    return { ...NOT_FOUND, error };
  }
  if (!adapter || typeof adapter !== 'object') return NOT_FOUND;
  const core = hasCore(adapter);
  const info: Record<string, string> = {};
  for (const k of INFO_KEYS) {
    const v = adapter.info?.[k];
    info[k] = typeof v === 'string' ? v.slice(0, INFO_MAX) : '';
  }
  const limits: Record<string, number> = {};
  for (const k of COMPAT_LIMITS) {
    const v = adapter.limits?.[k];
    if (typeof v === 'number' && Number.isFinite(v)) limits[k] = v;
  }
  return { found: true, compatOnly: !core, core, info, limits };
}
