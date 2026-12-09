// Camera-relative instance packer for `?flags=models` (task `models-integration`, #1116).
// Converts deterministic worldgen `ModelSite` placements and active player craft poses into
// packed `Float32Array` batches matching `@arcward/core`'s `MODEL_INSTANCE_STRIDE` (8 floats)
// and Arcward's local camera-relative frame (`x = +s`, `y = +u`, `z = +h`, `camera.ts`).
// Steady-state packing allocates nothing.
import {
  type CraftTier,
  deltaPosS,
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  type ModelKind,
  type ModelManifest,
  type ModelSite,
  type RingPos,
} from '@arcward/core';

export const MODELS_FLAG = 'models';

/** Default level for querying worldgen `modelSitesFor(ctx, key)` tiles (level 2 = 256 m). */
export const MODELS_SITE_TILE_LEVEL = 2;

/** Maximum draw distance (metres) for world-placed model instances. */
export const MODELS_DRAW_DISTANCE_M = 1200;

/** Distance (metres) where world-placed model instances begin smoothly fading out. */
export const MODELS_FADE_START_M = 950;

/** Maximum packed instances forwarded per frame (matches `ModelPass` GPU cap). */
export const MODELS_MAX_INSTANCES = 4096;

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
  if (!Number.isFinite(distM) || distM < 0) return 0;
  if (distM >= maxDistM) return 0;
  if (distM <= fadeStartM || maxDistM <= fadeStartM) return 1;
  const t = (distM - fadeStartM) / (maxDistM - fadeStartM);
  // Smoothstep falloff avoids hard pop at the fade edge.
  return 1 - t * t * (3 - 2 * t);
}

export interface PackModelInstancesOptions {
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
  const maxDistM = opts.maxDistM ?? MODELS_DRAW_DISTANCE_M;
  const fadeStartM = opts.fadeStartM ?? MODELS_FADE_START_M;
  const capacity = Math.min(
    opts.maxInstances ?? MODELS_MAX_INSTANCES,
    Math.floor(out.length / MODEL_INSTANCE_STRIDE),
  );
  if (capacity <= 0 || sites.length === 0 || manifest.models.length === 0) return 0;

  const manifestIndex = indexModelManifest(manifest);
  const maxDistSq = maxDistM * maxDistM;
  let written = 0;

  for (let i = 0; i < sites.length && written < capacity; i++) {
    const site = sites[i];
    if (!site) continue;
    const modelIndex = selectModelIndexForSite(site, manifestIndex);
    if (modelIndex < 0) continue;

    const dx = deltaPosS(camera, site.pos, circumferenceM);
    const dy = site.pos.u - camera.u;
    const dz = site.pos.h - camera.h;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) continue;

    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq >= maxDistSq) continue;

    const fade = computeModelFade(Math.sqrt(distSq), fadeStartM, maxDistM);
    if (fade <= 0) continue;

    const scale = Number.isFinite(site.scale) && site.scale > 0 ? site.scale : 1;
    const yaw = Number.isFinite(site.yawRad) ? site.yawRad : 0;
    const tintSeed = ((site.seed >>> 0) & 0xffff) / 0xffff;

    const base = written * MODEL_INSTANCE_STRIDE;
    out[base + MODEL_INSTANCE_FIELD.x] = dx;
    out[base + MODEL_INSTANCE_FIELD.y] = dy;
    out[base + MODEL_INSTANCE_FIELD.z] = dz;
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
  if (!craft?.mounted) return count;
  const capacity = Math.floor(out.length / MODEL_INSTANCE_STRIDE);
  if (count >= capacity) return count;

  const wantedId = CRAFT_MODEL_IDS[craft.tier];
  if (!wantedId) return count;

  const manifestIndex = indexModelManifest(manifest);
  const modelIndex = manifestIndex.byId.get(wantedId);
  if (modelIndex === undefined) return count;

  const safeYaw = Number.isFinite(craft.yawRad) ? craft.yawRad : 0;
  const placement = CRAFT_MODEL_PLACEMENT[craft.tier];
  const defaultX = placement ? placement.forwardM * Math.cos(safeYaw) : 0;
  const defaultY = placement ? placement.forwardM * Math.sin(safeYaw) : 0;
  const defaultZ = placement ? placement.upM : -1.2;
  const yawOffset =
    craft.yawOffsetRad !== undefined && Number.isFinite(craft.yawOffsetRad)
      ? craft.yawOffsetRad
      : (placement?.yawOffsetRad ?? 0);

  const offset = craft.localOffsetM;
  const base = count * MODEL_INSTANCE_STRIDE;
  out[base + MODEL_INSTANCE_FIELD.x] =
    offset !== undefined && Number.isFinite(offset[0]) ? offset[0] : defaultX;
  out[base + MODEL_INSTANCE_FIELD.y] =
    offset !== undefined && Number.isFinite(offset[1]) ? offset[1] : defaultY;
  out[base + MODEL_INSTANCE_FIELD.z] =
    offset !== undefined && Number.isFinite(offset[2]) ? offset[2] : defaultZ;
  out[base + MODEL_INSTANCE_FIELD.yaw] = safeYaw + yawOffset;
  out[base + MODEL_INSTANCE_FIELD.scale] =
    craft.scale !== undefined && Number.isFinite(craft.scale) && craft.scale > 0 ? craft.scale : 1;
  out[base + MODEL_INSTANCE_FIELD.modelIndex] = modelIndex;
  out[base + MODEL_INSTANCE_FIELD.tintSeed] =
    craft.tintSeed !== undefined && Number.isFinite(craft.tintSeed) ? craft.tintSeed : 0.5;
  out[base + MODEL_INSTANCE_FIELD.fade] = 1;
  return count + 1;
}
