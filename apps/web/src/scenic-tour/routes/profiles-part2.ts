import type { ScenicGeneratorTourProfile } from './types.ts';

export const GENERATOR_TOUR_PROFILES_PART2: Readonly<Record<string, ScenicGeneratorTourProfile>> = {
  'mesa-buttes-v1': {
    generatorId: 'mesa-buttes-v1',
    title: 'Red-Rock Mesas & Buttes Sweep',
    stops: [
      {
        label: 'Arroyo Wash Glide',
        subtitle: 'Low skimming flight down winding terracotta arroyos between cliff aprons',
        aglM: 34,
      },
      {
        label: 'Flat-Topped Caprock Mesa',
        subtitle: 'Cresting stratified sandstone tablelands and sculpted desert buttes',
        aglM: 58,
      },
      {
        label: 'Red-Rock Oasis Basin',
        subtitle: 'Sweeping across emerald desert oasis pools tucked into sheltered bends',
        aglM: 40,
      },
      {
        label: 'Monument Arch Horizon',
        subtitle: 'Framing sun-drenched sandstone mesas beneath the glowing overhead arch',
        aglM: 170,
      },
      {
        label: 'Painted Desert Horizon Cruise',
        subtitle: '640 m AGL sweep across Monument-Valley mesas, washes, and distant rims',
        aglM: 640,
      },
    ],
  },
  'basalt-columns-v1': {
    generatorId: 'basalt-columns-v1',
    title: 'Basalt Columns & Sea-Stack Tour',
    stops: [
      {
        label: 'Hexagonal Sea-Cliff Skim',
        subtitle: 'Low flight past dark terraced basalt headlands and foaming surf ledges',
        aglM: 34,
      },
      {
        label: 'Basalt Causeway Terrace',
        subtitle: 'Gliding above stepped hexagonal rock benches and windswept sea stacks',
        aglM: 54,
      },
      {
        label: 'Tidal Surge Gorge',
        subtitle: 'Tracing flooded basalt sea-inlets carving deep into volcanic cliffs',
        aglM: 44,
      },
      {
        label: 'Sea-Stack Arch Vista',
        subtitle: 'Framing dark volcanic pillars against the bright Open Ring sky arch',
        aglM: 165,
      },
      {
        label: 'Columnar Headland Horizon Cruise',
        subtitle: '600 m AGL panorama over hexagonal cliffs, tidal coves, and cobalt sea',
        aglM: 600,
      },
    ],
  },
  'salt-flats-v1': {
    generatorId: 'salt-flats-v1',
    title: 'Salar Salt Flats Mirage Sweep',
    stops: [
      {
        label: 'Mirror Brine Pan Skim',
        subtitle: 'Ultra-smooth low glide across shallow sky-reflecting crystalline brine pans',
        aglM: 22,
      },
      {
        label: 'Highland Salt Ridge Crest',
        subtitle: 'Rising over rim-flanking arid salt-encrusted hills and mineral terraces',
        aglM: 52,
      },
      {
        label: 'Polygonal Crust Corridor',
        subtitle: 'Sweeping across vast flat white salt basins and bright turquoise pools',
        aglM: 32,
      },
      {
        label: 'Sky-Mirror Arch Vista',
        subtitle: 'Viewing the Open Ring arch mirrored cleanly across calm salt waters',
        aglM: 145,
      },
      {
        label: 'Salar Horizon Mirage Cruise',
        subtitle: '540 m AGL cruise across gleaming salt plains and highland escarpments',
        aglM: 540,
      },
    ],
  },
  'cloud-forest-v1': {
    generatorId: 'cloud-forest-v1',
    title: 'Tepui Cloud Forest Canopy Tour',
    stops: [
      {
        label: 'Misty Jungle Valley Glide',
        subtitle: 'Low canopy pass over winding emerald rivers and lush rainforest valleys',
        aglM: 38,
      },
      {
        label: 'Flat-Topped Tepui Summit',
        subtitle: 'Skimming sheer tabletop tepui plateaus rising above the valley mist',
        aglM: 74,
      },
      {
        label: 'Waterfall Plunge Basin',
        subtitle: 'Sweeping past cliffside cascade pools and mossy emerald gorges',
        aglM: 56,
      },
      {
        label: 'Cloud-Canopy Arch Vista',
        subtitle: 'Framing sunlit tepui crowns against the sweeping overhead Open Ring arch',
        aglM: 185,
      },
      {
        label: 'Tepui Escarpment Horizon Cruise',
        subtitle: '680 m AGL panorama over emerald tabletop highlands and misty river basins',
        aglM: 680,
      },
    ],
  },
  'badlands-hoodoos-v1': {
    generatorId: 'badlands-hoodoos-v1',
    title: 'Painted Badlands & Hoodoos Tour',
    stops: [
      {
        label: 'Dry Arroyo Run',
        subtitle: 'Low pass along an incised wash between banded sandstone benches',
        aglM: 30,
      },
      {
        label: 'Hoodoo Amphitheatre',
        subtitle: 'Weaving past fluted stone pillars on the rim of an eroded bowl',
        aglM: 64,
      },
      {
        label: 'Tinaja Pools',
        subtitle: 'Rock-basin pools catching light on the red flats',
        aglM: 48,
      },
      {
        label: 'Striped Bench Arch Vista',
        subtitle: 'Terracotta and ochre strata stepping away beneath the overhead arch',
        aglM: 170,
      },
      {
        label: 'Red-Rock Horizon Cruise',
        subtitle: '600 m AGL panorama over painted benches and sweeping flats',
        aglM: 600,
      },
    ],
  },
  'glacial-lagoons-v1': {
    generatorId: 'glacial-lagoons-v1',
    title: 'Glacial Lagoons & Iceberg Sweep',
    stops: [
      {
        label: 'Turquoise Brash-Ice Skim',
        subtitle: 'Low pass across milky proglacial meltwater lagoons and drifting brash ice',
        aglM: 30,
      },
      {
        label: 'Calving Tidewater Face',
        subtitle: 'Skimming sheer crevassed glacier cliffs spilling into deep fjord basins',
        aglM: 62,
      },
      {
        label: 'Basalt Moraine Spit',
        subtitle: 'Tracing dark volcanic moraine bars and braided glacial outwash streams',
        aglM: 44,
      },
      {
        label: 'Iceberg Lagoon Arch Vista',
        subtitle: 'Framing pale blue tabular bergs beneath the sunlit overhead Open Ring arch',
        aglM: 175,
      },
      {
        label: 'Glacial Outwash Horizon Cruise',
        subtitle: '640 m AGL panorama over calving ice tongues, lagoons, and dark coastal spits',
        aglM: 640,
      },
    ],
  },
  'sea-stacks-v1': {
    generatorId: 'sea-stacks-v1',
    title: 'Sea-Stack Headland & Arch Tour',
    stops: [
      {
        label: 'Surf-Carved Sea-Stack Skim',
        subtitle: 'Low coastal glide threading towering limestone stacks and foaming surge pools',
        aglM: 32,
      },
      {
        label: 'Headland Cliff Promontory',
        subtitle: 'Cresting windswept coastal headlands and sculpted natural sea arches',
        aglM: 58,
      },
      {
        label: 'Emerald Tidal Cove',
        subtitle: 'Sweeping across sheltered turquoise coves, sea caves, and bright reef ledges',
        aglM: 40,
      },
      {
        label: 'Headland Arch Horizon',
        subtitle: 'Framing jagged sea-stack silhouettes against the illuminated Open Ring arch',
        aglM: 165,
      },
      {
        label: 'Coastal Stacks Horizon Cruise',
        subtitle: '580 m AGL sweep over dramatic limestone headlands, arches, and cobalt straits',
        aglM: 580,
      },
    ],
  },
  'limestone-cenotes-v1': {
    generatorId: 'limestone-cenotes-v1',
    title: 'Limestone Cenotes & Karst Sinkholes Tour',
    stops: [
      {
        label: 'Emerald Cenote Rim Glide',
        subtitle: 'Low canopy pass peering down into glowing turquoise karst sinkhole pools',
        aglM: 30,
      },
      {
        label: 'Karst Limestone Shelf',
        subtitle: 'Skimming mossy plateau ridges linking sunlit jungle-ringed cenote bowls',
        aglM: 54,
      },
      {
        label: 'Subterranean Spring Cascade',
        subtitle: 'Tracing crystal-clear mineral streams connecting sunken limestone basins',
        aglM: 42,
      },
      {
        label: 'Cenote Canopy Arch Vista',
        subtitle: 'Framing luminous sinkhole mirrors beneath the sweeping overhead Open Ring arch',
        aglM: 160,
      },
      {
        label: 'Karst Plateau Horizon Cruise',
        subtitle: '560 m AGL panorama across emerald cenote clusters and lush limestone flats',
        aglM: 560,
      },
    ],
  },
  'oneill-habitat-v1': {
    generatorId: 'oneill-habitat-v1',
    title: "O'Neill Continuous Habitat Flythrough",
    stops: [
      {
        label: 'Land-Strip Valley Glide',
        subtitle: 'Curving interior valley beneath the rotating cylinder sky',
        aglM: 24,
      },
      {
        label: 'Curved Valley Panorama',
        subtitle: 'Continuous green cylinder bowl curving seamlessly overhead',
        aglM: 95,
      },
      {
        label: 'High Zero-G Axis Panorama',
        subtitle: 'Weightless drift near the spin axis overlooking the inverted sky-valley',
        aglM: 600,
      },
      {
        label: 'End-Cap Basin Approach',
        subtitle: 'Framing the terraced hemispherical end-cap wall and axial docking hub',
        aglM: 220,
      },
      {
        label: 'Opposite Cylinder Ridge',
        subtitle: 'Full-habitat sweep across curving valleys, interior clouds, and end-caps',
        aglM: 420,
      },
    ],
  },
  'oneill-banded-v1': {
    generatorId: 'oneill-banded-v1',
    title: "O'Neill Island Three 3+3 Banded Flythrough",
    stops: [
      {
        label: 'Land Strip Overlook',
        subtitle: 'Centered above Land Strip 1 beneath rotating clouds and inverted hills',
        aglM: 26,
      },
      {
        label: 'Aerial Window & 45° Mirror Vista',
        subtitle: 'Skimming a 60° glazed star-window facing the 45° external solar mirrors',
        aglM: 95,
      },
      {
        label: 'High Zero-G Axis Panorama',
        subtitle: 'Weightless spin-axis vista framing all 3 alternating land and glass bands',
        aglM: 600,
      },
      {
        label: 'End-Cap Basin Approach',
        subtitle: 'Framing the terraced hemispherical end-cap dome and axial hub',
        aglM: 220,
      },
      {
        label: 'Opposite Land Strip Ridge',
        subtitle: 'Banking cleanly onto the opposite habitable land strip across the cylinder',
        aglM: 380,
      },
    ],
  },
  'mangrove-deltas-v1': {
    generatorId: 'mangrove-deltas-v1',
    title: 'Mangrove Deltas & Tidal Canopy Sweep',
    stops: [
      {
        label: 'Tidal Root-Channel Skim',
        subtitle: 'Low glide threading warm estuary channels and braided mangrove root islands',
        aglM: 26,
      },
      {
        label: 'Elevated Delta Levee',
        subtitle: 'Cresting lush coastal hammock ridges rising above flooded tidal flats',
        aglM: 44,
      },
      {
        label: 'Bioluminescent Backwater Cove',
        subtitle: 'Sweeping over calm sheltered lagoons tucked deep inside the mangrove fan',
        aglM: 34,
      },
      {
        label: 'Estuary Canopy Arch Vista',
        subtitle: 'Framing woven emerald delta waterways beneath the glowing Open Ring arch',
        aglM: 150,
      },
      {
        label: 'Mangrove Archipelago Horizon Cruise',
        subtitle: '520 m AGL panorama across tidal sandbars, root islands, and sunlit shoals',
        aglM: 520,
      },
    ],
  },
  'obsidian-steppes-v1': {
    generatorId: 'obsidian-steppes-v1',
    title: 'Obsidian Steppes & Volcanic Rift Tour',
    stops: [
      {
        label: 'Black-Glass Terrace Skim',
        subtitle:
          'Low pass across gleaming volcanic obsidian shelves and wind-scoured basalt flats',
        aglM: 36,
      },
      {
        label: 'Fractured Basalt Escarpment',
        subtitle: 'Cresting stepped obsidian ridges and jagged dark-glass rift scarps',
        aglM: 64,
      },
      {
        label: 'Geothermal Rift Basin',
        subtitle: 'Gliding over steaming mineral pools tucked along glowing volcanic fissures',
        aglM: 48,
      },
      {
        label: 'Obsidian Horizon Arch Vista',
        subtitle: 'Framing reflective volcanic plains beneath the sunlit overhead Open Ring arch',
        aglM: 175,
      },
      {
        label: 'Volcanic Steppe Horizon Cruise',
        subtitle: '640 m AGL sweep across dark obsidian plateaus, rifts, and distant ridges',
        aglM: 640,
      },
    ],
  },
  'bioluminescent-fjords-v1': {
    generatorId: 'bioluminescent-fjords-v1',
    title: 'Bioluminescent Fjords & Sea-Glow Tour',
    stops: [
      {
        label: 'Luminous Fjord Narrows',
        subtitle:
          'Low glide threading steep glacial sea-cliffs and glowing cyan bioluminescent tides',
        aglM: 32,
      },
      {
        label: 'Hanging Meltwater Rim',
        subtitle:
          'Cresting carved granite fjord benches with plunging cascades into dark sea-inlets',
        aglM: 66,
      },
      {
        label: 'Phosphor Headland Cove',
        subtitle:
          'Sweeping over sheltered twilight bays where drifting sea-phosphor lights the shore',
        aglM: 44,
      },
      {
        label: 'Fjordland Arch Reflection',
        subtitle: 'Framing mirror-calm deep glacial inlets beneath the rising Open Ring arch',
        aglM: 170,
      },
      {
        label: 'Sea-Glow Archipelago Panorama',
        subtitle:
          '610 m AGL sweep over braided glacial fjords, snow-dusted peaks, and glowing coves',
        aglM: 610,
      },
    ],
  },
  'redwood-calderas-v1': {
    generatorId: 'redwood-calderas-v1',
    title: 'Redwood Calderas & Misty Basin Tour',
    stops: [
      {
        label: 'Giant Redwood Canopy Skim',
        subtitle:
          'Low glide weaving through mist-draped coastal redwood crowns and sunlit fog banks',
        aglM: 38,
      },
      {
        label: 'Caldera Rim Overlook',
        subtitle: 'Cresting forested volcanic crater walls framing ancient emerald lake basins',
        aglM: 74,
      },
      {
        label: 'Thermal Cedar Ravine',
        subtitle:
          'Sweeping down mossy gorges where warm caldera mist rises through towering groves',
        aglM: 52,
      },
      {
        label: 'Redwood Bowl Arch Vista',
        subtitle:
          'Framing volcanic caldera lakes and giant timber stands beneath the overhead arch',
        aglM: 185,
      },
      {
        label: 'Caldera Forest Horizon Cruise',
        subtitle:
          '640 m AGL panorama across concentric crater ridges, misty valleys, and redwood crowns',
        aglM: 640,
      },
    ],
  },
};
