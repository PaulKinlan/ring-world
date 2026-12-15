// Pure types, presets, generator catalog, and shareable URL builder for the World Lab
// Geometry & Generator Switcher (`?flags=world-lab`, #2219). Zero DOM or worker dependencies.

export const WORLD_LAB_FLAG = 'world-lab';
export const ONEILL_CYLINDER_FLAG = 'oneill-cylinder';
export const WORLD_LAB_LIVING_EXPLORE_FLAG = 'living-explore';
export const WORLD_LAB_EVENT = 'arcward:world-lab';
export const WORLD_LAB_APPLY_EVENT = 'arcward:world-lab-apply';
export const WORLD_LAB_READY_EVENT = 'arcward:world-lab-ready';

export type WorldLabEnds = 'rim' | 'caps';
export type WorldLabBands = 1 | 6;
export type WorldLabPresetId =
  | 'open-ring'
  | 'closed-cylinder'
  | 'banded-cylinder'
  | 'deep-cylinder';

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
  readonly circumferenceM?: number;
  readonly gravityG?: number;
}

export interface WorldLabSpecPhysics {
  readonly ends?: WorldLabEnds;
  readonly radiusM: number;
  readonly widthM: number;
  readonly gravityG: number;
  readonly spinMps?: number;
  readonly rotationS?: number;
}

export interface WorldLabCylinderPhysics {
  readonly gravityG: number;
  readonly radiusM: number;
  readonly diameterM: number;
  readonly rimSpinMps: number;
  readonly rotationS: number;
  readonly zeroGAltitudeM: number;
}

export type WorldLabGeneratorCategory = 'Classic' | "O'Neill Habitat" | 'Biomes';

export interface WorldLabGeneratorOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category?: WorldLabGeneratorCategory;
  readonly recommendedEnds?: WorldLabEnds;
  readonly recommendedBands?: WorldLabBands;
}

export interface WorldLabSelection {
  readonly preset: WorldLabPresetId;
  readonly ends: WorldLabEnds;
  readonly bands: WorldLabBands;
  readonly generator: string;
  /** Optional Open Ring / Habitat seed slug (`/r/<seed>` or `/w/<seed>`). */
  readonly seed?: string;
  /** When `true`, appends `living-explore` automatically to the launched & shared URL. */
  readonly livingExplore?: boolean;
}

export interface WorldLabDetail {
  readonly active: boolean;
  readonly open?: boolean;
  readonly currentHref: string;
  readonly selection: WorldLabSelection;
  readonly generators?: readonly WorldLabGeneratorOption[];
  readonly specPhysics?: WorldLabSpecPhysics;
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
    description: 'Classic Open Ring ribbon with rim walls and open atmospheric sky.',
    ends: 'rim',
    defaultBands: 1,
    defaultGenerator: 'ring-v1',
  },
  {
    id: 'closed-cylinder',
    label: 'Closed Cylinder · Continuous',
    dimensions: '32 km × 6.4 km',
    description:
      'O’Neill Option A closed cylinder with continuous 360° landscape and hemispherical end caps.',
    ends: 'caps',
    defaultBands: 1,
    defaultGenerator: 'oneill-habitat-v1',
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    gravityG: 1.0,
  },
  {
    id: 'banded-cylinder',
    label: 'Banded Cylinder · 3+3',
    dimensions: '32 km × 6.4 km · 3+3 Windows',
    description:
      'O’Neill Option B cylinder with 3 alternating 60° land valleys and 3 sunlit window strips.',
    ends: 'caps',
    defaultBands: 6,
    defaultGenerator: 'oneill-banded-v1',
    radiusM: 3_200,
    widthM: 32_000,
    circumferenceM: 20_480,
    gravityG: 1.0,
  },
  {
    id: 'deep-cylinder',
    label: 'Deep Cylinder',
    dimensions: '50 km × 16 km',
    description: 'Vast deep-space habitat cylinder with dramatic axial vistas and end caps.',
    ends: 'caps',
    defaultBands: 1,
    defaultGenerator: 'oneill-habitat-v1',
    radiusM: 8_000,
    widthM: 50_000,
    circumferenceM: 49_152,
    gravityG: 0.7,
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
    description: 'Default deterministic Open Ring continents, rivers, biomes, and mountain chains.',
    category: 'Classic',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'oneill-habitat-v1',
    label: 'O’Neill Habitat · Option A (oneill-habitat-v1)',
    description: 'Continuous interior valley, axial rivers, terraced ridges, and cap foothills.',
    category: "O'Neill Habitat",
    recommendedEnds: 'caps',
    recommendedBands: 1,
  },
  {
    id: 'oneill-banded-v1',
    label: 'O’Neill Banded · Option B (oneill-banded-v1)',
    description: 'Three alternating habitable land strips framed by three sunlit window valleys.',
    category: "O'Neill Habitat",
    recommendedEnds: 'caps',
    recommendedBands: 6,
  },
  {
    id: 'archipelago-v1',
    label: 'Volcanic Archipelago (archipelago-v1)',
    description:
      'Deep-cobalt global sea (~78% ocean) with crescent coral atolls, turquoise lagoons, and caldera spires.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'canyon-rift-v1',
    label: 'Grand Canyon Rift (canyon-rift-v1)',
    description:
      'Arid red-rock mesa plateaus carved by sinuous braided chasm rivers, stepped terraces, and escarpments.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'alpine-fjord-v1',
    label: 'Alpine Fjord (alpine-fjord-v1)',
    description: 'Glaciated U-shaped coastal fjords & snow-capped hanging lakes.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'terraced-garden-v1',
    label: 'Terraced Garden (terraced-garden-v1)',
    description: 'Pastoral stepped agricultural terraces & irrigation canals.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'volcanic-caldera-v1',
    label: 'Volcanic Caldera (volcanic-caldera-v1)',
    description:
      'Collapsed obsidian caldera rings, turquoise crater lakes & geothermal valley shelves.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'coral-atoll-v1',
    label: 'Coral Atoll (coral-atoll-v1)',
    description:
      'Sunlit shallow emerald lagoons, barrier reef necklaces & deep cobalt outer trenches.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'desert-dunes-v1',
    label: 'Desert Dunes & Oasis (desert-dunes-v1)',
    description:
      'Sweeping wind-sculpted barchan & star sand-dune ergs, sandstone yardangs & emerald desert oases.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'glacial-icecap-v1',
    label: 'Glacial Icecap & Nunataks (glacial-icecap-v1)',
    description:
      'Continental polar ice domes, jagged granite nunataks & fractured coastal ice-shelf bays.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'karst-towers-v1',
    label: 'Karst Limestone Spires (karst-towers-v1)',
    description:
      'Towering Guilin-style limestone karst spires, mist-draped valleys & winding emerald rivers.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'braided-delta-v1',
    label: 'Braided River Delta (braided-delta-v1)',
    description:
      'Weaving alluvial sandbars, braided river channels, fertile floodplains & oxbow lagoons.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'fist-of-god-v1',
    label: 'Impact Spire (fist-of-god-v1)',
    description:
      'Colossal Open Ring underside-meteor impact spire encircled by terraced caldera walls and six glacial canyons.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'mesa-buttes-v1',
    label: 'Stratified Mesa Buttes (mesa-buttes-v1)',
    description:
      'Monument-Valley stratified red-rock mesas, broad flat-topped sandstone buttes, dry arroyos & oasis basins.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'basalt-columns-v1',
    label: 'Coastal Basalt Columns (basalt-columns-v1)',
    description:
      'Stepped hexagonal basalt headlands, columnar coastal sea-stacks & sheltered emerald coves.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'salt-flats-v1',
    label: 'Salar Salt Flats (salt-flats-v1)',
    description:
      'Mirror-smooth hexagonal salt pans, lithium brine pools & ringing evaporite ridge rims.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'cloud-forest-v1',
    label: 'Tepui Cloud Forest (cloud-forest-v1)',
    description:
      'Sheer mist-wreathed sandstone tepui plateaus rising above lush tropical cloud-forest valleys.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'badlands-hoodoos-v1',
    label: 'Painted Badlands & Hoodoos (badlands-hoodoos-v1)',
    description:
      'Stratified terracotta sandstone benches, fluted hoodoo spires, incised dry arroyos & red-rock flats.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'glacial-lagoons-v1',
    label: 'Iceberg Glacial Lagoons (glacial-lagoons-v1)',
    description:
      'Serrated alpine moraines & calving glacier headwalls emptying into deep proglacial lagoons & barrier spits.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'sea-stacks-v1',
    label: 'Sea-Stack Headland Coast (sea-stacks-v1)',
    description:
      'Sculpted Pacific-coast headlands, crescent sand coves, terraced coastal bluffs & towering offshore sea-stacks.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'limestone-cenotes-v1',
    label: 'Turquoise Cenote Karst (limestone-cenotes-v1)',
    description:
      'Sunlit limestone plateau punctuated by deep circular turquoise sinkhole cenotes, scalloped rims & jungle basins.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'mangrove-deltas-v1',
    label: 'Tidal Mangrove Deltas (mangrove-deltas-v1)',
    description:
      'Braided estuarine river-delta islands, shallow tidal channels, warm silty sandbars & emerald mangrove hummocks.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'obsidian-steppes-v1',
    label: 'Obsidian Basalt Steppes (obsidian-steppes-v1)',
    description:
      'Stepped columnar basalt plateaus, fractured obsidian scarps, windswept mesas & deep tectonic rift lakes.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'bioluminescent-fjords-v1',
    label: 'Bioluminescent Fjords (bioluminescent-fjords-v1)',
    description:
      'Steep-walled coastal fjords, luminous tidal channels, hanging-valley waterfall benches & snow-dusted cirques.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
  {
    id: 'redwood-calderas-v1',
    label: 'Redwood Mist Calderas (redwood-calderas-v1)',
    description:
      'Monumental ringed caldera basins, sheltering mist-basin floors, stepped crater amphitheaters & thermal-spring lakes.',
    category: 'Biomes',
    recommendedEnds: 'rim',
    recommendedBands: 1,
  },
];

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
    pairingFlags: ['sea-phosphor', 'shore-glow', 'valley-mist'],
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
    pairingFlags: ['canyon-swifts', 'anticrepuscular-rays'],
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
    pairingFlags: ['salt-mirage', 'halo-sundogs', 'sun-pillars'],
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
    pairingFlags: ['sand-devils', 'canyon-swifts', 'anticrepuscular-rays'],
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

const STANDARD_GRAVITY_MPS2 = 9.80665;

/**
 * Computes cylinder rotational physics (`g_0`, diameter `2R`, rim spin `v_rim`, rotation period
 * `T`, and `0g` axis altitude `R`) from `specPhysics` when it matches the active cylinder or from
 * the selected cylinder preset. Returns `null` for open rings (`ends !== 'caps'`).
 */
export function computeCylinderPhysicsReadout(
  selection: WorldLabSelection,
  specPhysics?: WorldLabSpecPhysics | null,
): WorldLabCylinderPhysics | null {
  if (selection.ends !== 'caps') return null;
  const preset = presetById(selection.preset);
  const presetRadiusM = preset.radiusM ?? 3_200;
  const presetGravityG = preset.gravityG ?? 1.0;

  const useSpec =
    specPhysics != null &&
    specPhysics.ends === 'caps' &&
    Number.isFinite(specPhysics.radiusM) &&
    specPhysics.radiusM > 0 &&
    Number.isFinite(specPhysics.gravityG) &&
    specPhysics.gravityG > 0 &&
    Math.abs(specPhysics.radiusM - presetRadiusM) / presetRadiusM <= 0.15;

  const radiusM = useSpec ? specPhysics.radiusM : presetRadiusM;
  const gravityG = useSpec ? specPhysics.gravityG : presetGravityG;
  const rimSpinMps =
    useSpec &&
    typeof specPhysics.spinMps === 'number' &&
    Number.isFinite(specPhysics.spinMps) &&
    specPhysics.spinMps > 0
      ? specPhysics.spinMps
      : Math.sqrt(gravityG * STANDARD_GRAVITY_MPS2 * radiusM);
  const rotationS =
    useSpec &&
    typeof specPhysics.rotationS === 'number' &&
    Number.isFinite(specPhysics.rotationS) &&
    specPhysics.rotationS > 0
      ? specPhysics.rotationS
      : (2 * Math.PI * radiusM) / rimSpinMps;

  return {
    gravityG,
    radiusM,
    diameterM: radiusM * 2,
    rimSpinMps,
    rotationS,
    zeroGAltitudeM: radiusM,
  };
}

/** Hard upper bound on generator options accepted per World Lab payload. */
export const MAX_WORLD_LAB_GENERATORS = 128;

const MAX_WORLD_LAB_PHYSICS_MAG = 1e9;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripControlChars(raw).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function safeMetric(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, MAX_WORLD_LAB_PHYSICS_MAG);
}

export function formatCylinderPhysicsReadout(physics: WorldLabCylinderPhysics): {
  readonly gravity: string;
  readonly diameter: string;
  readonly rimSpin: string;
  readonly period: string;
  readonly zeroGAltitude: string;
} {
  const gravityG = safeMetric(physics?.gravityG);
  const diameterM = safeMetric(physics?.diameterM);
  const rimSpinMps = safeMetric(physics?.rimSpinMps);
  const rotationS = safeMetric(physics?.rotationS);
  const zeroGAltitudeM = safeMetric(physics?.zeroGAltitudeM);
  const periodMin = rotationS / 60;
  return {
    gravity: `${gravityG.toFixed(2)} g`,
    diameter: `${(diameterM / 1_000).toFixed(1)} km`,
    rimSpin: `${rimSpinMps.toFixed(1)} m/s`,
    period: `${rotationS.toFixed(1)} s (${periodMin.toFixed(2)} min)`,
    zeroGAltitude: `${(zeroGAltitudeM / 1_000).toFixed(2)} km`,
  };
}

function sanitizeSpecPhysics(raw: unknown): WorldLabSpecPhysics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const radiusM = own(r, 'radiusM');
  const widthM = own(r, 'widthM');
  const gravityG = own(r, 'gravityG');
  if (
    typeof radiusM !== 'number' ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0 ||
    typeof widthM !== 'number' ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    typeof gravityG !== 'number' ||
    !Number.isFinite(gravityG) ||
    gravityG <= 0
  ) {
    return undefined;
  }
  const rawEnds = own(r, 'ends');
  const ends: WorldLabEnds | undefined =
    rawEnds === 'caps' ? 'caps' : rawEnds === 'rim' ? 'rim' : undefined;
  const rawSpin = own(r, 'spinMps');
  const spinMps =
    typeof rawSpin === 'number' && Number.isFinite(rawSpin) && rawSpin > 0 ? rawSpin : undefined;
  const rawRot = own(r, 'rotationS');
  const rotationS =
    typeof rawRot === 'number' && Number.isFinite(rawRot) && rawRot > 0 ? rawRot : undefined;
  return {
    ...(ends ? { ends } : {}),
    radiusM,
    widthM,
    gravityG,
    ...(spinMps !== undefined ? { spinMps } : {}),
    ...(rotationS !== undefined ? { rotationS } : {}),
  };
}

export function normalizeWorldLabDetail(raw: unknown): WorldLabDetail {
  const fallbackSelection: WorldLabSelection = {
    preset: 'open-ring',
    ends: 'rim',
    bands: 1,
    generator: 'ring-v1',
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { active: false, currentHref: '/r/amber-hollow', selection: fallbackSelection };
  }
  const obj = raw as Record<string, unknown>;
  const active = own(obj, 'active') === true;
  const rawOpen = own(obj, 'open');
  const open = typeof rawOpen === 'boolean' ? rawOpen : undefined;
  const cleanedHref = cleanText(own(obj, 'currentHref'), 512);
  const currentHref = cleanedHref.length > 0 ? cleanedHref : '/r/amber-hollow';
  const rawSelectionVal = own(obj, 'selection');
  const rawSel =
    rawSelectionVal && typeof rawSelectionVal === 'object' && !Array.isArray(rawSelectionVal)
      ? (rawSelectionVal as Record<string, unknown>)
      : null;
  const parsed = parseWorldLabSelectionFromHref(currentHref);
  const selPreset = rawSel ? own(rawSel, 'preset') : undefined;
  const selEnds = rawSel ? own(rawSel, 'ends') : undefined;
  const selBands = rawSel ? own(rawSel, 'bands') : undefined;
  const selGen = rawSel ? own(rawSel, 'generator') : undefined;
  const selLiving = rawSel ? own(rawSel, 'livingExplore') : undefined;
  const preset = presetById(typeof selPreset === 'string' ? selPreset : parsed.preset).id;
  const ends: WorldLabEnds = selEnds === 'caps' ? 'caps' : selEnds === 'rim' ? 'rim' : parsed.ends;
  const bands: WorldLabBands =
    ends === 'caps' && (selBands === 6 || (selBands === undefined && parsed.bands === 6)) ? 6 : 1;
  const generator = sanitizeGeneratorId(selGen, parsed.generator);
  const livingExplore = typeof selLiving === 'boolean' ? selLiving : true;

  let generators: WorldLabGeneratorOption[] | undefined;
  const rawGenerators = own(obj, 'generators');
  if (Array.isArray(rawGenerators)) {
    const out: WorldLabGeneratorOption[] = [];
    const seen = new Set<string>();
    for (const g of rawGenerators) {
      if (out.length >= MAX_WORLD_LAB_GENERATORS) break;
      if (!g || typeof g !== 'object' || Array.isArray(g)) continue;
      const item = g as Record<string, unknown>;
      const id = sanitizeGeneratorId(own(item, 'id'), '');
      const label = cleanText(own(item, 'label'), 80);
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      const rawCat = own(item, 'category');
      const category: WorldLabGeneratorCategory | undefined =
        rawCat === 'Classic' || rawCat === "O'Neill Habitat" || rawCat === 'Biomes'
          ? rawCat
          : undefined;
      const rawRecEnds = own(item, 'recommendedEnds');
      const rawRecBands = own(item, 'recommendedBands');
      out.push({
        id,
        label,
        description: cleanText(own(item, 'description'), 160),
        ...(category ? { category } : {}),
        ...(rawRecEnds === 'caps' || rawRecEnds === 'rim' ? { recommendedEnds: rawRecEnds } : {}),
        ...(rawRecBands === 1 || rawRecBands === 6 ? { recommendedBands: rawRecBands } : {}),
      });
    }
    if (out.length > 0) generators = out;
  }

  const specPhysics = sanitizeSpecPhysics(own(obj, 'specPhysics'));

  return {
    active,
    ...(open !== undefined ? { open } : {}),
    currentHref,
    selection: { preset, ends, bands, generator, livingExplore },
    ...(generators ? { generators } : {}),
    ...(specPhysics ? { specPhysics } : {}),
  };
}
