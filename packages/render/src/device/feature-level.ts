// render-compat-device-limits (#7357, idea W10, design 50, decision
// 2026-12-20-build-a-compatibility-level): which WebGPU feature level the device is made
// at, and the vertex-stage storage limits to ask for on a compatibility device.
//
// A compatibility-mode device starts with `maxStorageBuffersInVertexStage` and
// `maxStorageTexturesInVertexStage` at 0, which broke 43 of the 88 default-on passes in the
// audit (docs/perf/2026-12-compat-audit.md). Asking for more, up to what the adapter
// offers, fixes most of them. Where the adapter offers too few, the pass cannot run and the
// compatibility quality level (`render-compat-level`) leaves it out.
//
// Pure functions and data only: no WebGPU calls, so Node tests cover all of it.

/** `core`: full WebGPU (today's behaviour). `compatibility`: WebGPU compatibility mode. */
export type FeatureLevel = 'core' | 'compatibility';

/** A device with this feature is a full WebGPU device, whatever level it was asked for at. */
export const CORE_FEATURES_AND_LIMITS = 'core-features-and-limits';

/** What one pass binds in its vertex shaders. Absent counts are 0. */
export interface VertexStorageNeed {
  readonly buffers?: number;
  readonly textures?: number;
}

/** A pass, named by its folder (`src/<id>/pass.ts`), with or without its own counts. */
export type PassStorageRef = string | { readonly id: string; readonly need?: VertexStorageNeed };

/**
 * The vertex-stage storage bindings of each pass that has any, as the compatibility audit
 * measured them on 2026-12-20 over all 139 pass folders with the default compatibility
 * limits (log `docs/log/2026-12-20-render-compat-device-limits.md`; the first audit,
 * `docs/perf/2026-12-compat-audit.md`, had 43 on 2026-12-11). No pass bound a storage
 * texture in its vertex stage. A pass not listed needs none, as far as the audit could see:
 * 56 flag-only passes never came up in it and are not measured. To refresh: run
 * `auditCompatibility` with the default limits and read the errors that name
 * `maxStorageBuffersInVertexStage` or `maxStorageTexturesInVertexStage`; each gives the
 * pass's count.
 */
export const PASS_VERTEX_STORAGE: Readonly<Record<string, VertexStorageNeed>> = Object.freeze({
  'alpine-spindrift': { buffers: 1 },
  artifacts: { buffers: 1 },
  'blossom-drift': { buffers: 1 },
  building: { buffers: 1 },
  'canopy-mist': { buffers: 1 },
  'cliff-spray': { buffers: 1 },
  'cloud-lightning': { buffers: 1 },
  'cloud-virga': { buffers: 1 },
  clouds: { buffers: 1 },
  'coastal-surf': { buffers: 1 },
  craft: { buffers: 1 },
  digging: { buffers: 1 },
  'dune-saltation': { buffers: 1 },
  'echo-stones': { buffers: 1 },
  fauna: { buffers: 1 },
  'geothermal-plumes': { buffers: 1 },
  groundcover: { buffers: 1 },
  'habitat-lights': { buffers: 1 },
  'hero-landmarks': { buffers: 1 },
  'horizon-cues': { buffers: 1 },
  inscriptions: { buffers: 1 },
  'lagoon-shafts': { buffers: 1 },
  'langmuir-foam': { buffers: 1 },
  'lenticular-caps': { buffers: 1 },
  models: { buffers: 2 },
  post: { buffers: 1 },
  'river-rapids': { buffers: 1 },
  'salt-mirage': { buffers: 1 },
  'sand-devils': { buffers: 1 },
  'sun-glitter': { buffers: 1 },
  terrain: { buffers: 1 },
  trees: { buffers: 3 },
  water: { buffers: 1 },
  'water-caustics': { buffers: 1 },
  waterfalls: { buffers: 3 },
  'world-markings': { buffers: 1 },
});

/** The limits this module asks for. */
export interface VertexStorageLimits {
  readonly maxStorageBuffersInVertexStage: number;
  readonly maxStorageTexturesInVertexStage: number;
}

/** The two limits as a WebGPU adapter or device exposes them (absent on older browsers). */
export type LimitsLike = Readonly<Partial<Record<keyof VertexStorageLimits, number>>> | undefined;

function count(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function needOf(ref: PassStorageRef): { id: string; need: VertexStorageNeed } {
  if (typeof ref === 'string') return { id: ref, need: PASS_VERTEX_STORAGE[ref] ?? {} };
  return { id: ref.id, need: ref.need ?? PASS_VERTEX_STORAGE[ref.id] ?? {} };
}

/** Every pass in `PASS_VERTEX_STORAGE`: what a device asks for when it is not told the passes. */
export const ALL_KNOWN_PASSES: readonly string[] = Object.freeze(Object.keys(PASS_VERTEX_STORAGE));

/** The most vertex-stage storage buffers and textures any one of `passes` binds. */
export function neededVertexStorage(passes: readonly PassStorageRef[]): VertexStorageLimits {
  let buffers = 0;
  let textures = 0;
  for (const ref of passes) {
    const { need } = needOf(ref);
    buffers = Math.max(buffers, count(need.buffers));
    textures = Math.max(textures, count(need.textures));
  }
  return { maxStorageBuffersInVertexStage: buffers, maxStorageTexturesInVertexStage: textures };
}

/**
 * The `requiredLimits` to add to a device request at `level`. `core` adds nothing (today's
 * request, unchanged). `compatibility` asks for what `passes` need, capped at what the
 * adapter offers, and leaves out a limit it does not need or the adapter does not report.
 */
export function vertexStorageRequiredLimits(
  level: FeatureLevel,
  adapterLimits: LimitsLike,
  passes: readonly PassStorageRef[] = ALL_KNOWN_PASSES,
): Partial<VertexStorageLimits> {
  if (level !== 'compatibility') return {};
  const need = neededVertexStorage(passes);
  const out: { -readonly [K in keyof VertexStorageLimits]?: number } = {};
  for (const key of Object.keys(need) as (keyof VertexStorageLimits)[]) {
    const offered = adapterLimits?.[key];
    if (typeof offered !== 'number' || !Number.isFinite(offered)) continue;
    const wanted = Math.min(need[key], count(offered));
    if (wanted > 0) out[key] = wanted;
  }
  return out;
}

/**
 * The passes of `passes` that bind more vertex-stage storage than `limits` allow: on a
 * device with those limits they cannot run, and the quality level leaves them out. Give it
 * the device's limits once it exists (or the adapter's, before). A limit the object does not
 * report counts as no limit: full WebGPU devices on older browsers lack these two names.
 */
export function unsupportedPasses(limits: LimitsLike, passes: readonly PassStorageRef[]): string[] {
  const out: string[] = [];
  const cap = (key: keyof VertexStorageLimits): number => {
    const v = limits?.[key];
    return typeof v === 'number' && Number.isFinite(v) ? count(v) : Number.POSITIVE_INFINITY;
  };
  const maxBuffers = cap('maxStorageBuffersInVertexStage');
  const maxTextures = cap('maxStorageTexturesInVertexStage');
  for (const ref of passes) {
    const { id, need } = needOf(ref);
    if (count(need.buffers) > maxBuffers || count(need.textures) > maxTextures) out.push(id);
  }
  return out;
}

/**
 * The level a device actually runs at. With `core-features-and-limits` it is core (every
 * device from a core request has it in browsers that know compatibility mode, checked in
 * Chromium 158). Without it, in a browser that knows compatibility mode (its devices report
 * `maxStorageBuffersInVertexStage`), the restrictions apply whatever was asked for: a
 * harness can hand out compatibility adapters to a core request, as the audit does. In an
 * older browser that knows neither name, the device is what was asked for.
 */
export function deviceFeatureLevel(
  requested: FeatureLevel,
  deviceFeatures: { has(name: string): boolean } | undefined,
  deviceLimits?: object,
): FeatureLevel {
  if (deviceFeatures?.has(CORE_FEATURES_AND_LIMITS)) return 'core';
  const knowsCompat =
    typeof (deviceLimits as { maxStorageBuffersInVertexStage?: unknown } | undefined)
      ?.maxStorageBuffersInVertexStage === 'number';
  return knowsCompat ? 'compatibility' : requested;
}

/**
 * Limits a compatibility device starts lower than a full one, and the full WebGPU default
 * each is raised to (where the adapter has room), so passes written against the full
 * defaults keep fitting. The 2026-12-20 audit found `trees` needing a compute workgroup of
 * 256 (compatibility default 128); the others are the rest of the lowered defaults.
 */
export const CORE_DEFAULT_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  maxTextureDimension1D: 8192,
  maxTextureDimension2D: 8192,
  maxColorAttachments: 8,
  maxUniformBufferBindingSize: 65536,
  maxInterStageShaderVariables: 16,
  maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256,
  maxComputeWorkgroupSizeY: 256,
  maxStorageBuffersInFragmentStage: 8,
});

/** `CORE_DEFAULT_LIMITS` capped at what the adapter offers; empty at `core`. */
export function coreDefaultRequiredLimits(
  level: FeatureLevel,
  adapterLimits: Readonly<Record<string, number | undefined>> | undefined,
): Record<string, number> {
  if (level !== 'compatibility') return {};
  const out: Record<string, number> = {};
  for (const [key, wanted] of Object.entries(CORE_DEFAULT_LIMITS)) {
    const offered = adapterLimits?.[key];
    if (typeof offered !== 'number' || !Number.isFinite(offered)) continue;
    out[key] = Math.min(wanted, Math.floor(offered));
  }
  return out;
}

/**
 * Every limit a device at `level` adds to its request: nothing at `core`; at
 * `compatibility`, the full defaults (`coreDefaultRequiredLimits`) and the vertex-stage
 * storage `passes` need (`vertexStorageRequiredLimits`), all capped at the adapter's.
 */
export function featureLevelRequiredLimits(
  level: FeatureLevel,
  adapterLimits: Readonly<Record<string, number | undefined>> | undefined,
  passes: readonly PassStorageRef[] = ALL_KNOWN_PASSES,
): Record<string, number> {
  return {
    ...coreDefaultRequiredLimits(level, adapterLimits),
    ...vertexStorageRequiredLimits(level, adapterLimits, passes),
  };
}
