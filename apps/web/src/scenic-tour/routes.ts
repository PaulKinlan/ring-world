// World-aware deterministic scenic tour routes for `?flags=scenic-tour`.
// Generates 5 tailored stops for Open Ringworlds vs O'Neill Cylinders (Option A & Option B)
// using WeakMap-cached `@arcward/worldgen` terrain heights and wrap-safe ring coordinates.
import {
  DEFAULT_WORLD_GENERATOR,
  type Ground,
  normalisePos,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { groundFor, ringContext } from '@arcward/worldgen';

export const SCENIC_TOUR_FLAG = 'scenic-tour';
export const SCENIC_TOUR_HOTKEY_CODE = 'KeyU';

const RIM_MARGIN_M = 160;
const CYLINDER_MAX_H_FRAC = 0.86;
const CYLINDER_AXIAL_CORE_H_FRAC = 0.82;
const CYLINDER_MAX_U_FRAC = 0.42;

export type ScenicTourWorldKind = 'ringworld' | 'oneill-continuous' | 'oneill-banded';

export interface ScenicTourStop {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly pos: RingPos;
  /** `[yawRad, pitchRad]` camera orientation at this stop. */
  readonly look: readonly [number, number];
  /** Seconds to pause calmly at this viewpoint before transiting. */
  readonly dwellS: number;
  /** Seconds to glide smoothly from this stop to the next stop. */
  readonly transitS: number;
}

export interface ScenicGeneratorStopCopy {
  readonly label: string;
  readonly subtitle: string;
  readonly aglM: number;
}

export interface ScenicGeneratorTourProfile {
  readonly generatorId: string;
  readonly title: string;
  readonly stops: readonly [
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
    ScenicGeneratorStopCopy,
  ];
}

export interface ScenicTourRoute {
  readonly kind: ScenicTourWorldKind;
  readonly generatorId: string;
  readonly title: string;
  readonly stops: readonly ScenicTourStop[];
}

export interface BuildScenicTourOptions {
  readonly ground?: Ground | null;
}

const groundCache = new WeakMap<RingSpec, Ground>();

function getGround(spec: RingSpec): Ground {
  let g = groundCache.get(spec);
  if (!g) {
    g = groundFor(ringContext(spec));
    groundCache.set(spec, g);
  }
  return g;
}

function clampU(u: number, spec: RingSpec): number {
  const halfW = spec.widthM * 0.5;
  const limit =
    spec.ends === 'caps'
      ? Math.min(halfW * (CYLINDER_MAX_U_FRAC * 2), Math.max(0, halfW - RIM_MARGIN_M))
      : halfW > RIM_MARGIN_M
        ? halfW - RIM_MARGIN_M
        : halfW * 0.85;
  if (!Number.isFinite(u)) return 0;
  return Math.max(-limit, Math.min(limit, u));
}

function clampCylinderH(h: number, radiusM: number): number {
  const maxH = Math.max(40, radiusM * CYLINDER_MAX_H_FRAC);
  if (!Number.isFinite(h)) return 24;
  return Math.max(12, Math.min(maxH, h));
}

function wrapAt(spec: RingSpec, base: RingPos, ds: number, du: number, h: number): RingPos {
  const n = normalisePos(
    {
      ts0: base.ts0,
      s: base.s + ds,
      u: clampU(base.u + du, spec),
      h: Number.isFinite(h) ? h : 0,
    },
    spec.circumferenceM,
  );
  return { ts0: n.ts0, s: n.s, u: clampU(n.u, spec), h: n.h };
}

function safeGroundH(ground: Ground, pos: Readonly<RingPos>): number {
  try {
    const h = ground.heightAt(pos.ts0, pos.s, pos.u);
    return Number.isFinite(h) ? h : 0;
  } catch {
    return 0;
  }
}

export function classifyScenicWorldKind(spec: RingSpec): ScenicTourWorldKind {
  if (spec.ends !== 'caps') return 'ringworld';
  const bands = spec.bands ?? 1;
  return Number.isFinite(bands) && Math.floor(bands) >= 2 ? 'oneill-banded' : 'oneill-continuous';
}

function formatGeneratorDisplayName(generatorId: string): string {
  const cleaned = generatorId
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!cleaned) return 'Ringworld';
  return cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

const GENERATOR_TOUR_PROFILES: Readonly<Record<string, ScenicGeneratorTourProfile>> = {
  'ring-v1': {
    generatorId: 'ring-v1',
    title: 'Ringworld Scenic Flyover',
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
        subtitle: 'Framing the sunlit Ringworld arch and terminator bands overhead',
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
        subtitle: 'Framing the illuminated Ringworld arch above open archipelago waters',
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
        subtitle: 'Framing backlit summits against the overhead Ringworld arch',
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
        subtitle: 'Framing glowing reef rings beneath the distant Ringworld arch',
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
        subtitle: 'Framing sunbaked sand-seas beneath the gleaming Ringworld arch',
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
};

/** Returns all curated generator IDs with dedicated Scenic Tour v3 itineraries. */
export const SCENIC_TOUR_CURATED_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(GENERATOR_TOUR_PROFILES),
);

/** Resolves a tailored scenic tour profile for any pluggable world generator ID (with graceful fallback). */
export function getScenicGeneratorProfile(generatorId?: string): ScenicGeneratorTourProfile {
  const normalized =
    typeof generatorId === 'string' && generatorId.trim().length > 0
      ? generatorId.trim().toLowerCase()
      : DEFAULT_WORLD_GENERATOR;
  const known = GENERATOR_TOUR_PROFILES[normalized];
  if (known) return known;

  const displayName = formatGeneratorDisplayName(normalized);
  const base = GENERATOR_TOUR_PROFILES['ring-v1'] as ScenicGeneratorTourProfile;
  return {
    generatorId: normalized,
    title: `${displayName} Scenic Flyover`,
    stops: [
      { ...base.stops[0], subtitle: `Low flight across ${displayName} shoreline topography` },
      { ...base.stops[1], subtitle: `Cresting high ridges across ${displayName}` },
      { ...base.stops[2], subtitle: `Sweeping across sculpted valleys of ${displayName}` },
      { ...base.stops[3], subtitle: `Framing ${displayName} beneath the sunlit overhead arch` },
      { ...base.stops[4], subtitle: `High-altitude panorama across ${displayName} terrain` },
    ],
  };
}

function buildOneillRoute(spec: RingSpec, origin: RingPos, ground: Ground): ScenicTourRoute {
  const kind = classifyScenicWorldKind(spec);
  const generatorId = (spec.generator ?? DEFAULT_WORLD_GENERATOR).trim().toLowerCase();
  const C = spec.circumferenceM;
  const R = Math.max(200, spec.radiusM);
  const halfW = Math.max(400, spec.widthM * 0.5);
  const rawBands = Math.floor(spec.bands ?? 1);
  const stripCount = rawBands >= 2 ? (rawBands % 2 === 0 ? rawBands : rawBands * 2) : 0;
  const bandPairs = stripCount / 2;

  // Stop 1: Land-Strip Overlook (centered safely in Land Strip 1 when banded).
  const landStripS = bandPairs > 0 ? C / (4 * bandPairs) : origin.ts0 * 64 + origin.s;
  const valleyBase = normalisePos({ ts0: 0, s: landStripS, u: 0, h: 0 }, C);
  const valleyH = clampCylinderH(Math.max(0, safeGroundH(ground, valleyBase)) + 26, R);
  const stop1: ScenicTourStop = {
    id: 'valley-floor',
    label: bandPairs > 0 ? 'Land Strip Overlook' : 'Land-Strip Valley Glide',
    subtitle:
      bandPairs > 0
        ? `Centered above Land Strip 1/${bandPairs} beneath rotating clouds and inverted hills`
        : 'Curving interior valley beneath the rotating cylinder sky',
    pos: { ...valleyBase, h: valleyH },
    look: [Math.PI * 0.5, 0.08],
    dwellS: 4.5,
    transitS: 7.0,
  };

  // Stop 2: Aerial Glass-Window & 45° Mirror Vista (Option B) or Curved Valley Panorama (Option A).
  const windowS = bandPairs > 0 ? (C * 0.54) / bandPairs : landStripS + C * 0.12;
  const windowBase = normalisePos({ ts0: 0, s: windowS, u: clampU(halfW * 0.12, spec), h: 0 }, C);
  const windowH = clampCylinderH(Math.max(0, safeGroundH(ground, windowBase)) + 95, R);
  const stop2: ScenicTourStop = {
    id: bandPairs > 0 ? 'window-mirror-vista' : 'inner-cylinder-arch',
    label: bandPairs > 0 ? 'Aerial Window & 45° Mirror Vista' : 'Curved Valley Panorama',
    subtitle:
      bandPairs > 0
        ? `Skimming a 60° glazed star-window facing the 45° external solar mirrors (${bandPairs}L+${bandPairs}W)`
        : 'Continuous green cylinder bowl curving seamlessly overhead',
    pos: { ...windowBase, h: windowH },
    look: [bandPairs > 0 ? 0.35 : Math.PI * 0.5, 0.22],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: High Zero-G Axis Panorama (h = 0.82 * R, strictly <= 0.86 * R).
  const axialH = clampCylinderH(R * CYLINDER_AXIAL_CORE_H_FRAC, R);
  const axialBase = normalisePos({ ts0: 0, s: landStripS + C * 0.04, u: 0, h: axialH }, C);
  const stop3: ScenicTourStop = {
    id: 'axial-microgravity',
    label: 'High Zero-G Axis Panorama',
    subtitle:
      bandPairs > 0
        ? `Weightless spin-axis vista framing all ${bandPairs} alternating land and glass bands`
        : 'Weightless drift near the spin axis overlooking the inverted sky-valley',
    pos: axialBase,
    look: [Math.PI * 0.5, -0.06],
    dwellS: 5.0,
    transitS: 8.5,
  };

  // Stop 4: End-Cap Basin Approach (strictly within |u| <= 0.42 * W).
  const capU = clampU(spec.widthM * CYLINDER_MAX_U_FRAC, spec);
  const capBase = normalisePos({ ts0: 0, s: landStripS, u: capU, h: 0 }, C);
  const capH = clampCylinderH(
    Math.max(120, Math.min(R * 0.32, safeGroundH(ground, capBase) + 220)),
    R,
  );
  const stop4: ScenicTourStop = {
    id: 'endcap-approach',
    label: 'End-Cap Basin Approach',
    subtitle: 'Framing the terraced hemispherical end-cap wall and axial docking hub',
    pos: { ...capBase, h: capH },
    look: [Math.PI * 0.5, 0.04],
    dwellS: 4.5,
    transitS: 8.0,
  };

  // Stop 5: Opposite Land Strip Ridge (lands squarely on opposite land-strip center on Option B!).
  const sweepU = clampU(-spec.widthM * 0.18, spec);
  const oppStripIdx = bandPairs > 0 ? Math.max(1, Math.floor(bandPairs / 2)) % bandPairs : 0;
  const oppStripS = bandPairs > 0 ? ((oppStripIdx + 0.25) / bandPairs) * C : landStripS + C * 0.5;
  const sweepBase = normalisePos({ ts0: 0, s: oppStripS, u: sweepU, h: 0 }, C);
  const sweepH = clampCylinderH(
    Math.max(140, Math.min(R * 0.42, Math.max(0, safeGroundH(ground, sweepBase)) + 260)),
    R,
  );
  const stop5: ScenicTourStop = {
    id: 'cylinder-sweep',
    label: bandPairs > 0 ? 'Opposite Land Strip Ridge' : 'Panoramic Cylinder Sweep',
    subtitle:
      bandPairs > 0
        ? `Banking onto Land Strip ${oppStripIdx + 1}/${bandPairs} overlooking the inverted habitat arch`
        : 'Full-habitat sweep across land bands, interior clouds, and end-caps',
    pos: { ...sweepBase, h: sweepH },
    look: [-0.45, -0.14],
    dwellS: 5.0,
    transitS: 8.0,
  };

  const genSuffix =
    generatorId !== 'oneill-v1' &&
    generatorId !== 'oneill-habitat-v1' &&
    generatorId !== 'oneill-banded-v1' &&
    generatorId !== 'ring-v1'
      ? ` · ${formatGeneratorDisplayName(generatorId)}`
      : '';

  return {
    kind,
    generatorId,
    title:
      (kind === 'oneill-banded'
        ? `O'Neill ${bandPairs}+${bandPairs} Banded Flythrough`
        : "O'Neill Habitat Tour") + genSuffix,
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

function buildRingworldRoute(spec: RingSpec, origin: RingPos, ground: Ground): ScenicTourRoute {
  const safeOrigin = wrapAt(spec, origin, 0, 0, origin.h);
  const profile = getScenicGeneratorProfile(spec.generator);
  const [p1, p2, p3, p4, p5] = profile.stops;

  // Stop 1: Low coastal / canal / fjord skim.
  const bayPos = wrapAt(spec, safeOrigin, 180, -120, 0);
  const bayH = Math.max(0, safeGroundH(ground, bayPos)) + p1.aglM;
  const stop1: ScenicTourStop = {
    id: 'coastal-bay-glide',
    label: p1.label,
    subtitle: p1.subtitle,
    pos: { ...bayPos, h: bayH },
    look: [0.18, -0.14],
    dwellS: 4.5,
    transitS: 7.5,
  };

  // Stop 2: Highland Overlook — pick highest nearby ridge crest across a 12-ray local scan.
  let bestPeakPos = wrapAt(spec, safeOrigin, 680, 260, 0);
  let bestPeakH = safeGroundH(ground, bestPeakPos);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const cand = wrapAt(spec, safeOrigin, Math.cos(a) * 720, Math.sin(a) * 720, 0);
    const h = safeGroundH(ground, cand);
    if (h > bestPeakH) {
      bestPeakH = h;
      bestPeakPos = cand;
    }
  }
  const stop2: ScenicTourStop = {
    id: 'highland-overlook',
    label: p2.label,
    subtitle: `${p2.subtitle} (${Math.round(bestPeakH)} m elevation)`,
    pos: { ...bestPeakPos, h: Math.max(0, bestPeakH) + p2.aglM },
    look: [0.65, -0.16],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: Valley / gorge / tarn / reef channel sweep.
  const valleyPos = wrapAt(spec, safeOrigin, 1_450, -340, 0);
  const valleyH = Math.max(0, safeGroundH(ground, valleyPos)) + p3.aglM;
  const stop3: ScenicTourStop = {
    id: 'river-valley-cascade',
    label: p3.label,
    subtitle: p3.subtitle,
    pos: { ...valleyPos, h: valleyH },
    look: [-0.25, -0.15],
    dwellS: 4.5,
    transitS: 8.0,
  };

  // Stop 4: Dawn Arch Vista — elevated skyward framing of the sunlit overhead arch.
  const archPos = wrapAt(spec, safeOrigin, 2_150, 140, 0);
  const archH = Math.max(0, safeGroundH(ground, archPos)) + p4.aglM;
  const stop4: ScenicTourStop = {
    id: 'dawn-arch-vista',
    label: p4.label,
    subtitle: p4.subtitle,
    pos: { ...archPos, h: archH },
    look: [0.05, 0.28],
    dwellS: 5.5,
    transitS: 9.0,
  };

  // Stop 5: High-Altitude Horizon Cruise.
  const cruisePos = wrapAt(spec, safeOrigin, 3_100, -180, 0);
  const cruiseH = Math.max(0, safeGroundH(ground, cruisePos)) + p5.aglM;
  const stop5: ScenicTourStop = {
    id: 'high-altitude-cruise',
    label: p5.label,
    subtitle: p5.subtitle,
    pos: { ...cruisePos, h: cruiseH },
    look: [0.12, -0.18],
    dwellS: 5.5,
    transitS: 9.5,
  };

  return {
    kind: 'ringworld',
    generatorId: profile.generatorId,
    title: profile.title,
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

/** Builds a deterministic 5-stop scenic flyover route tailored to `spec` around `originPos`. */
export function buildScenicTourRoute(
  spec: RingSpec,
  originPos: RingPos,
  opts: BuildScenicTourOptions = {},
): ScenicTourRoute {
  const ground = opts.ground ?? getGround(spec);
  if (spec.ends === 'caps') {
    return buildOneillRoute(spec, originPos, ground);
  }
  return buildRingworldRoute(spec, originPos, ground);
}
