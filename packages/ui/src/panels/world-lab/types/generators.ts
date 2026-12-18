// World Lab default generator catalog (split from `activity.ts`, #7094).
import type { WorldLabGeneratorOption } from './core.ts';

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
