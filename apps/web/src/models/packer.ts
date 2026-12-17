// Camera-relative instance packer for `?flags=models` (task `models-integration`, #1116).
// Converts deterministic worldgen `ModelSite` placements and active player craft poses into
// packed `Float32Array` batches matching `@arcward/core`'s `MODEL_INSTANCE_STRIDE` (8 floats)
// and Arcward's local camera-relative frame (`x = +s`, `y = +u`, `z = +h`, `camera.ts`).
// Steady-state packing allocates nothing.
import {
  type CraftTier,
  deltaPosS,
  floorMod,
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  type ModelKind,
  type ModelManifest,
  type ModelSite,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';

export const MODELS_FLAG = 'models';

/** Default level for querying worldgen `modelSitesFor(ctx, key)` tiles (level 2 = 256 m). */
export const MODELS_SITE_TILE_LEVEL = 2;

/** Maximum draw distance (metres) for world-placed model instances. */
export const MODELS_DRAW_DISTANCE_M = 2000;

/** Distance (metres) where world-placed model instances begin smoothly fading out. */
export const MODELS_FADE_START_M = 1650;

/** Maximum packed instances forwarded per frame (matches `ModelPass` GPU cap). */
export const MODELS_MAX_INSTANCES = 4096;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapModelSiteAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeModelSiteDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapModelSiteAbsS(from, circM);
  const b = wrapModelSiteAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

/** Manifest model ids expected for mounted personal craft when `?flags=models,craft` are both on. */
export const CRAFT_MODEL_IDS: Readonly<Partial<Record<CraftTier, string>>> = {
  flycycle: 'craft/flycycle',
  ship: 'craft/personal-ship',
};

/**
 * Default camera-relative chase-view placement for mounted 3D craft models.
 *
 * `ModelPass` (`modelToLocal` in `packages/render/src/models/model.wgsl.ts`) maps model
 * `+z -> +s` (forward) and `+x -> +u` (starboard).
 * - `tools/models/generate/flycycle.ts` builds nose along `+z` (so `yawOffsetRad = 0` already
 *   points the flycycle nose forward along `(cos(yaw), sin(yaw))`).
 * - `tools/models/generate/personal-ship.ts` builds nose along `+x` and starboard along `-z`,
 *   so `yawOffsetRad = -Math.PI / 2` aligns the ship nose with camera forward.
 *
 * Placing the opaque exterior craft mesh ahead (`+forwardM`) and below (`upM < 0`) the camera
 * keeps the pilot eye outside the closed hull and canopy so the forward horizon and ruins stay
 * completely unobstructed (#1926).
 */
export interface CraftModelPlacement {
  readonly forwardM: number;
  readonly upM: number;
  readonly yawOffsetRad: number;
}

export const CRAFT_MODEL_PLACEMENT: Readonly<Partial<Record<CraftTier, CraftModelPlacement>>> = {
  flycycle: { forwardM: 5.5, upM: -1.6, yawOffsetRad: 0 },
  ship: { forwardM: 11.0, upM: -2.8, yawOffsetRad: -Math.PI / 2 },
};

/** Resolves the manifest model index for a mounted craft tier (`-1` when absent). */
export function resolveCraftModelIndex(tier: CraftTier, manifest: ModelManifest | null): number {
  if (!manifest || typeof tier !== 'string' || !Object.hasOwn(CRAFT_MODEL_IDS, tier)) return -1;
  const wantedId = CRAFT_MODEL_IDS[tier];
  if (!wantedId) return -1;
  return indexModelManifest(manifest).byId.get(wantedId) ?? -1;
}

export interface ModelManifestIndex {
  readonly manifest: ModelManifest;
  readonly byKind: Readonly<Record<ModelKind, readonly number[]>>;
  readonly byId: ReadonlyMap<string, number>;
}

const indexCache = new WeakMap<ModelManifest, ModelManifestIndex>();

/** Builds (and caches per manifest identity) O(1) lookup tables by `kind` and `id`. */
export function indexModelManifest(manifest: ModelManifest): ModelManifestIndex {
  const cached = indexCache.get(manifest);
  if (cached) return cached;
  const prop: number[] = [];
  const ruin: number[] = [];
  const station: number[] = [];
  const craft: number[] = [];
  const byId = new Map<string, number>();

  for (let i = 0; i < manifest.models.length; i++) {
    const entry = manifest.models[i];
    if (!entry) continue;
    byId.set(entry.id, i);
    switch (entry.kind) {
      case 'prop':
        prop.push(i);
        break;
      case 'ruin':
        ruin.push(i);
        break;
      case 'station':
        station.push(i);
        break;
      case 'craft':
        craft.push(i);
        break;
    }
  }

  const built: ModelManifestIndex = {
    manifest,
    byKind: { prop, ruin, station, craft },
    byId,
  };
  indexCache.set(manifest, built);
  return built;
}

/** Deterministically selects the manifest model index for a `ModelSite`, or `-1` if none exists. */
export function selectModelIndexForSite(
  site: Pick<ModelSite, 'modelKind' | 'seed'>,
  manifestIndex: ModelManifestIndex,
): number {
  if (!site || typeof site !== 'object' || Array.isArray(site) || !manifestIndex?.byKind) {
    return -1;
  }
  if (typeof site.modelKind !== 'string' || !Object.hasOwn(manifestIndex.byKind, site.modelKind)) {
    return -1;
  }
  const bucket = manifestIndex.byKind[site.modelKind];
  if (!bucket || bucket.length === 0) return -1;
  const idx = (site.seed >>> 0) % bucket.length;
  return bucket[idx] ?? -1;
}

/** Smooth draw-distance fade in `[0, 1]` (`1` inside `fadeStartM`, `0` at/beyond `maxDistM`). */
export function computeModelFade(
  distM: number,
  fadeStartM = MODELS_FADE_START_M,
  maxDistM = MODELS_DRAW_DISTANCE_M,
): number {
  const safeMax = Number.isFinite(maxDistM) && maxDistM > 0 ? maxDistM : MODELS_DRAW_DISTANCE_M;
  const safeStart =
    Number.isFinite(fadeStartM) && fadeStartM >= 0 ? fadeStartM : MODELS_FADE_START_M;
  if (!Number.isFinite(distM) || distM < 0) return 0;
  if (distM >= safeMax) return 0;
  if (distM <= safeStart || safeMax <= safeStart) return 1;
  const t = (distM - safeStart) / (safeMax - safeStart);
  // Smoothstep falloff avoids hard pop at the fade edge.
  return normZero(1 - t * t * (3 - 2 * t));
}

// Curated sites use an exact ID rather than the seeded kind bucket. Missing
// manifest entries must disappear, never become another craft or station.
export type ModelFixture = ModelSite & { readonly modelId: string; visibility?: number };

export interface PackModelInstancesOptions {
  readonly fixtures?: readonly ModelFixture[];
  readonly fadeStartM?: number;
  readonly maxDistM?: number;
  readonly maxInstances?: number;
}

/**
 * Packs world-placed `ModelSite`s near `camera` into `out` (8 floats per instance in Arcward's
 * camera-relative local frame: `x = +s`, `y = +u`, `z = +h`).
 *
 * Uses `deltaPosS` so great-ring coordinates stay exact far from `s = 0`.
 * Returns the number of instances written. Allocates nothing in steady state.
 */
export function packModelInstancesInto(
  out: Float32Array,
  sites: readonly ModelSite[],
  camera: RingPos,
  circumferenceM: number,
  manifest: ModelManifest,
  opts: PackModelInstancesOptions = {},
): number {
  if (
    !(out instanceof Float32Array) ||
    !Array.isArray(sites) ||
    !camera ||
    typeof camera !== 'object' ||
    Array.isArray(camera) ||
    !Number.isFinite(camera.ts0) ||
    !Number.isFinite(camera.s) ||
    !Number.isFinite(camera.u) ||
    !Number.isFinite(camera.h) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !manifest ||
    typeof manifest !== 'object' ||
    !Array.isArray(manifest.models)
  ) {
    return 0;
  }
  const safeOpts: PackModelInstancesOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const maxDistM =
    safeOpts.maxDistM !== undefined && Number.isFinite(safeOpts.maxDistM) && safeOpts.maxDistM > 0
      ? safeOpts.maxDistM
      : MODELS_DRAW_DISTANCE_M;
  const fadeStartM =
    safeOpts.fadeStartM !== undefined &&
    Number.isFinite(safeOpts.fadeStartM) &&
    safeOpts.fadeStartM >= 0
      ? safeOpts.fadeStartM
      : MODELS_FADE_START_M;
  const requestedMax =
    safeOpts.maxInstances !== undefined && Number.isFinite(safeOpts.maxInstances)
      ? Math.max(0, Math.floor(safeOpts.maxInstances))
      : MODELS_MAX_INSTANCES;
  const capacity = Math.min(requestedMax, Math.floor(out.length / MODEL_INSTANCE_STRIDE));
  const fixtures = safeOpts.fixtures;
  const fixtureCount = fixtures?.length ?? 0;
  if (capacity <= 0 || sites.length + fixtureCount === 0 || manifest.models.length === 0) return 0;

  const manifestIndex = indexModelManifest(manifest);
  const maxDistSq = maxDistM * maxDistM;
  let written = 0;

  for (let i = 0; i < sites.length + fixtureCount && written < capacity; i++) {
    const fixture = i < fixtureCount ? fixtures?.[i] : undefined;
    const site = fixture ?? sites[i - fixtureCount];
    if (!site || typeof site !== 'object' || !site.pos || typeof site.pos !== 'object') continue;
    const modelIndex = fixture
      ? (manifestIndex.byId.get(fixture.modelId) ?? -1)
      : selectModelIndexForSite(site, manifestIndex);
    if (modelIndex < 0) continue;

    const dx = safeModelSiteDeltaS(camera, site.pos, circumferenceM);
    const dy = site.pos.u - camera.u;
    const dz = site.pos.h - camera.h;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) continue;

    const distSq = dx * dx + dy * dy + dz * dz;
    if (!Number.isFinite(distSq) || distSq >= maxDistSq) continue;

    const fade =
      computeModelFade(Math.sqrt(distSq), fadeStartM, maxDistM) * (fixture?.visibility ?? 1);
    if (fade <= 0) continue;

    const scale = Number.isFinite(site.scale) && site.scale > 0 ? site.scale : 1;
    const yaw = Number.isFinite(site.yawRad) ? normZero(site.yawRad) : 0;
    const tintSeed = ((site.seed >>> 0) & 0xffff) / 0xffff;

    const base = written * MODEL_INSTANCE_STRIDE;
    out[base + MODEL_INSTANCE_FIELD.x] = normZero(dx);
    out[base + MODEL_INSTANCE_FIELD.y] = normZero(dy);
    out[base + MODEL_INSTANCE_FIELD.z] = normZero(dz);
    out[base + MODEL_INSTANCE_FIELD.yaw] = yaw;
    out[base + MODEL_INSTANCE_FIELD.scale] = scale;
    out[base + MODEL_INSTANCE_FIELD.modelIndex] = modelIndex;
    out[base + MODEL_INSTANCE_FIELD.tintSeed] = tintSeed;
    out[base + MODEL_INSTANCE_FIELD.fade] = fade;
    written++;
  }

  return written;
}

export interface MountedCraftModelPose {
  readonly tier: CraftTier;
  readonly mounted: boolean;
  readonly yawRad: number;
  /** Offset in metres from camera to craft model base in local `(x=+s, y=+u, z=+h)` frame. */
  readonly localOffsetM?: readonly [number, number, number];
  /** Override for model heading offset (defaults to `CRAFT_MODEL_PLACEMENT[tier].yawOffsetRad`). */
  readonly yawOffsetRad?: number;
  readonly scale?: number;
  readonly tintSeed?: number;
}

/**
 * Appends the active mounted craft (`flycycle` or `ship`) to an already-packed instance buffer
 * when both `?flags=models` and `?flags=craft` are active and the manifest includes that craft.
 * Returns the updated instance count.
 */
export function appendCraftModelInstance(
  out: Float32Array,
  count: number,
  craft: MountedCraftModelPose | null,
  manifest: ModelManifest,
): number {
  const safeCount = Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
  if (
    !(out instanceof Float32Array) ||
    !craft ||
    typeof craft !== 'object' ||
    Array.isArray(craft) ||
    !craft.mounted ||
    !manifest ||
    typeof manifest !== 'object' ||
    !Array.isArray(manifest.models)
  ) {
    return safeCount;
  }
  const capacity = Math.floor(out.length / MODEL_INSTANCE_STRIDE);
  if (safeCount >= capacity) return safeCount;

  const tier = craft.tier;
  if (typeof tier !== 'string' || !Object.hasOwn(CRAFT_MODEL_IDS, tier)) return safeCount;
  const wantedId = CRAFT_MODEL_IDS[tier];
  if (!wantedId) return safeCount;

  const manifestIndex = indexModelManifest(manifest);
  const modelIndex = manifestIndex.byId.get(wantedId);
  if (modelIndex === undefined) return safeCount;

  const safeYaw = Number.isFinite(craft.yawRad) ? craft.yawRad : 0;
  const placement = Object.hasOwn(CRAFT_MODEL_PLACEMENT, tier)
    ? CRAFT_MODEL_PLACEMENT[tier]
    : undefined;
  const defaultX = placement ? placement.forwardM * Math.cos(safeYaw) : 0;
  const defaultY = placement ? placement.forwardM * Math.sin(safeYaw) : 0;
  const defaultZ = placement ? placement.upM : -1.2;
  const yawOffset =
    craft.yawOffsetRad !== undefined && Number.isFinite(craft.yawOffsetRad)
      ? craft.yawOffsetRad
      : (placement?.yawOffsetRad ?? 0);

  const offset = Array.isArray(craft.localOffsetM) ? craft.localOffsetM : undefined;
  const base = safeCount * MODEL_INSTANCE_STRIDE;
  out[base + MODEL_INSTANCE_FIELD.x] = normZero(
    offset !== undefined && Number.isFinite(offset[0]) ? offset[0] : defaultX,
  );
  out[base + MODEL_INSTANCE_FIELD.y] = normZero(
    offset !== undefined && Number.isFinite(offset[1]) ? offset[1] : defaultY,
  );
  out[base + MODEL_INSTANCE_FIELD.z] = normZero(
    offset !== undefined && Number.isFinite(offset[2]) ? offset[2] : defaultZ,
  );
  out[base + MODEL_INSTANCE_FIELD.yaw] = normZero(safeYaw + yawOffset);
  out[base + MODEL_INSTANCE_FIELD.scale] =
    craft.scale !== undefined && Number.isFinite(craft.scale) && craft.scale > 0 ? craft.scale : 1;
  out[base + MODEL_INSTANCE_FIELD.modelIndex] = modelIndex;
  out[base + MODEL_INSTANCE_FIELD.tintSeed] =
    craft.tintSeed !== undefined && Number.isFinite(craft.tintSeed)
      ? normZero(craft.tintSeed)
      : 0.5;
  out[base + MODEL_INSTANCE_FIELD.fade] = 1;
  return safeCount + 1;
}
