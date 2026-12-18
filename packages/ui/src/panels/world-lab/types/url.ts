// World Lab seed helpers, preset lookup and shareable URL parse/build (split from `activity.ts`, #7094).
import {
  ONEILL_CYLINDER_FLAG,
  WORLD_LAB_FLAG,
  WORLD_LAB_LIVING_EXPLORE_FLAG,
  WORLD_LAB_PRESETS,
  type WorldLabBands,
  type WorldLabEnds,
  type WorldLabPreset,
  type WorldLabPresetId,
  type WorldLabSelection,
} from './core.ts';

export const WORLD_LAB_SEED_PREFIXES = [
  'solaris',
  'amber',
  'boreal',
  'zephyr',
  'cinder',
  'cobalt',
  'halcyon',
  'velvet',
  'glacier',
  'auric',
  'sable',
  'verdigris',
] as const;

export const WORLD_LAB_SEED_SUFFIXES = [
  'dune',
  'spire',
  'arch',
  'reach',
  'caldera',
  'fjord',
  'atoll',
  'hollow',
  'basin',
  'ridge',
  'haven',
  'crown',
] as const;

/** Sanitizes a user-typed or rolled world seed into a safe URL ring slug (`[a-z0-9-]`). */
export function sanitizeWorldSeedSlug(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean.length > 0 ? clean : undefined;
}

/** Extracts the active ring seed slug from a `/r/<ring>` or `/w/<ring>` URL. */
export function extractWorldSeedFromHref(href: string): string {
  try {
    const url = new URL(href || '/r/amber-hollow', 'https://arcward.app');
    const match = /^\/[rw]\/([^/]+)/.exec(url.pathname);
    return sanitizeWorldSeedSlug(match?.[1]) ?? 'amber-hollow';
  } catch {
    return 'amber-hollow';
  }
}

/**
 * Pure deterministic Open Ring / Habitat seed roller (zero `Math.random` / wall-clock calls).
 * Always returns a clean pronounceable slug distinct from `currentSeed`.
 */
export function rollWorldLabSeed(currentSeed: string, step: number): string {
  const cur = sanitizeWorldSeedSlug(currentSeed) ?? 'amber-hollow';
  let h = 2166136261 >>> 0;
  for (let i = 0; i < cur.length; i++) {
    h ^= cur.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const s = Number.isFinite(step) ? Math.abs(Math.floor(step)) + 1 : 1;
  h ^= Math.imul(s, 0x9e3779b1) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h ^= h >>> 13;

  const pCount = WORLD_LAB_SEED_PREFIXES.length;
  const sCount = WORLD_LAB_SEED_SUFFIXES.length;
  const pIdx = h % pCount;
  let sIdx = Math.floor(h / pCount) % sCount;
  let candidate = `${WORLD_LAB_SEED_PREFIXES[pIdx]}-${WORLD_LAB_SEED_SUFFIXES[sIdx]}`;
  if (candidate === cur) {
    sIdx = (sIdx + 1) % sCount;
    candidate = `${WORLD_LAB_SEED_PREFIXES[pIdx]}-${WORLD_LAB_SEED_SUFFIXES[sIdx]}`;
  }
  return candidate;
}

const PRESET_MAP = new Map<WorldLabPresetId, WorldLabPreset>(
  WORLD_LAB_PRESETS.map((p) => [p.id, p]),
);

const LEGACY_PRESET_ALIASES: Readonly<Record<string, WorldLabPresetId>> = {
  'island-three': 'closed-cylinder',
  'island-three-banded': 'banded-cylinder',
  rama: 'deep-cylinder',
};

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function presetById(id: string | null | undefined): WorldLabPreset {
  if (id) {
    const resolved = Object.hasOwn(LEGACY_PRESET_ALIASES, id)
      ? LEGACY_PRESET_ALIASES[id]
      : (id as WorldLabPresetId);
    if (resolved && PRESET_MAP.has(resolved)) {
      return PRESET_MAP.get(resolved) as WorldLabPreset;
    }
  }
  return WORLD_LAB_PRESETS[0] as WorldLabPreset;
}

export function sanitizeGeneratorId(raw: unknown, fallback = 'ring-v1'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().toLowerCase();
  return SAFE_ID_RE.test(trimmed) ? trimmed : fallback;
}

/** Parses an existing `/r/<ring>` or `/w/<ring>` URL into a normalized `WorldLabSelection`. */
export function parseWorldLabSelectionFromHref(href: string): WorldLabSelection {
  try {
    const url = new URL(href, 'https://arcward.app');
    const rawEnds = url.searchParams.get('ends')?.trim().toLowerCase();
    const ends: WorldLabEnds = rawEnds === 'caps' ? 'caps' : 'rim';
    const rawBands = Number.parseInt(url.searchParams.get('bands') ?? '', 10);
    const bands: WorldLabBands = ends === 'caps' && rawBands === 6 ? 6 : 1;
    const rawRadius = Number.parseFloat(url.searchParams.get('radius') ?? '');
    const rawWidth = Number.parseFloat(url.searchParams.get('width') ?? '');
    let preset: WorldLabPresetId = 'open-ring';
    if (ends === 'caps') {
      if (
        (Number.isFinite(rawRadius) && rawRadius >= 6_000) ||
        (Number.isFinite(rawWidth) && rawWidth >= 42_000)
      ) {
        preset = 'deep-cylinder';
      } else {
        preset = bands === 6 ? 'banded-cylinder' : 'closed-cylinder';
      }
    }
    const defaultGen =
      ends === 'rim' ? 'ring-v1' : bands === 6 ? 'oneill-banded-v1' : 'oneill-habitat-v1';
    const generator = sanitizeGeneratorId(url.searchParams.get('gen'), defaultGen);
    return { preset, ends, bands, generator };
  } catch {
    return { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' };
  }
}

/**
 * Builds a clean shareable URL preserving `/r/<ring>` or `/w/<ring>`, quality (`?q=`), hash,
 * and existing flags while applying `ends`, `bands`, `gen`, cylinder dimensions, and
 * `?flags=oneill-cylinder` automatically when `ends === 'caps'`.
 */
export function buildWorldLabUrl(currentHref: string, selection: WorldLabSelection): string {
  try {
    const url = new URL(currentHref || '/r/amber-hollow', 'https://arcward.app');
    const preset = presetById(selection.preset);
    const ends: WorldLabEnds = selection.ends === 'caps' ? 'caps' : 'rim';
    const bands: WorldLabBands = ends === 'caps' && selection.bands === 6 ? 6 : 1;
    const generator = sanitizeGeneratorId(selection.generator, preset.defaultGenerator);

    // Preserve /r/<ring> or /w/<ring> root ring path, applying any explicit seed override and
    // dropping stale sector coords when switching seeds or incompatible geometries.
    const prevEnds = url.searchParams.get('ends')?.trim().toLowerCase() === 'caps' ? 'caps' : 'rim';
    const nextSeed = sanitizeWorldSeedSlug(selection.seed);
    const pathMatch = /^\/([rw])\/([^/]+)/.exec(url.pathname);
    if (nextSeed) {
      const mode = pathMatch?.[1] ?? 'r';
      if (pathMatch?.[2] !== nextSeed || prevEnds !== ends) {
        url.pathname = `/${mode}/${nextSeed}`;
      }
    } else if (prevEnds !== ends && pathMatch) {
      url.pathname = `/${pathMatch[1]}/${pathMatch[2]}`;
    }

    if (ends === 'caps') {
      url.searchParams.set('ends', 'caps');
      url.searchParams.set('bands', String(bands));
      url.searchParams.set('gen', generator);
      if (preset.radiusM !== undefined) url.searchParams.set('radius', String(preset.radiusM));
      if (preset.widthM !== undefined) url.searchParams.set('width', String(preset.widthM));
    } else {
      url.searchParams.delete('ends');
      url.searchParams.delete('bands');
      url.searchParams.delete('radius');
      url.searchParams.delete('width');
      if (generator !== 'ring-v1') url.searchParams.set('gen', generator);
      else url.searchParams.delete('gen');
    }

    const flags = url.searchParams
      .getAll('flags')
      .flatMap((raw) => raw.split(','))
      .map((t) => t.trim())
      .filter(Boolean);
    let nextFlags = flags.filter(
      (f) =>
        f !== ONEILL_CYLINDER_FLAG &&
        f !== `no-${ONEILL_CYLINDER_FLAG}` &&
        f !== `-${ONEILL_CYLINDER_FLAG}`,
    );
    if (selection.livingExplore === true) {
      nextFlags = nextFlags.filter(
        (f) =>
          f !== WORLD_LAB_LIVING_EXPLORE_FLAG &&
          f !== `no-${WORLD_LAB_LIVING_EXPLORE_FLAG}` &&
          f !== `-${WORLD_LAB_LIVING_EXPLORE_FLAG}`,
      );
    } else if (selection.livingExplore === false) {
      nextFlags = nextFlags.filter((f) => f !== WORLD_LAB_LIVING_EXPLORE_FLAG);
    }
    if (!nextFlags.includes(WORLD_LAB_FLAG)) nextFlags.push(WORLD_LAB_FLAG);
    if (ends === 'caps') nextFlags.push(ONEILL_CYLINDER_FLAG);
    if (selection.livingExplore === true) nextFlags.push(WORLD_LAB_LIVING_EXPLORE_FLAG);
    url.searchParams.delete('flags');
    url.searchParams.set('flags', nextFlags.join(','));

    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/r/amber-hollow?flags=world-lab';
  }
}
