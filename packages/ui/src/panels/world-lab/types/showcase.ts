// World Lab showcase categories, cards, filtering and card URLs (split from `activity.ts`, #7094).
import type { WorldLabBands, WorldLabEnds, WorldLabPresetId } from './core.ts';
import { buildWorldLabUrl } from './url.ts';

export type WorldLabShowcaseCategory =
  | 'all'
  | 'habitats'
  | 'oceans-ice'
  | 'peaks-canyons'
  | 'arid-volcanic'
  | 'lush-wetlands';

export const WORLD_LAB_SHOWCASE_CATEGORIES: readonly {
  readonly id: WorldLabShowcaseCategory;
  readonly label: string;
}[] = [
  { id: 'all', label: 'All' },
  { id: 'habitats', label: 'Habitats' },
  { id: 'oceans-ice', label: 'Oceans & Ice' },
  { id: 'peaks-canyons', label: 'Peaks & Canyons' },
  { id: 'arid-volcanic', label: 'Arid & Volcanic' },
  { id: 'lush-wetlands', label: 'Lush & Wetlands' },
];

export interface WorldLabShowcaseCard {
  readonly id: string;
  readonly label: string;
  readonly tag: string;
  readonly category: Exclude<WorldLabShowcaseCategory, 'all'>;
  readonly preset: WorldLabPresetId;
  readonly ends: WorldLabEnds;
  readonly bands: WorldLabBands;
  readonly generator: string;
  /** Curated zero-HUD render spectacles verified live on `main` that pair with this world. */
  readonly pairingFlags?: readonly string[];
}

export const WORLD_LAB_SHOWCASE_CARDS: readonly WorldLabShowcaseCard[] = [
  {
    id: 'classic-ringworld',
    label: 'Classic Open Ring',
    tag: 'Classic',
    category: 'habitats',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'ring-v1',
    pairingFlags: ['arch-optics', 'sun-shafts'],
  },
  {
    id: 'banded-cylinder',
    label: 'Banded Cylinder · 3+3',
    tag: "O'Neill",
    category: 'habitats',
    preset: 'banded-cylinder',
    ends: 'caps',
    bands: 6,
    generator: 'oneill-banded-v1',
    pairingFlags: ['oneill-mirror-glint', 'axial-beams', 'endcap-veil'],
  },
  {
    id: 'deep-cylinder-interior',
    label: 'Deep Cylinder Interior',
    tag: "O'Neill",
    category: 'habitats',
    preset: 'deep-cylinder',
    ends: 'caps',
    bands: 1,
    generator: 'oneill-habitat-v1',
    pairingFlags: ['cylinder-cityglow', 'endcap-veil'],
  },
  {
    id: 'volcanic-archipelago',
    label: 'Volcanic Archipelago',
    tag: 'Ocean',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'archipelago-v1',
    pairingFlags: ['sun-glitter', 'coastal-surf', 'sea-phosphor'],
  },
  {
    id: 'emerald-coral-atolls',
    label: 'Emerald Coral Atolls',
    tag: 'Ocean',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'coral-atoll-v1',
    pairingFlags: ['reef-shoals', 'lagoon-shafts', 'water-caustics'],
  },
  {
    id: 'polar-icecap',
    label: 'Polar Icecap',
    tag: 'Ice',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'glacial-icecap-v1',
    pairingFlags: ['diamond-dust', 'iceberg-drift', 'halo-sundogs'],
  },
  {
    id: 'basalt-columns',
    label: 'Basalt Columns',
    tag: 'Coast',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'basalt-columns-v1',
    pairingFlags: ['cliff-spray', 'coastal-surf', 'sea-traffic'],
  },
  {
    id: 'iceberg-glacial-lagoons',
    label: 'Iceberg Glacial Lagoons',
    tag: 'Glacial',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'glacial-lagoons-v1',
    pairingFlags: ['iceberg-drift', 'glacier-calving', 'diamond-dust'],
  },
  {
    id: 'sea-stack-headlands',
    label: 'Sea-Stack Headlands',
    tag: 'Coast',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'sea-stacks-v1',
    pairingFlags: ['cliff-spray', 'coastal-surf', 'kelp-forest'],
  },
  {
    id: 'bioluminescent-fjords',
    label: 'Bioluminescent Fjords',
    tag: 'Fjord',
    category: 'oceans-ice',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'bioluminescent-fjords-v1',
    pairingFlags: ['sea-phosphor', 'valley-mist'],
  },
  {
    id: 'glaciated-fjords',
    label: 'Glaciated Fjords',
    tag: 'Peaks',
    category: 'peaks-canyons',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'alpine-fjord-v1',
    pairingFlags: ['alpine-spindrift', 'valley-mist', 'lenticular-caps'],
  },
  {
    id: 'red-rock-canyons',
    label: 'Red-Rock Canyons',
    tag: 'Canyon',
    category: 'peaks-canyons',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'canyon-rift-v1',
    pairingFlags: ['canyon-swifts', 'sun-shafts'],
  },
  {
    id: 'karst-spires',
    label: 'Karst Spires',
    tag: 'Peaks',
    category: 'peaks-canyons',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'karst-towers-v1',
    pairingFlags: ['valley-mist', 'canyon-swifts', 'sky-flocks'],
  },
  {
    id: 'fist-of-god',
    label: 'Impact Spire',
    tag: 'Spire',
    category: 'peaks-canyons',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'fist-of-god-v1',
    pairingFlags: ['lenticular-caps', 'alpine-spindrift', 'subsun-glitter'],
  },
  {
    id: 'mesa-buttes',
    label: 'Mesa Buttes',
    tag: 'Peaks',
    category: 'peaks-canyons',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'mesa-buttes-v1',
    pairingFlags: ['canyon-swifts', 'dune-saltation'],
  },
  {
    id: 'volcanic-calderas',
    label: 'Volcanic Calderas',
    tag: 'Volcanic',
    category: 'arid-volcanic',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'volcanic-caldera-v1',
    pairingFlags: ['volcanic-embers', 'geothermal-plumes'],
  },
  {
    id: 'golden-dune-ergs',
    label: 'Golden Dune Ergs',
    tag: 'Arid',
    category: 'arid-volcanic',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'desert-dunes-v1',
    pairingFlags: ['sand-devils', 'dune-saltation'],
  },
  {
    id: 'salar-salt-flats',
    label: 'Salar Salt Flats',
    tag: 'Salt',
    category: 'arid-volcanic',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'salt-flats-v1',
    pairingFlags: ['salt-mirage', 'halo-sundogs'],
  },
  {
    id: 'painted-badlands-hoodoos',
    label: 'Painted Badlands & Hoodoos',
    tag: 'Badlands',
    category: 'arid-volcanic',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'badlands-hoodoos-v1',
    pairingFlags: ['sand-devils', 'canyon-swifts', 'sun-shafts'],
  },
  {
    id: 'obsidian-basalt-steppes',
    label: 'Obsidian Basalt Steppes',
    tag: 'Basalt',
    category: 'arid-volcanic',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'obsidian-steppes-v1',
    pairingFlags: ['caldera-glow', 'volcanic-embers', 'wind-ribbons'],
  },
  {
    id: 'terraced-canals',
    label: 'Terraced Canals',
    tag: 'Lush',
    category: 'lush-wetlands',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'terraced-garden-v1',
    pairingFlags: ['blossom-drift', 'meadow-fireflies', 'sky-rainbow'],
  },
  {
    id: 'braided-delta',
    label: 'Braided Delta',
    tag: 'Wetlands',
    category: 'lush-wetlands',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'braided-delta-v1',
    pairingFlags: ['river-rapids', 'valley-mist', 'sky-flocks'],
  },
  {
    id: 'tepui-cloud-forest',
    label: 'Tepui Cloud Forest',
    tag: 'Cloud',
    category: 'lush-wetlands',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'cloud-forest-v1',
    pairingFlags: ['canopy-mist', 'valley-mist', 'cloud-glories'],
  },
  {
    id: 'turquoise-cenotes',
    label: 'Turquoise Cenotes',
    tag: 'Karst',
    category: 'lush-wetlands',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'limestone-cenotes-v1',
    pairingFlags: ['lagoon-shafts', 'water-caustics', 'canopy-mist'],
  },
  {
    id: 'tidal-mangrove-deltas',
    label: 'Tidal Mangrove Deltas',
    tag: 'Estuary',
    category: 'lush-wetlands',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'mangrove-deltas-v1',
    pairingFlags: ['river-dragonflies', 'canopy-mist', 'meadow-fireflies'],
  },
  {
    id: 'redwood-mist-calderas',
    label: 'Redwood Mist Calderas',
    tag: 'Redwood',
    category: 'lush-wetlands',
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'redwood-calderas-v1',
    pairingFlags: ['canopy-mist', 'valley-mist', 'meadow-fireflies'],
  },
];

/** Filters World Lab 1-click showcase cards by category and optional case-insensitive search query. */
export function filterWorldLabShowcaseCards(
  category: WorldLabShowcaseCategory,
  rawQuery = '',
): readonly WorldLabShowcaseCard[] {
  const byCategory =
    category === 'all'
      ? WORLD_LAB_SHOWCASE_CARDS
      : WORLD_LAB_SHOWCASE_CARDS.filter((card) => card.category === category);
  const q = rawQuery.trim().toLowerCase();
  if (!q) return byCategory;
  return byCategory.filter((card) =>
    `${card.id} ${card.label} ${card.tag} ${card.generator} ${card.category} ${(card.pairingFlags ?? []).join(' ')}`
      .toLowerCase()
      .includes(q),
  );
}

/** Builds a clean shareable relative launch URL for a specific Showcase Card. */
export function buildShowcaseCardUrl(
  currentHref: string,
  card: WorldLabShowcaseCard,
  opts: {
    readonly seed?: string;
    readonly livingExplore?: boolean;
    readonly includePairings?: boolean;
  } = {},
): string {
  const base = buildWorldLabUrl(currentHref, {
    preset: card.preset,
    ends: card.ends,
    bands: card.bands,
    generator: card.generator,
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    livingExplore: opts.livingExplore !== false,
  });
  if (!opts.includePairings || !card.pairingFlags?.length) return base;
  try {
    const url = new URL(base, 'https://arcward.app');
    const flags = url.searchParams
      .getAll('flags')
      .flatMap((raw) => raw.split(','))
      .map((t) => t.trim())
      .filter(Boolean);
    for (const pf of card.pairingFlags) {
      if (!flags.includes(pf)) flags.push(pf);
    }
    url.searchParams.delete('flags');
    url.searchParams.set('flags', flags.join(','));
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return base;
  }
}
