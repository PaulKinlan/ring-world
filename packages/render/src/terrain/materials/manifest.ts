// Surface texture library catalog metadata, manifest validator, and quality tier selection
// matching `assets/surfaces/manifest.json` (task `render-surface-materials`, #161).
import { QUALITY_LEVEL_OF, QUALITY_TIERS, type Quality } from '@arcward/core';

/** URL query flag (`?flags=surfaces`) gating terrain library detail shading. */
export const SURFACES_FLAG = 'surfaces';

/** Returns true when terrain surface materials are enabled in parsed URL flags. */
export function isSurfacesEnabled(flags: ReadonlySet<string>): boolean {
  return flags.has(SURFACES_FLAG);
}

/** Six ring-native colour-free alien & Builder surfaces appended at indices `13..18` (Design 71 §3.1). */
export const ALIEN_SURFACE_IDS = [
  'builder-alloy-plate',
  'xenomoss-lattice',
  'columnar-basalt',
  'monolith-relief',
  'chitin-strata',
  'alien-bark-plated',
] as const;

/** Stable layer index table matching the order in `assets/surfaces/manifest.json`. */
export const SURFACE_IDS = [
  'rock-layered',
  'rock-broken',
  'rock-smooth',
  'scree',
  'sand',
  'dry-soil',
  'wet-mud',
  'moss',
  'bark-furrowed',
  'bark-smooth',
  'ice',
  'salt-crust',
  'pebbles',
  ...ALIEN_SURFACE_IDS,
] as const;

export type SurfaceId = (typeof SURFACE_IDS)[number];

/** Foundation structural alloy surface layer (`materialId == 5u`, layer index 13). */
export const FOUNDATION_SURFACE_ID: SurfaceId = 'builder-alloy-plate';

/** Number of packed surfaces in the texture array (padded to 32 in GPU uniform arrays). */
export const SURFACE_COUNT = SURFACE_IDS.length;

/** Padded uniform metadata array slot count (power-of-two bound for WGSL clamping). */
export const SURFACE_META_SLOTS = 32;

export const SURFACE_INDEX: Readonly<Record<SurfaceId, number>> = {
  'rock-layered': 0,
  'rock-broken': 1,
  'rock-smooth': 2,
  scree: 3,
  sand: 4,
  'dry-soil': 5,
  'wet-mud': 6,
  moss: 7,
  'bark-furrowed': 8,
  'bark-smooth': 9,
  ice: 10,
  'salt-crust': 11,
  pebbles: 12,
  'builder-alloy-plate': 13,
  'xenomoss-lattice': 14,
  'columnar-basalt': 15,
  'monolith-relief': 16,
  'chitin-strata': 17,
  'alien-bark-plated': 18,
};

export type SurfaceTier = '1k' | '2k';
export type SurfaceFormat = 'bc' | 'fallback';

export interface SurfaceStats {
  readonly defaultTileSizeM: number;
  readonly meanHeight: number;
  readonly meanRoughness: number;
}

/**
 * Colour-free per-surface fallback averages matching `assets/surfaces/manifest.json`.
 * Used immediately on frame 0 before the manifest and detail maps finish streaming.
 */
export const SURFACE_DEFAULTS: Readonly<Record<SurfaceId, SurfaceStats>> = {
  'rock-layered': { defaultTileSizeM: 4.0, meanHeight: 0.5831, meanRoughness: 0.8604 },
  'rock-broken': { defaultTileSizeM: 3.0, meanHeight: 0.4105, meanRoughness: 0.8024 },
  'rock-smooth': { defaultTileSizeM: 3.0, meanHeight: 0.5156, meanRoughness: 0.515 },
  scree: { defaultTileSizeM: 2.5, meanHeight: 0.3585, meanRoughness: 0.8283 },
  sand: { defaultTileSizeM: 2.0, meanHeight: 0.5205, meanRoughness: 0.9625 },
  'dry-soil': { defaultTileSizeM: 2.0, meanHeight: 0.4099, meanRoughness: 0.9433 },
  'wet-mud': { defaultTileSizeM: 2.0, meanHeight: 0.3556, meanRoughness: 0.4317 },
  moss: { defaultTileSizeM: 1.5, meanHeight: 0.7046, meanRoughness: 0.6086 },
  'bark-furrowed': { defaultTileSizeM: 1.5, meanHeight: 0.4141, meanRoughness: 0.9034 },
  'bark-smooth': { defaultTileSizeM: 1.5, meanHeight: 0.6494, meanRoughness: 0.8751 },
  ice: { defaultTileSizeM: 3.0, meanHeight: 0.9107, meanRoughness: 0.1399 },
  'salt-crust': { defaultTileSizeM: 2.5, meanHeight: 0.4837, meanRoughness: 0.7861 },
  pebbles: { defaultTileSizeM: 1.5, meanHeight: 0.5579, meanRoughness: 0.7705 },
  'builder-alloy-plate': { defaultTileSizeM: 3.0, meanHeight: 0.626, meanRoughness: 0.3497 },
  'xenomoss-lattice': { defaultTileSizeM: 1.8, meanHeight: 0.4225, meanRoughness: 0.7833 },
  'columnar-basalt': { defaultTileSizeM: 3.5, meanHeight: 0.6104, meanRoughness: 0.6656 },
  'monolith-relief': { defaultTileSizeM: 2.5, meanHeight: 0.5929, meanRoughness: 0.5498 },
  'chitin-strata': { defaultTileSizeM: 3.0, meanHeight: 0.6234, meanRoughness: 0.4214 },
  'alien-bark-plated': { defaultTileSizeM: 1.5, meanHeight: 0.5297, meanRoughness: 0.8097 },
};

export interface SurfaceAssetFile {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly mipCount: number;
  readonly bytes: number;
  readonly sha256: string;
}

export interface SurfaceFormatPair {
  readonly normal: SurfaceAssetFile;
  readonly hr: SurfaceAssetFile;
}

export interface SurfaceTierEntry {
  readonly bc: SurfaceFormatPair;
  readonly fallback?: SurfaceFormatPair;
}

export interface SurfaceManifestEntry {
  readonly id: SurfaceId;
  readonly defaultTileSizeM: number;
  readonly stats: {
    readonly meanHeight: number;
    readonly stdHeight: number;
    readonly meanRoughness: number;
    readonly stdRoughness: number;
  };
  readonly tiers: {
    readonly '1k': SurfaceTierEntry;
    readonly '2k': SurfaceTierEntry;
  };
}

export interface SurfaceManifest {
  readonly version: 1;
  readonly normalConvention: 'opengl-plus-y';
  readonly surfaces: readonly SurfaceManifestEntry[];
}

/**
 * Selects the detail texture resolution tier from `@arcward/core`'s quality table.
 * Non-BC PNG fallback is capped cleanly at `'1k'` (`#6476`) so redundant `2k/fallback` PNGs are omitted.
 */
export function surfaceTierForQuality(quality: Quality, format: SurfaceFormat = 'bc'): SurfaceTier {
  if (format === 'fallback') return '1k';
  const level = QUALITY_LEVEL_OF[quality];
  return QUALITY_TIERS[level].surfaceDetailMapSize <= 1024 ? '1k' : '2k';
}

/** Selects the active blend layer cap (2 on laptop, 4 on hero) from `@arcward/core`. */
export function surfaceMaxLayersForQuality(quality: Quality): 2 | 4 {
  const level = QUALITY_LEVEL_OF[quality];
  return QUALITY_TIERS[level].surfaceLayers <= 2 ? 2 : 4;
}

/** Chooses BC5 KTX 2.0 when `texture-compression-bc` is enabled on the device, else PNG fallback. */
export function selectSurfaceFormat(features: { has(feature: string): boolean }): SurfaceFormat {
  return features.has('texture-compression-bc') ? 'bc' : 'fallback';
}

/** Resolves `(tier, format)` pair, falling back cleanly from `'2k'` to `'1k'` for `'fallback'` PNGs. */
export function resolveSurfaceFormatPair(
  entry: SurfaceManifestEntry,
  tier: SurfaceTier,
  format: SurfaceFormat,
): SurfaceFormatPair {
  const pair =
    format === 'bc'
      ? entry.tiers[tier].bc
      : (entry.tiers[tier].fallback ?? entry.tiers['1k'].fallback);
  if (!pair) throw new Error(`surface manifest missing ${tier}/${format} for "${entry.id}"`);
  return pair;
}

/** Returns true when `id` is a recognized packed surface identifier. */
export function isSurfaceId(id: string): id is SurfaceId {
  return Object.hasOwn(SURFACE_INDEX, id);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`surface manifest: expected object for ${label}`);
  }
  return value as Record<string, unknown>;
}

function asPositiveNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`surface manifest: expected positive finite number for ${label}`);
  }
  return value;
}

function asUnitNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`surface manifest: expected number in [0, 1] for ${label}`);
  }
  return value;
}

function asNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`surface manifest: expected non-empty string for ${label}`);
  }
  return value;
}

function parseAssetFile(raw: unknown, label: string): SurfaceAssetFile {
  const obj = asRecord(raw, label);
  return {
    path: asNonEmptyString(obj.path, `${label}.path`),
    width: asPositiveNumber(obj.width, `${label}.width`),
    height: asPositiveNumber(obj.height, `${label}.height`),
    mipCount: asPositiveNumber(obj.mipCount, `${label}.mipCount`),
    bytes: asPositiveNumber(obj.bytes, `${label}.bytes`),
    sha256: asNonEmptyString(obj.sha256, `${label}.sha256`),
  };
}

function parseFormatPair(raw: unknown, label: string): SurfaceFormatPair {
  const obj = asRecord(raw, label);
  return {
    normal: parseAssetFile(obj.normal, `${label}.normal`),
    hr: parseAssetFile(obj.hr, `${label}.hr`),
  };
}

function parseTierEntry(raw: unknown, label: string, requireFallback: boolean): SurfaceTierEntry {
  const obj = asRecord(raw, label);
  const bc = parseFormatPair(obj.bc, `${label}.bc`);
  if (obj.fallback === undefined && !requireFallback) {
    return { bc };
  }
  return {
    bc,
    fallback: parseFormatPair(obj.fallback, `${label}.fallback`),
  };
}

/** Validates raw JSON loaded from `assets/surfaces/manifest.json`. */
export function parseSurfaceManifest(raw: unknown): SurfaceManifest {
  const root = asRecord(raw, 'root');
  if (root.version !== 1) {
    throw new Error(`surface manifest: unsupported version ${String(root.version)}`);
  }
  if (root.normalConvention !== 'opengl-plus-y') {
    throw new Error(
      `surface manifest: unsupported normalConvention ${String(root.normalConvention)}`,
    );
  }
  if (!Array.isArray(root.surfaces) || root.surfaces.length === 0) {
    throw new Error('surface manifest: expected non-empty surfaces array');
  }
  const byId = new Map<SurfaceId, SurfaceManifestEntry>();
  for (let i = 0; i < root.surfaces.length; i++) {
    const label = `surfaces[${i}]`;
    const item = asRecord(root.surfaces[i], label);
    const id = asNonEmptyString(item.id, `${label}.id`);
    if (!isSurfaceId(id)) continue;
    const stats = asRecord(item.stats, `${label}.stats`);
    const tiers = asRecord(item.tiers, `${label}.tiers`);
    byId.set(id, {
      id,
      defaultTileSizeM: asPositiveNumber(item.defaultTileSizeM, `${label}.defaultTileSizeM`),
      stats: {
        meanHeight: asUnitNumber(stats.meanHeight, `${label}.stats.meanHeight`),
        stdHeight: asUnitNumber(stats.stdHeight, `${label}.stats.stdHeight`),
        meanRoughness: asUnitNumber(stats.meanRoughness, `${label}.stats.meanRoughness`),
        stdRoughness: asUnitNumber(stats.stdRoughness, `${label}.stats.stdRoughness`),
      },
      tiers: {
        '1k': parseTierEntry(tiers['1k'], `${label}.tiers.1k`, true),
        '2k': parseTierEntry(tiers['2k'], `${label}.tiers.2k`, false),
      },
    });
  }
  const ordered: SurfaceManifestEntry[] = [];
  for (const id of SURFACE_IDS) {
    const entry = byId.get(id);
    if (!entry) {
      throw new Error(`surface manifest: missing required surface "${id}"`);
    }
    ordered.push(entry);
  }
  return {
    version: 1,
    normalConvention: 'opengl-plus-y',
    surfaces: ordered,
  };
}

/** Resolves a relative surface asset path cleanly beneath `baseUrl`. */
export function resolveSurfaceUrl(baseUrl: string, relativePath: string): string {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const normalizedRel = relativePath.startsWith('/') ? relativePath.slice(1) : relativePath;
  return `${normalizedBase}${normalizedRel}`;
}

/**
 * Fetches and validates `assets/surfaces/manifest.json`.
 * If validation throws on an HTTP 200 payload (e.g. a returning browser whose HTTP cache or
 * older Service Worker pinned a stale 13-surface manifest under `immutable`, #5759), retries
 * once with a schema-count cache-bust query (`?s=<SURFACE_COUNT>`) and `cache: 'reload'`.
 */
export async function fetchSurfaceManifest(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
  manifestUrl: string,
  signal: AbortSignal,
): Promise<SurfaceManifest> {
  const res = await fetchFn(manifestUrl, { signal });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`surface manifest fetch failed (${res.status}) for ${manifestUrl}`);
  }
  try {
    return parseSurfaceManifest(await res.json());
  } catch (firstErr) {
    if (signal.aborted) throw firstErr;
    const sep = manifestUrl.includes('?') ? '&' : '?';
    const retryUrl = `${manifestUrl}${sep}s=${SURFACE_COUNT}`;
    const retryRes = await fetchFn(retryUrl, { signal, cache: 'reload' });
    if (!retryRes.ok) {
      await retryRes.body?.cancel().catch(() => {});
      throw firstErr;
    }
    return parseSurfaceManifest(await retryRes.json());
  }
}
