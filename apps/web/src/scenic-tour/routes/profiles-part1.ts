import type { ScenicGeneratorTourProfile } from './types.ts';

export const GENERATOR_TOUR_PROFILES_PART1: Readonly<Record<string, ScenicGeneratorTourProfile>> = {
  'ring-v1': {
    generatorId: 'ring-v1',
    title: 'Open Ring Scenic Flyover',
    stops: [
      {
        label: 'Coastal Bay Glide',
        subtitle: 'Low flight above turquoise bays and sculpted coastlines',
        aglM: 42,
      },
      {
        label: 'Highland Overlook',
        subtitle: 'Cresting local ridge topography',
        aglM: 52,
      },
      {
        label: 'River Valley Cascade',
        subtitle: 'Sweeping across carved river valleys and forested terraces',
        aglM: 68,
      },
      {
        label: 'Dawn Arch Vista',
        subtitle: 'Framing the sunlit Open Ring arch and terminator bands overhead',
        aglM: 165,
      },
      {
        label: 'High-Altitude Horizon Cruise',
        subtitle: '650 m AGL cruise across distant clouds, cobalt seas, and canopy ridges',
        aglM: 650,
      },
    ],
  },
  'archipelago-v1': {
    generatorId: 'archipelago-v1',
    title: 'Archipelago Lagoon Flyover',
    stops: [
      {
        label: 'Coastal Lagoon Skim',
        subtitle: 'Low skimming flight over turquoise lagoons and sandbars',
        aglM: 28,
      },
      {
        label: 'Volcanic Atoll Crest',
        subtitle: 'Sweeping over jagged volcanic island peaks and surf rims',
        aglM: 48,
      },
      {
        label: 'Barrier Reef Channel',
        subtitle: 'Gliding down sunlit coral passages and emerald shoals',
        aglM: 40,
      },
      {
        label: 'Oceanic Arch Horizon',
        subtitle: 'Framing the illuminated Open Ring arch above open archipelago waters',
        aglM: 145,
      },
      {
        label: 'Island-Chain Horizon Cruise',
        subtitle: '520 m AGL panorama across curving island arcs and cobalt trenches',
        aglM: 520,
      },
    ],
  },
  'canyon-rift-v1': {
    generatorId: 'canyon-rift-v1',
    title: 'Canyon Rift Gorge Sweep',
    stops: [
      {
        label: 'Red-Rock Rim Glide',
        subtitle: 'Tracing layered sandstone cliff rims above deep fracture valleys',
        aglM: 45,
      },
      {
        label: 'Mesa Plateau Overlook',
        subtitle: 'Rising across flat-topped mesas and wind-carved buttes',
        aglM: 58,
      },
      {
        label: 'Tectonic Gorge Sweep',
        subtitle: 'Weaving along shadowed canyon walls and braided riverbeds',
        aglM: 55,
      },
      {
        label: 'Rift-Wall Arch Vista',
        subtitle: 'Looking upward from red-rock canyons toward the glowing sky arch',
        aglM: 175,
      },
      {
        label: 'High Plateau Horizon Cruise',
        subtitle: '680 m AGL sweep over stratified rift basins and distant escarpments',
        aglM: 680,
      },
    ],
  },
  'alpine-fjord-v1': {
    generatorId: 'alpine-fjord-v1',
    title: 'Alpine Fjord & Cirque Flyover',
    stops: [
      {
        label: 'Glacial Fjord Inlet',
        subtitle: 'Low glide above deep sapphire sea-inlets and dark slate walls',
        aglM: 34,
      },
      {
        label: 'Snow-Capped Cirque Wall',
        subtitle: 'Skimming sheer glaciated peaks and wind-swept snow ridges',
        aglM: 65,
      },
      {
        label: 'Hanging Tarn Cascade',
        subtitle: 'Tracing elevated alpine lakes spilling toward the fjord below',
        aglM: 62,
      },
      {
        label: 'Alpine Dawn Arch Vista',
        subtitle: 'Framing backlit summits against the overhead Open Ring arch',
        aglM: 190,
      },
      {
        label: 'Glaciated Summit Cruise',
        subtitle: '720 m AGL alpine panorama across U-shaped fjords and snowfields',
        aglM: 720,
      },
    ],
  },
  'terraced-garden-v1': {
    generatorId: 'terraced-garden-v1',
    title: 'Terraced Garden Canal Sweep',
    stops: [
      {
        label: 'Grand Canal Glide',
        subtitle: 'Smooth low flight along the central axial irrigation canal',
        aglM: 30,
      },
      {
        label: 'Stepped Terrace Overlook',
        subtitle: 'Ascending 8-tier stone retaining walls and cultivated green benches',
        aglM: 46,
      },
      {
        label: 'Orchard Feeder Cascade',
        subtitle: 'Sweeping across orthogonal feeder channels and sunken orchard basins',
        aglM: 52,
      },
      {
        label: 'Pastoral Arch Vista',
        subtitle: 'Viewing stepped emerald amphitheaters beneath the sunlit ring arch',
        aglM: 155,
      },
      {
        label: 'Pastoral Basin Horizon Cruise',
        subtitle: '560 m AGL sweep across geometric terraces and gleaming waterways',
        aglM: 560,
      },
    ],
  },
  'volcanic-caldera-v1': {
    generatorId: 'volcanic-caldera-v1',
    title: 'Volcanic Caldera Rim Flyover',
    stops: [
      {
        label: 'Obsidian Caldera Skim',
        subtitle: 'Low pass across dark basalt ledges and turquoise crater lakes',
        aglM: 44,
      },
      {
        label: 'Annular Crater Crest',
        subtitle: 'Cresting steep collapsed volcanic rim walls',
        aglM: 68,
      },
      {
        label: 'Geothermal Shelf Glide',
        subtitle: 'Sweeping over terraced fumarole basins and mineral valleys',
        aglM: 54,
      },
      {
        label: 'Caldera Arch Vista',
        subtitle: 'Framing the backlit caldera ring against the overhead arch',
        aglM: 180,
      },
      {
        label: 'Volcanic Horizon Cruise',
        subtitle: '660 m AGL view across nested calderas and steaming volcanic ridges',
        aglM: 660,
      },
    ],
  },
  'coral-atoll-v1': {
    generatorId: 'coral-atoll-v1',
    title: 'Coral Atoll Barrier Reef Tour',
    stops: [
      {
        label: 'Emerald Lagoon Skim',
        subtitle: 'Low skimming pass above shallow coral shelves and sandy flats',
        aglM: 24,
      },
      {
        label: 'Barrier Reef Necklace',
        subtitle: 'Tracing curving white-sand motu islets and breaking reef surf',
        aglM: 38,
      },
      {
        label: 'Tidal Pass Sweep',
        subtitle: 'Gliding through sunlit turquoise passages into open ocean',
        aglM: 36,
      },
      {
        label: 'Atoll Horizon Arch Vista',
        subtitle: 'Framing glowing reef rings beneath the distant Open Ring arch',
        aglM: 140,
      },
      {
        label: 'Sapphire Trench Cruise',
        subtitle: '500 m AGL cruise over annular coral lagoons and deep blue abysses',
        aglM: 500,
      },
    ],
  },
  'desert-dunes-v1': {
    generatorId: 'desert-dunes-v1',
    title: 'Desert Dunes & Oasis Flyover',
    stops: [
      {
        label: 'Barchan Dune Crest',
        subtitle: 'Low wind-sculpted glide over sweeping golden barchan slip-faces',
        aglM: 32,
      },
      {
        label: 'Sandstone Yardang Mesas',
        subtitle: 'Skimming stratified wind-carved sandstone ridges and erg corridors',
        aglM: 58,
      },
      {
        label: 'Emerald Oasis Basin',
        subtitle: 'Dropping across sunken palm-fringed oasis pools in the desert sea',
        aglM: 38,
      },
      {
        label: 'Golden Erg Arch Vista',
        subtitle: 'Framing sunbaked sand-seas beneath the gleaming Open Ring arch',
        aglM: 165,
      },
      {
        label: 'Desert Sea Horizon Cruise',
        subtitle: '600 m AGL panoramic sweep over star-dune ergs and distant yardangs',
        aglM: 600,
      },
    ],
  },
  'glacial-icecap-v1': {
    generatorId: 'glacial-icecap-v1',
    title: 'Glacial Icecap & Nunataks Tour',
    stops: [
      {
        label: 'Calving Ice-Shelf Bay',
        subtitle: 'Low glide above fractured sea-ice bays and turquoise glacial water',
        aglM: 34,
      },
      {
        label: 'Granite Nunatak Shoulder',
        subtitle: 'Cresting broad-shouldered dark granite peaks piercing the ice dome',
        aglM: 70,
      },
      {
        label: 'Meltwater Outlet Gorge',
        subtitle: 'Tracing deeply carved glacial outlet valleys down to the coast',
        aglM: 56,
      },
      {
        label: 'Polar Dome Arch Vista',
        subtitle: 'Framing bright polar snow-sastrugi beneath the sunlit overhead arch',
        aglM: 185,
      },
      {
        label: 'Ice Sheet Horizon Cruise',
        subtitle: '700 m AGL cruise across polar ice domes, nunataks, and outlet bays',
        aglM: 700,
      },
    ],
  },
  'karst-towers-v1': {
    generatorId: 'karst-towers-v1',
    title: 'Karst Towers & Emerald Rivers Tour',
    stops: [
      {
        label: 'Emerald River Bend',
        subtitle: 'Low winding glide above jade karst rivers and pale gravel bars',
        aglM: 32,
      },
      {
        label: 'Limestone Karst Spires',
        subtitle: 'Weaving past mossy-crowned limestone towers and sheer pale cliffs',
        aglM: 64,
      },
      {
        label: 'Misty Doline Sinkhole',
        subtitle: 'Sweeping across sunken emerald sinkhole pools and valley meadows',
        aglM: 48,
      },
      {
        label: 'Pinnacle Mist Arch Vista',
        subtitle: 'Framing layered karst silhouettes against the overhead sky arch',
        aglM: 170,
      },
      {
        label: 'Karst Cathedral Horizon Cruise',
        subtitle: '620 m AGL panorama over Guilin-style spire clusters and river valleys',
        aglM: 620,
      },
    ],
  },
  'braided-delta-v1': {
    generatorId: 'braided-delta-v1',
    title: 'Braided River Delta Sweep',
    stops: [
      {
        label: 'Sunlit Sandbar Shoals',
        subtitle: 'Low glide over translucent turquoise shallows and golden sandbars',
        aglM: 26,
      },
      {
        label: 'Braided Channel Weave',
        subtitle: 'Tracing interlacing alluvial waterways around teardrop green islands',
        aglM: 44,
      },
      {
        label: 'Oxbow Lagoon Overlook',
        subtitle: 'Skimming quiet curved backwater lagoons tucked into fertile floodplains',
        aglM: 42,
      },
      {
        label: 'Alluvial Plain Arch Vista',
        subtitle: 'Viewing gleaming braided river webs beneath the illuminated arch',
        aglM: 145,
      },
      {
        label: 'Delta Estuary Horizon Cruise',
        subtitle: '540 m AGL sweep across braided channels, shoals, and outer valley bluffs',
        aglM: 540,
      },
    ],
  },
};
