// World-aware deterministic scenic tour routes for `?flags=scenic-tour`.
// Generates 5 tailored stops for Open Ringworlds vs O'Neill Cylinders (Option A & Option B)
// using WeakMap-cached `@arcward/worldgen` terrain heights and wrap-safe ring coordinates.
import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type Ground,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { groundFor, ringContext } from '@arcward/worldgen';

export const SCENIC_TOUR_FLAG = 'scenic-tour';
export const SCENIC_TOUR_HOTKEY_CODE = 'KeyU';

const RIM_MARGIN_M = 160;
export const CYLINDER_MAX_H_FRAC = 0.85;
const CYLINDER_AXIAL_CORE_H_FRAC = 0.82;
const CYLINDER_MAX_U_FRAC = 0.42;

export type ScenicTourWorldKind = 'ringworld' | 'oneill-continuous' | 'oneill-banded';
export type ScenicAltitudeProfile = 'ridge-skim' | 'vista-cruise' | 'high-panorama';

export const SCENIC_ALTITUDE_PROFILES: readonly ScenicAltitudeProfile[] = Object.freeze([
  'ridge-skim',
  'vista-cruise',
  'high-panorama',
]);

export const SCENIC_ALTITUDE_PROFILE_LABELS: Readonly<Record<ScenicAltitudeProfile, string>> =
  Object.freeze({
    'ridge-skim': 'Ridge Skim',
    'vista-cruise': 'Vista Cruise',
    'high-panorama': 'High Panorama',
  });

export const SCENIC_ALTITUDE_PROFILE_SCALES: Readonly<Record<ScenicAltitudeProfile, number>> =
  Object.freeze({
    'ridge-skim': 0.62,
    'vista-cruise': 1.0,
    'high-panorama': 1.55,
  });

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
  readonly altitudeProfile: ScenicAltitudeProfile;
  readonly stops: readonly ScenicTourStop[];
}

export interface BuildScenicTourOptions {
  readonly ground?: Ground | null;
  readonly altitudeProfile?: ScenicAltitudeProfile;
}

export interface ScenicLegMetrics {
  readonly distanceM: number;
  readonly etaS: number;
}

export interface ScenicTourShareUrlOptions {
  readonly baseHref?: string;
  readonly pathname?: string;
  readonly stopIndex?: number;
  readonly pace?: string;
  readonly altitudeProfile?: ScenicAltitudeProfile;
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
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 1_000;
  const maxH = safeR * CYLINDER_MAX_H_FRAC;
  if (!Number.isFinite(h)) return Math.min(24, maxH);
  return Math.max(Math.min(12, maxH), Math.min(maxH, h));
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

/** Normalizes Option B O'Neill cylinder band counts (even `6` & odd `3` -> `3` land/window pairs). */
export function normalizeOptionBBandPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const fallbackBands =
    typeof spec.generator === 'string' && spec.generator.trim().toLowerCase() === 'oneill-banded-v1'
      ? 6
      : 1;
  const raw = Math.floor(
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? spec.bands : fallbackBands,
  );
  if (!Number.isFinite(raw) || raw < 2) return 0;
  return raw % 2 === 0 ? Math.min(12, Math.floor(raw / 2)) : Math.min(12, raw);
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapScenicAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const w = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

/** True when `pos` lies over an Option B O'Neill transparent glass window strip (odd strip index). */
export function isScenicPosOnOptionBWindow(
  spec:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & { readonly generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  const pairs = normalizeOptionBBandPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const stripCount = pairs * 2;
  const absS = wrapScenicAbsS(pos, spec.circumferenceM);
  const stripIdx = Math.floor((absS / spec.circumferenceM) * stripCount) % stripCount;
  return stripIdx % 2 === 1;
}

export function classifyScenicWorldKind(spec: RingSpec | null | undefined): ScenicTourWorldKind {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return 'ringworld';
  }
  return normalizeOptionBBandPairs(spec) > 0 ? 'oneill-banded' : 'oneill-continuous';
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
  'fist-of-god-v1': {
    generatorId: 'fist-of-god-v1',
    title: 'Fist-of-God Spire & Basin Tour',
    stops: [
      {
        label: 'Basalt Crater Rim',
        subtitle: 'Low pass across the volcanic impact rim and sunken turquoise moat',
        aglM: 42,
      },
      {
        label: 'Fist-of-God Spire Crest',
        subtitle: 'Climbing beside the monumental terraced mountain piercing the cloud deck',
        aglM: 88,
      },
      {
        label: 'Ejecta Valley Sweep',
        subtitle: 'Gliding across radiating impact valleys and highland scree fans',
        aglM: 60,
      },
      {
        label: 'Spire Shadow Arch Vista',
        subtitle: 'Framing the towering peak silhouette beneath the overhead Ringworld arch',
        aglM: 195,
      },
      {
        label: 'Titan Crater Horizon Cruise',
        subtitle: '720 m AGL panorama circling the Fist-of-God summit and outer plains',
        aglM: 720,
      },
    ],
  },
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
        subtitle: 'Framing dark volcanic pillars against the bright Ringworld sky arch',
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
        subtitle: 'Viewing the Ringworld arch mirrored cleanly across calm salt waters',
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
        subtitle: 'Framing sunlit tepui crowns against the sweeping overhead Ringworld arch',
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
        subtitle: 'Framing pale blue tabular bergs beneath the sunlit overhead Ringworld arch',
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
        subtitle: 'Framing jagged sea-stack silhouettes against the illuminated Ringworld arch',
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
        subtitle: 'Framing luminous sinkhole mirrors beneath the sweeping overhead Ringworld arch',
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
  'topopolis-v1': {
    generatorId: 'topopolis-v1',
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
        subtitle: 'Framing woven emerald delta waterways beneath the glowing Ringworld arch',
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
        subtitle: 'Framing reflective volcanic plains beneath the sunlit overhead Ringworld arch',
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
        subtitle: 'Framing mirror-calm deep glacial inlets beneath the rising Ringworld arch',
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

/** Generator ids with a hand-written Scenic Tour itinerary. Any other generator gets a derived one. */
export const SCENIC_TOUR_CURATED_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(GENERATOR_TOUR_PROFILES),
);

/** Returns true when `generatorId` has a bespoke hand-written Scenic Tour itinerary. */
export function hasCuratedScenicGeneratorProfile(generatorId?: string): boolean {
  const normalized =
    typeof generatorId === 'string' && generatorId.trim().length > 0
      ? generatorId.trim().toLowerCase()
      : DEFAULT_WORLD_GENERATOR;
  return Object.hasOwn(GENERATOR_TOUR_PROFILES, normalized);
}

function normalizeAltitudeProfile(profile?: ScenicAltitudeProfile): ScenicAltitudeProfile {
  if (profile === 'ridge-skim' || profile === 'vista-cruise' || profile === 'high-panorama') {
    return profile;
  }
  return 'vista-cruise';
}

function scaleAgl(baseAglM: number, profile: ScenicAltitudeProfile): number {
  const scaled = Math.round(baseAglM * SCENIC_ALTITUDE_PROFILE_SCALES[profile]);
  return Math.max(18, scaled);
}

/** Resolves a tailored scenic tour profile for any pluggable world generator ID (with graceful fallback). */
export function getScenicGeneratorProfile(generatorId?: string): ScenicGeneratorTourProfile {
  const normalized =
    typeof generatorId === 'string' && generatorId.trim().length > 0
      ? generatorId.trim().toLowerCase()
      : DEFAULT_WORLD_GENERATOR;
  if (Object.hasOwn(GENERATOR_TOUR_PROFILES, normalized)) {
    const known = GENERATOR_TOUR_PROFILES[normalized];
    if (known) return known;
  }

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

function buildOneillRoute(
  spec: RingSpec,
  origin: RingPos,
  ground: Ground,
  altitudeProfile: ScenicAltitudeProfile,
): ScenicTourRoute {
  const kind = classifyScenicWorldKind(spec);
  const generatorId = (spec.generator ?? DEFAULT_WORLD_GENERATOR).trim().toLowerCase();
  const C = spec.circumferenceM;
  const R = Math.max(200, spec.radiusM);
  const halfW = Math.max(400, spec.widthM * 0.5);
  const bandPairs = normalizeOptionBBandPairs(spec);
  const altScale = SCENIC_ALTITUDE_PROFILE_SCALES[altitudeProfile];

  // Stop 1: Land-Strip Overlook (centered safely in Land Strip 1 at phase 0.25 when banded).
  const landStripS = bandPairs > 0 ? C / (4 * bandPairs) : wrapScenicAbsS(origin, C);
  const valleyBase = normalisePos({ ts0: 0, s: landStripS, u: 0, h: 0 }, C);
  const valleyH = clampCylinderH(
    Math.max(0, safeGroundH(ground, valleyBase)) + scaleAgl(26, altitudeProfile),
    R,
  );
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

  // Stop 2: Aerial Window & 45° Mirror Vista — perched safely on the Land Strip rim (phase 0.44 < 0.5)
  // gazing cleanly across the 60° glazed star-window toward the 45° external solar mirrors.
  const windowS = bandPairs > 0 ? (C * 0.44) / bandPairs : landStripS + C * 0.12;
  const windowBase = normalisePos({ ts0: 0, s: windowS, u: clampU(halfW * 0.12, spec), h: 0 }, C);
  const windowH = clampCylinderH(
    Math.max(0, safeGroundH(ground, windowBase)) + scaleAgl(95, altitudeProfile),
    R,
  );
  const stop2: ScenicTourStop = {
    id: bandPairs > 0 ? 'window-mirror-vista' : 'inner-cylinder-arch',
    label: bandPairs > 0 ? 'Aerial Window & 45° Mirror Vista' : 'Curved Valley Panorama',
    subtitle:
      bandPairs > 0
        ? `Skimming Land Strip 1 rim overlooking the 60° glazed star-window & 45° solar mirrors (${bandPairs}L+${bandPairs}W)`
        : 'Continuous green cylinder bowl curving seamlessly overhead',
    pos: { ...windowBase, h: windowH },
    look: [bandPairs > 0 ? 0.35 : Math.PI * 0.5, 0.22],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: High Zero-G Axis Panorama (h = 0.82 * R on Vista Cruise, strictly <= 0.85 * R, phase 0.35 in Land Strip 1).
  const axialTargetH =
    altitudeProfile === 'ridge-skim'
      ? R * 0.55
      : altitudeProfile === 'high-panorama'
        ? R * CYLINDER_MAX_H_FRAC
        : R * CYLINDER_AXIAL_CORE_H_FRAC;
  const axialH = clampCylinderH(axialTargetH, R);
  const axialS = bandPairs > 0 ? (C * 0.35) / bandPairs : landStripS + C * 0.04;
  const axialBase = normalisePos({ ts0: 0, s: axialS, u: 0, h: axialH }, C);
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

  // Stop 4: End-Cap Basin Approach (strictly within |u| <= 0.42 * W and Land Strip 1 center).
  const capU = clampU(spec.widthM * CYLINDER_MAX_U_FRAC, spec);
  const capBase = normalisePos({ ts0: 0, s: landStripS, u: capU, h: 0 }, C);
  const capH = clampCylinderH(
    Math.max(
      90,
      Math.min(
        R * (0.32 * Math.min(1.4, altScale)),
        safeGroundH(ground, capBase) + scaleAgl(220, altitudeProfile),
      ),
    ),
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

  // Stop 5: Opposite Land Strip Ridge (lands squarely on opposite land-strip center phase 0.25 on Option B!).
  const sweepU = clampU(-spec.widthM * 0.18, spec);
  const oppStripIdx = bandPairs > 0 ? Math.max(1, Math.floor(bandPairs / 2)) % bandPairs : 0;
  const oppStripS = bandPairs > 0 ? ((oppStripIdx + 0.25) / bandPairs) * C : landStripS + C * 0.5;
  const sweepBase = normalisePos({ ts0: 0, s: oppStripS, u: sweepU, h: 0 }, C);
  const sweepH = clampCylinderH(
    Math.max(
      110,
      Math.min(
        R * (0.42 * Math.min(1.4, altScale)),
        Math.max(0, safeGroundH(ground, sweepBase)) + scaleAgl(260, altitudeProfile),
      ),
    ),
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
    altitudeProfile,
    title:
      (kind === 'oneill-banded'
        ? `O'Neill ${bandPairs}+${bandPairs} Banded Flythrough`
        : "O'Neill Habitat Tour") + genSuffix,
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

function buildRingworldRoute(
  spec: RingSpec,
  origin: RingPos,
  ground: Ground,
  altitudeProfile: ScenicAltitudeProfile,
): ScenicTourRoute {
  const safeOrigin = wrapAt(spec, origin, 0, 0, origin.h);
  const profile = getScenicGeneratorProfile(spec.generator);
  const [p1, p2, p3, p4, p5] = profile.stops;

  // Stop 1: Low coastal / canal / fjord skim.
  const bayPos = wrapAt(spec, safeOrigin, 180, -120, 0);
  const bayH = Math.max(0, safeGroundH(ground, bayPos)) + scaleAgl(p1.aglM, altitudeProfile);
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
    pos: { ...bestPeakPos, h: Math.max(0, bestPeakH) + scaleAgl(p2.aglM, altitudeProfile) },
    look: [0.65, -0.16],
    dwellS: 5.0,
    transitS: 8.0,
  };

  // Stop 3: Valley / gorge / tarn / reef channel sweep.
  const valleyPos = wrapAt(spec, safeOrigin, 1_450, -340, 0);
  const valleyH = Math.max(0, safeGroundH(ground, valleyPos)) + scaleAgl(p3.aglM, altitudeProfile);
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
  const archH = Math.max(0, safeGroundH(ground, archPos)) + scaleAgl(p4.aglM, altitudeProfile);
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
  const cruiseH = Math.max(0, safeGroundH(ground, cruisePos)) + scaleAgl(p5.aglM, altitudeProfile);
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
    altitudeProfile,
    title: profile.title,
    stops: [stop1, stop2, stop3, stop4, stop5],
  };
}

/** Computes wrap-safe 3D leg distance (metres) and scaled ETA (seconds) between consecutive stops. */
export function computeScenicLegMetrics(
  fromStop: ScenicTourStop,
  toStop: ScenicTourStop,
  circumferenceM: number,
  paceMultiplier = 1.0,
): ScenicLegMetrics {
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 1_000_000;
  const fromAbsS = wrapScenicAbsS(fromStop.pos, safeC);
  const toAbsS = wrapScenicAbsS(toStop.pos, safeC);
  let ds = floorMod(toAbsS - fromAbsS, safeC);
  if (ds > safeC * 0.5) ds -= safeC;
  const fromU = Number.isFinite(fromStop.pos.u) ? fromStop.pos.u : 0;
  const toU = Number.isFinite(toStop.pos.u) ? toStop.pos.u : 0;
  const fromH = Number.isFinite(fromStop.pos.h) ? fromStop.pos.h : 0;
  const toH = Number.isFinite(toStop.pos.h) ? toStop.pos.h : 0;
  const distanceM = Math.hypot(ds, toU - fromU, toH - fromH);
  const safePace = Number.isFinite(paceMultiplier) && paceMultiplier > 0 ? paceMultiplier : 1.0;
  const safeTransitS =
    Number.isFinite(fromStop.transitS) && fromStop.transitS > 0 ? fromStop.transitS : 1;
  const etaS = Math.max(1, Math.round(safeTransitS / safePace));
  return { distanceM, etaS };
}

/** Formats leg distance cleanly as `420 m` or `1.4 km`. */
export function formatScenicLegDistance(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return '0 m';
  if (distanceM >= 1000) return `${(distanceM / 1000).toFixed(1)} km`;
  return `${Math.round(distanceM)} m`;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function normZeroInt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

/** Builds a clean shareable Arcward URL capturing the active world, stop coordinates, pace & altitude profile. */
export function buildScenicTourShareUrl(
  spec: RingSpec,
  stop: ScenicTourStop,
  opts: ScenicTourShareUrlOptions = {},
): string {
  const safeOpts: ScenicTourShareUrlOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const rawBaseHref =
    typeof safeOpts.baseHref === 'string' && !hasControlChar(safeOpts.baseHref)
      ? safeOpts.baseHref
      : 'https://arcward.app/r/';
  let url: URL;
  try {
    const parsed = new URL(rawBaseHref);
    url =
      parsed.protocol === 'http:' || parsed.protocol === 'https:'
        ? parsed
        : new URL('https://arcward.app/r/');
  } catch {
    url = new URL('https://arcward.app/r/');
  }
  if (
    typeof safeOpts.pathname === 'string' &&
    safeOpts.pathname.startsWith('/') &&
    !safeOpts.pathname.startsWith('//') &&
    !hasControlChar(safeOpts.pathname)
  ) {
    url.pathname = safeOpts.pathname;
  }
  const existingFlags = (url.searchParams.get('flags') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (!existingFlags.includes(SCENIC_TOUR_FLAG)) {
    existingFlags.push(SCENIC_TOUR_FLAG);
  }
  url.searchParams.set('flags', existingFlags.join(','));
  const rawAbsS =
    (Number.isFinite(stop.pos.ts0) ? stop.pos.ts0 : 0) * TILE_BASE_M +
    (Number.isFinite(stop.pos.s) ? stop.pos.s : 0);
  const absS = Number.isFinite(rawAbsS)
    ? normZeroInt(rawAbsS)
    : normZeroInt(wrapScenicAbsS(stop.pos, spec.circumferenceM));
  const safeU = normZeroInt(stop.pos.u);
  const safeAlt = normZeroInt(stop.pos.h);
  url.searchParams.set('s', String(absS));
  url.searchParams.set('u', String(safeU));
  url.searchParams.set('alt', String(safeAlt));
  if (spec.generator && spec.generator !== DEFAULT_WORLD_GENERATOR) {
    url.searchParams.set('generator', spec.generator);
  }
  if (typeof safeOpts.stopIndex === 'number' && Number.isFinite(safeOpts.stopIndex)) {
    url.searchParams.set('tourStop', String(Math.max(1, Math.floor(safeOpts.stopIndex) + 1)));
  }
  if (typeof safeOpts.pace === 'string' && safeOpts.pace.length > 0) {
    url.searchParams.set('tourPace', safeOpts.pace);
  }
  if (safeOpts.altitudeProfile && safeOpts.altitudeProfile !== 'vista-cruise') {
    url.searchParams.set('tourAlt', safeOpts.altitudeProfile);
  } else {
    url.searchParams.delete('tourAlt');
  }
  return url.toString();
}

/** Builds a deterministic 5-stop scenic flyover route tailored to `spec` around `originPos`. */
export function buildScenicTourRoute(
  spec: RingSpec,
  originPos: RingPos,
  opts: BuildScenicTourOptions = {},
): ScenicTourRoute {
  const safeOpts: BuildScenicTourOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const ground = safeOpts.ground ?? getGround(spec);
  const altitudeProfile = normalizeAltitudeProfile(safeOpts.altitudeProfile);
  if (spec.ends === 'caps') {
    return buildOneillRoute(spec, originPos, ground, altitudeProfile);
  }
  return buildRingworldRoute(spec, originPos, ground, altitudeProfile);
}
