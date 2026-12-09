// Pure types, presets, generator catalog, and shareable URL builder for the World Lab
// Geometry & Generator Switcher (`?flags=world-lab`, #2219). Zero DOM or worker dependencies.

export const WORLD_LAB_FLAG = 'world-lab';
export const ONEILL_CYLINDER_FLAG = 'oneill-cylinder';
export const WORLD_LAB_EVENT = 'arcward:world-lab';
export const WORLD_LAB_APPLY_EVENT = 'arcward:world-lab-apply';
export const WORLD_LAB_READY_EVENT = 'arcward:world-lab-ready';

export type WorldLabEnds = 'rim' | 'caps';
export type WorldLabBands = 1 | 6;
export type WorldLabPresetId = 'open-ring' | 'island-three' | 'rama';

export interface WorldLabPreset {
  readonly id: WorldLabPresetId;
  readonly label: string;
  readonly dimensions: string;
  readonly description: string;
  readonly ends: WorldLabEnds;
  readonly defaultBands: WorldLabBands;
  readonly defaultGenerator: string;
  readonly radiusM?: number;
  readonly widthM?: number;
}

export interface WorldLabGeneratorOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly recommendedEnds?: WorldLabEnds;
  readonly recommendedBands?: WorldLabBands;
}

export interface WorldLabSelection {
  readonly preset: WorldLabPresetId;
  readonly ends: WorldLabEnds;
  readonly bands: WorldLabBands;
  readonly generator: string;
}

export interface WorldLabDetail {
  readonly active: boolean;
  readonly open?: boolean;
  readonly currentHref: string;
  readonly selection: WorldLabSelection;
  readonly generators?: readonly WorldLabGeneratorOption[];
}

export interface WorldLabApplyDetail {
  readonly selection: WorldLabSelection;
  readonly url: string;
}

export const WORLD_LAB_PRESETS: readonly WorldLabPreset[] = [
  {
    id: 'open-ring',
    label: 'Open Ring',
    dimensions: 'Open rim walls',
    description: 'Classic Ringworld ribbon with rim walls and open atmospheric sky.',
    ends: 'rim',
    defaultBands: 1,
    defaultGenerator: 'ring-v1',
  },
  {
    id: 'island-three',
    label: 'Island Three (O’Neill)',
    dimensions: '32 km × 6.4 km',
    description:
      'Classic closed O’Neill cylinder with hemispherical end caps and tight overhead curve.',
    ends: 'caps',
    defaultBands: 1,
    defaultGenerator: 'oneill-habitat-v1',
    radiusM: 3_200,
    widthM: 32_000,
  },
  {
    id: 'rama',
    label: 'Rama',
    dimensions: '50 km × 16 km',
    description: 'Vast deep-space habitat cylinder with dramatic axial vistas and end caps.',
    ends: 'caps',
    defaultBands: 1,
    defaultGenerator: 'oneill-habitat-v1',
    radiusM: 8_000,
    widthM: 50_000,
  },
];

export const WORLD_LAB_BAND_OPTIONS: readonly {
  readonly bands: WorldLabBands;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    bands: 1,
    label: 'Option A · Continuous Land (1)',
    description: 'Full 360° uninterrupted landscape floor.',
  },
  {
    bands: 6,
    label: 'Option B · 3 Land + 3 Windows (6)',
    description: 'Alternating land valleys and sunlit window strips.',
  },
];

export const WORLD_LAB_DEFAULT_GENERATORS: readonly WorldLabGeneratorOption[] = [
  {
    id: 'ring-v1',
    label: 'Standard Ring (ring-v1)',
    description: 'Default deterministic Ringworld continents, rivers, biomes, and mountain chains.',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'oneill-habitat-v1',
    label: 'O’Neill Habitat · Option A (oneill-habitat-v1)',
    description: 'Continuous interior valley, axial rivers, terraced ridges, and cap foothills.',
    recommendedEnds: 'caps',
    recommendedBands: 1,
  },
  {
    id: 'oneill-banded-v1',
    label: 'O’Neill Banded · Option B (oneill-banded-v1)',
    description: 'Three alternating habitable land strips framed by three window valleys.',
    recommendedEnds: 'caps',
    recommendedBands: 6,
  },
];

const PRESET_MAP = new Map<WorldLabPresetId, WorldLabPreset>(
  WORLD_LAB_PRESETS.map((p) => [p.id, p]),
);

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function presetById(id: string | null | undefined): WorldLabPreset {
  if (id && PRESET_MAP.has(id as WorldLabPresetId)) {
    return PRESET_MAP.get(id as WorldLabPresetId) as WorldLabPreset;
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
        preset = 'rama';
      } else {
        preset = 'island-three';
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

    // Preserve /r/<ring> or /w/<ring> root ring path, dropping stale sector coords when
    // switching between incompatible geometries (e.g. open ring -> closed cylinder).
    const prevEnds = url.searchParams.get('ends')?.trim().toLowerCase() === 'caps' ? 'caps' : 'rim';
    if (prevEnds !== ends) {
      const match = /^\/([rw])\/([^/]+)/.exec(url.pathname);
      if (match) {
        url.pathname = `/${match[1]}/${match[2]}`;
      }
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
    const nextFlags = flags.filter(
      (f) =>
        f !== ONEILL_CYLINDER_FLAG &&
        f !== `no-${ONEILL_CYLINDER_FLAG}` &&
        f !== `-${ONEILL_CYLINDER_FLAG}`,
    );
    if (!nextFlags.includes(WORLD_LAB_FLAG)) nextFlags.push(WORLD_LAB_FLAG);
    if (ends === 'caps') nextFlags.push(ONEILL_CYLINDER_FLAG);
    url.searchParams.delete('flags');
    url.searchParams.set('flags', nextFlags.join(','));

    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/r/amber-hollow?flags=world-lab';
  }
}

export function normalizeWorldLabDetail(raw: unknown): WorldLabDetail {
  const fallbackSelection: WorldLabSelection = {
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'ring-v1',
  };
  if (!raw || typeof raw !== 'object') {
    return { active: false, currentHref: '/r/amber-hollow', selection: fallbackSelection };
  }
  const obj = raw as Record<string, unknown>;
  const active = obj.active === true;
  const open = typeof obj.open === 'boolean' ? obj.open : undefined;
  const currentHref =
    typeof obj.currentHref === 'string' && obj.currentHref.trim()
      ? obj.currentHref.trim()
      : '/r/amber-hollow';
  const rawSel =
    obj.selection && typeof obj.selection === 'object'
      ? (obj.selection as Record<string, unknown>)
      : null;
  const parsed = parseWorldLabSelectionFromHref(currentHref);
  const preset = presetById(typeof rawSel?.preset === 'string' ? rawSel.preset : parsed.preset).id;
  const ends: WorldLabEnds =
    rawSel?.ends === 'caps' ? 'caps' : rawSel?.ends === 'rim' ? 'rim' : parsed.ends;
  const bands: WorldLabBands =
    ends === 'caps' && (rawSel?.bands === 6 || (rawSel?.bands === undefined && parsed.bands === 6))
      ? 6
      : 1;
  const generator = sanitizeGeneratorId(rawSel?.generator, parsed.generator);

  let generators: WorldLabGeneratorOption[] | undefined;
  if (Array.isArray(obj.generators)) {
    const out: WorldLabGeneratorOption[] = [];
    const seen = new Set<string>();
    for (const g of obj.generators) {
      if (!g || typeof g !== 'object') continue;
      const item = g as Record<string, unknown>;
      const id = sanitizeGeneratorId(item.id, '');
      const label = typeof item.label === 'string' ? item.label.trim().slice(0, 80) : '';
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        label,
        description:
          typeof item.description === 'string' ? item.description.trim().slice(0, 160) : '',
        ...(item.recommendedEnds === 'caps' || item.recommendedEnds === 'rim'
          ? { recommendedEnds: item.recommendedEnds }
          : {}),
        ...(item.recommendedBands === 1 || item.recommendedBands === 6
          ? { recommendedBands: item.recommendedBands }
          : {}),
      });
    }
    if (out.length > 0) generators = out;
  }

  return {
    active,
    ...(open !== undefined ? { open } : {}),
    currentHref,
    selection: { preset, ends, bands, generator },
    ...(generators ? { generators } : {}),
  };
}
