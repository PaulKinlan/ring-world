// Pure naturalist & astrophysics field guide catalog, live contextual evaluator,
// auto-discovery milestone checklist persistence, and Alt+Shift+3 hotkey guards.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardEventLike,
  type KeyboardGuardDocumentLike,
} from '../keyboard-guards.ts';
import type { FieldGuideLiveHighlight } from './live-discoveries.ts';

/** LocalStorage key persisting discovered milestones across sessions & tabs. */
export const FIELD_GUIDE_STORAGE_KEY = 'arcward.fieldguide.v1';
/** CustomEvent name emitted on `document` whenever discoveries or open state change. */
export const FIELD_GUIDE_EVENT = 'arcward:field-guide';
/** Weather event emitted by `@arcward/web` weather bridge (`StormSeverity`). */
export const FIELD_GUIDE_WEATHER_EVENT = 'arcward:weather';
/** Standard Earth gravity constant, m/s^2 (docs/design/01-physics-and-scale.md). */
export const FIELD_GUIDE_G0_MPS2 = 9.80665;
/** Maximum O'Neill Option B land+window strip pairs supported by the strip sensor. */
export const MAX_FIELD_GUIDE_OPTION_B_PAIRS = 12;
/** Pre-`JSON.parse` character cap for `localStorage` milestone persistence to prevent storage DoS. */
export const MAX_FIELD_GUIDE_STORAGE_BYTES = 16_384;
/** Maximum sanitized character length for dynamic world/generator labels in UI & field notes. */
export const MAX_FIELD_GUIDE_LABEL_CHARS = 96;

/** Strips C0/DEL/C1 control characters, collapses whitespace, and caps length for safe rendering. */
export function sanitizeFieldGuideLabel(
  raw: unknown,
  maxLen: number = MAX_FIELD_GUIDE_LABEL_CHARS,
): string {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      cleaned += ' ';
    } else {
      cleaned += raw[i];
    }
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? normalized.slice(0, maxLen).trimEnd() : normalized;
}

export type FieldGuideCategory = 'Habitat' | 'Atmosphere' | 'Astrophysics';
export type FieldGuideTabId = 'here' | 'biomes' | 'habitat';
export type FieldGuideHabitatClass = 'Ringworld' | 'Island Three' | 'Rama';
export type FieldGuideStripKind = 'continuous' | 'land' | 'window';

export interface FieldGuideBiomeProfile {
  readonly id: string;
  readonly name: string;
  readonly geology: string;
  readonly floraAndPhenomena: string;
  readonly elevationZones: string;
}

export interface FieldGuideStripInfo {
  readonly kind: FieldGuideStripKind;
  readonly index: number;
  readonly total: number;
  readonly label: string;
  readonly isOptionB: boolean;
}

export type FieldGuideEntryId =
  | 'coastal-shelf'
  | 'alpine-ridges'
  | 'high-cruise'
  | 'ringworld-horizon'
  | 'oneill-gravity'
  | 'oneill-mirrors'
  | 'archlight-eclipse'
  | 'living-storm';

export type FieldGuideMilestoneId =
  | 'coastline'
  | 'highland-overlook'
  | 'high-cruise'
  | 'oneill-visit'
  | 'axial-low-g'
  | 'dusk-archlight'
  | 'living-storm';

export interface FieldGuideEntry {
  readonly id: FieldGuideEntryId;
  readonly title: string;
  readonly category: FieldGuideCategory;
  readonly formula: string;
  readonly summary: string;
}

export interface FieldGuideMilestone {
  readonly id: FieldGuideMilestoneId;
  readonly label: string;
  readonly hint: string;
}

export const FIELD_GUIDE_ENTRIES: readonly FieldGuideEntry[] = Object.freeze([
  {
    id: 'coastal-shelf',
    title: 'Coastal Shelf & Bathymetry',
    category: 'Habitat',
    formula: 'Beer-Lambert attenuation · I(d) = I₀ · exp(-k·d)',
    summary:
      'Shallow littoral shelves scatter bright turquoise sunlight off sandy seabeds while deeper basins absorb red wavelengths first, shifting smoothly into deep cobalt.',
  },
  {
    id: 'alpine-ridges',
    title: 'Alpine Ridges & Snow Sastrugi',
    category: 'Habitat',
    formula: 'Lapse cooling · ΔT ≈ -6.5 °C / km',
    summary:
      'Exposed escarpments reveal layered sedimentary bedding and fracture crevices, while prevailing mountain winds sculpt high snowfields into elongated sastrugi ridges.',
  },
  {
    id: 'high-cruise',
    title: 'High-Altitude Horizon Cruise',
    category: 'Atmosphere',
    formula: 'Concave horizon lift · Δh(x) = x² / (2R)',
    summary:
      'Unlike a planet whose surface drops away, a spinning habitat curves upward with distance so distant seas, canopies, and cloud decks rise continuously into the sky.',
  },
  {
    id: 'ringworld-horizon',
    title: 'Ringworld Spinward Horizon',
    category: 'Astrophysics',
    formula: 'v_rim = √(g₀ · R) · T = 2πR / v_rim',
    summary:
      'Centrifugal spin holds oceans, air, and terrain pinned inside the hull while rim walls at ±W/2 contain the atmosphere against vacuum.',
  },
  {
    id: 'oneill-gravity',
    title: "O'Neill Centrifugal Gravity g(h)",
    category: 'Astrophysics',
    formula: 'g(h) = g₀ · clamp(1 - h / R, 0, 1)',
    summary:
      'Climbing inward toward the central rotation axis lowers apparent weight linearly to 0g, extending glider L/D glide ratios and amplifying gentle Coriolis drift.',
  },
  {
    id: 'oneill-mirrors',
    title: "O'Neill 45° Solar Mirrors & Window Strips",
    category: 'Astrophysics',
    formula: 'bands = 6 · 3 × 60° land + 3 × 60° window strips',
    summary:
      'Classic Island Three habitats alternate forested valley strips with panoramic glazed windows fed by external 45° mirrors that modulate day and night.',
  },
  {
    id: 'archlight-eclipse',
    title: 'Shadow-Square Eclipses & Archlight',
    category: 'Atmosphere',
    formula: 'Arch irradiance + twilight Mie scatter',
    summary:
      'When shadow squares transit the central star or twilight deepens, warm scattered light from the sunlit overhead arch illuminates nocturnal coasts and mesospheric veils.',
  },
  {
    id: 'living-storm',
    title: 'Thermal Updrafts & Living Storms',
    category: 'Atmosphere',
    formula: 'Buoyant lift · v_TE = v_h + (v·dv/dt) / g_eff',
    summary:
      'Sun-warmed valleys drive rising helical thermals for unpowered soaring, while converging pressure cells spawn squalls, rain curtains, and distance-delayed thunder.',
  },
]);

export const FIELD_GUIDE_MILESTONES: readonly FieldGuideMilestone[] = Object.freeze([
  { id: 'coastline', label: 'Coastline Explorer', hint: 'Visit a coastal shelf below 15 m AGL' },
  { id: 'highland-overlook', label: 'Highland Overlook', hint: 'Climb above 400 m elevation' },
  { id: 'high-cruise', label: 'High-Altitude Cruise', hint: 'Soar or fly above 900 m AGL' },
  {
    id: 'oneill-visit',
    label: "O'Neill Cylinder Visit",
    hint: "Explore a closed O'Neill cylinder",
  },
  { id: 'axial-low-g', label: 'Axial Low-G Zone', hint: 'Ascend below 0.50 g inside a cylinder' },
  {
    id: 'dusk-archlight',
    label: 'Dusk & Night Archlight',
    hint: 'Witness twilight or night skies',
  },
  { id: 'living-storm', label: 'Living Storm Witness', hint: 'Encounter a watch or warning storm' },
]);

const VALID_MILESTONE_IDS = new Set<string>(FIELD_GUIDE_MILESTONES.map((m) => m.id));

export interface FieldGuideSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: Readonly<RingPos>;
  readonly groundH?: number;
  readonly daylight?: number;
  readonly stormSeverity?: string;
}

export const FIELD_GUIDE_BIOME_PROFILES: readonly FieldGuideBiomeProfile[] = Object.freeze([
  {
    id: 'ring-v1',
    name: 'Standard Ringworld',
    geology: 'Continental basins, tectonic ridge arcs, and wide oceanic channels.',
    floraAndPhenomena: 'Temperate forests, river valleys, shadow-square archlight & thermals.',
    elevationZones: 'Sea (0 m) · Forests (15–380 m) · Alpine snowline (> 420 m)',
  },
  {
    id: 'oneill-habitat-v1',
    name: "O'Neill Habitat · Option A",
    geology: 'Continuous 360° curved valley floor bounded by hemispherical end-cap foothills.',
    floraAndPhenomena:
      'Axial rivers, terraced groves, Coriolis wind spirals & axial low-g soaring.',
    elevationZones: 'Rim floor (1.0 g) · Ridges (0.5–0.8 g) · Zero-G central axis (h ≈ R)',
  },
  {
    id: 'oneill-banded-v1',
    name: "O'Neill Banded · Option B",
    geology: 'Three 60° sculpted land valleys alternating with three 60° glazed window strips.',
    floraAndPhenomena: '45° solar mirror beams, axial sunbeams, valley mist & opposite-strip glow.',
    elevationZones: 'Land valleys (1.0 g) · Window mullions · Central zero-g hub (0.0 g)',
  },
  {
    id: 'archipelago-v1',
    name: 'Volcanic Archipelago',
    geology: 'Deep-cobalt global ocean (~78% water) with crescent atolls and caldera spires.',
    floraAndPhenomena: 'Coastal surf, shallow reef shoals, sea-traffic lanes & thermal seabirds.',
    elevationZones: 'Trenches (< -15 m) · Lagoons (-14..0 m) · Caldera peaks (50–650 m)',
  },
  {
    id: 'canyon-rift-v1',
    name: 'Grand Canyon Rift',
    geology: 'Stratified arid red-rock mesa plateaus incised by sinuous braided chasm rivers.',
    floraAndPhenomena: 'Escarpment updrafts, convective dust devils & backlit sand-crest veils.',
    elevationZones: 'Chasm rivers (0–40 m) · Stepped benches (80–320 m) · Mesa rims (380–780 m)',
  },
  {
    id: 'alpine-fjord-v1',
    name: 'Alpine Fjord',
    geology: 'Glaciated U-shaped coastal fjords, hanging cirque lakes & steep granite headwalls.',
    floraAndPhenomena: 'Alpine spindrift plumes, waterfalls, lenticular cap clouds & diamond dust.',
    elevationZones: 'Deep fjords (< -20 m) · Conifer ledges (15–300 m) · Snow peaks (> 420 m)',
  },
  {
    id: 'terraced-garden-v1',
    name: 'Terraced Garden',
    geology: 'Pastoral stepped agricultural terraces, contour irrigation canals & stone walls.',
    floraAndPhenomena:
      'Blossom petal drift, morning canopy mist, meadow fireflies & gentle breezes.',
    elevationZones: 'Canals (0–25 m) · Cultivated terraces (30–240 m) · Upper orchards (250–480 m)',
  },
  {
    id: 'volcanic-caldera-v1',
    name: 'Volcanic Caldera',
    geology: 'Collapsed obsidian caldera rings enclosing turquoise crater lakes & basalt shelves.',
    floraAndPhenomena: 'Geothermal steam plumes, cinder-cone thermals, lenticular caps & glow.',
    elevationZones:
      'Crater lakes (-18..0 m) · Obsidian shelves (20–340 m) · Caldera rims (420–900 m)',
  },
  {
    id: 'coral-atoll-v1',
    name: 'Coral Atoll',
    geology: 'Sunlit shallow emerald lagoons ringed by barrier reef necklaces & outer trenches.',
    floraAndPhenomena:
      'Water caustics, giant kelp forests, manta shoals, whale spouts & sun-glitter.',
    elevationZones: 'Outer abyss (< -25 m) · Reef shelves (-12..-0.5 m) · Sandy cays (1–35 m)',
  },
  {
    id: 'desert-dunes-v1',
    name: 'Desert Dunes & Oasis',
    geology: 'Asymmetric wind-sculpted barchan & star dune ergs, sandstone yardangs & oases.',
    floraAndPhenomena: 'Convective dust devils, blowing sand veils, dry thermals & starlit nights.',
    elevationZones: 'Oasis pools (-3..5 m) · Dune crests (15–180 m) · Yardang mesas (200–450 m)',
  },
  {
    id: 'glacial-icecap-v1',
    name: 'Glacial Icecap & Nunataks',
    geology: 'Sweeping polar ice-dome plateaus pierced by granite nunataks & fractured ice bays.',
    floraAndPhenomena: 'Tabular icebergs, diamond-dust sparkles, spindrift & nacreous wave clouds.',
    elevationZones:
      'Ice bays (< -10 m) · Polar ice dome (80–520 m) · Granite nunataks (550–1,100 m)',
  },
  {
    id: 'karst-towers-v1',
    name: 'Karst Towers',
    geology: 'Limestone karst spire clusters, winding emerald rivers & sunken misty sinkholes.',
    floraAndPhenomena: 'Canopy transpiration mist, cliffside echoes, valley thermals & dawn haze.',
    elevationZones: 'Emerald rivers (-12..0 m) · Sinkholes (0–60 m) · Limestone crowns (120–420 m)',
  },
  {
    id: 'braided-delta-v1',
    name: 'Braided Delta',
    geology: 'Alluvial braided river-delta islands, distributary channels & oxbow lagoons.',
    floraAndPhenomena: 'Shallow caustics, sandy shoals, wetland bird flocks & warm delta updrafts.',
    elevationZones: 'Channels & oxbows (-6..0 m) · Sandbars (1–18 m) · Outer bluffs (25–140 m)',
  },
  {
    id: 'fist-of-god-v1',
    name: 'Fist-of-God Impact Spire',
    geology:
      'Colossal Ringworld underside-meteor impact spire encircled by terraced caldera walls and six glacial canyons.',
    floraAndPhenomena:
      'High-altitude spindrift, glacial meltwater cascades, valley inversions & stratospheric vistas.',
    elevationZones:
      'Caldera floor (-15..20 m) · Glacial canyons (60–420 m) · Impact spire (> 1,200 m)',
  },
  {
    id: 'mesa-buttes-v1',
    name: 'Stratified Mesa Buttes',
    geology:
      'Monument-Valley layered red-rock mesas, broad flat-topped sandstone buttes, dry arroyos & oasis basins.',
    floraAndPhenomena:
      'Escarpment ridge thermals, wheeling canyon swifts, desert heat mirages & dust devils.',
    elevationZones:
      'Oasis basins (0–25 m) · Arroyo flats (30–140 m) · Flat-topped mesas (220–560 m)',
  },
  {
    id: 'basalt-columns-v1',
    name: 'Coastal Basalt Columns',
    geology:
      'Stepped hexagonal columnar basalt headlands, vertical coastal sea-stacks & sheltered emerald coves.',
    floraAndPhenomena:
      'Cliffside surf spray, sea-stack swift flocks, littoral caustics & brisk sea-breeze lift.',
    elevationZones:
      'Emerald coves (-14..0 m) · Stepped causeways (2–45 m) · Columnar cliffs (60–340 m)',
  },
  {
    id: 'salt-flats-v1',
    name: 'Mirror Salt Flats',
    geology:
      'Vast polygonal hexagonal halite salar crust, shallow seasonal mirror-brine sheets & salt ridges.',
    floraAndPhenomena:
      'Inferior sky-reflection heat mirages, solar ice-pillars, dry thermal columns & horizon glare.',
    elevationZones:
      'Mirror brine (-0.3..0.2 m) · Polygonal crust (0.2–8 m) · Rim benches (15–160 m)',
  },
  {
    id: 'cloud-forest-v1',
    name: 'Highland Cloud Forest',
    geology:
      'Sheer flat-topped tepui mesas, misty cascading waterfalls & lush mossy emerald valley basins.',
    floraAndPhenomena:
      'Valley radiation fog seas, backlit canopy shafts, fluttering butterflies & tropical thermals.',
    elevationZones:
      'Mossy valleys (10–140 m) · Cloud shelves (160–420 m) · Tepui plateaus (480–950 m)',
  },
  {
    id: 'badlands-hoodoos-v1',
    name: 'Painted Badlands & Hoodoos',
    geology:
      'Eroded ochre siltstone fins, iron-banded sandstone hoodoo spires & sinuous dry wash labyrinths.',
    floraAndPhenomena:
      'Canyon thermal columns, glowing sunset strata bands, aeolian dust plumes & desert swifts.',
    elevationZones: 'Dry washes (0–35 m) · Painted benches (40–240 m) · Hoodoo spires (260–540 m)',
  },
  {
    id: 'glacial-lagoons-v1',
    name: 'Iceberg Glacial Lagoons',
    geology:
      'Calving tidewater glacier fronts emptying into milky-turquoise moraine lagoons & dark basalt bars.',
    floraAndPhenomena:
      'Drifting blue icebergs, katabatic glacial winds, spindrift veils & high-latitude sun pillars.',
    elevationZones:
      'Glacial lagoons (-18..0 m) · Moraine bars (2–30 m) · Crevassed icefields (60–720 m)',
  },
  {
    id: 'sea-stacks-v1',
    name: 'Sea-Stack Headland Coast',
    geology:
      'Wave-carved coastal promontories, natural sea arches, crescent cove beaches & towering offshore monoliths.',
    floraAndPhenomena:
      'Breaking cliff spray, soaring coastal seabirds, kelp shoals & onshore ridge-lift currents.',
    elevationZones:
      'Coastal coves (-16..0 m) · Sea-arch terraces (4–55 m) · Offshore stacks (70–320 m)',
  },
  {
    id: 'limestone-cenotes-v1',
    name: 'Limestone Cenotes & Sinkholes',
    geology:
      'Collapsed karst limestone shelf punctured by deep sapphire cenote wells & flooded cave passages.',
    floraAndPhenomena:
      'Subterranean sunbeam shafts, emerald lagoon caustics, humid canopy mist & cave-mouth swifts.',
    elevationZones:
      'Submerged cenotes (-22..0 m) · Limestone rims (4–40 m) · Karst canopy shelf (45–210 m)',
  },
  {
    id: 'mangrove-deltas-v1',
    name: 'Tidal Mangrove Deltas',
    geology:
      'Labyrinthine intertidal silt channels, root-bound delta islets & broad brackish estuary flats.',
    floraAndPhenomena:
      'Tidal dragonflies, humid estuary mist, evening firefly swarms & warm coastal sea breezes.',
    elevationZones:
      'Tidal creeks (-5..0 m) · Mangrove islets (0.5–8 m) · Inner river levees (10–85 m)',
  },
  {
    id: 'obsidian-steppes-v1',
    name: 'Obsidian Basalt Steppes',
    geology:
      'Stepped volcanic glass terraces, fractured dark basalt escarpments & clear mineral rift lakes.',
    floraAndPhenomena:
      'Crisp volcanic thermals, caldera glow horizons, wind ribbons & glassy specular reflections.',
    elevationZones:
      'Rift lakes (-12..0 m) · Basalt benches (30–240 m) · Obsidian escarpments (260–680 m)',
  },
  {
    id: 'bioluminescent-fjords-v1',
    name: 'Bioluminescent Fjords',
    geology:
      'Glacier-carved dark gneiss sea cliffs, submerged deep-water troughs & glowing shoreline coves.',
    floraAndPhenomena:
      'Nocturnal dinoflagellate surf glow, aurora reflections, sea-cave echo & cold katabatic winds.',
    elevationZones:
      'Glowing inlets (-28..0 m) · Basalt ledges (10–140 m) · Ice-scoured ridges (150–640 m)',
  },
  {
    id: 'redwood-calderas-v1',
    name: 'Redwood Calderas',
    geology:
      'Ancient sunken volcanic caldera rim filled with deep humus benches, mist basins & basalt springs.',
    floraAndPhenomena:
      'Towering coastal redwoods, drifting canopy mist, sunbeam cathedral shafts & humid forest chorus.',
    elevationZones:
      'Caldera springs (-10..0 m) · Redwood benches (12–190 m) · Caldera rim walls (220–720 m)',
  },
]);

const BIOME_PROFILE_MAP = new Map<string, FieldGuideBiomeProfile>(
  FIELD_GUIDE_BIOME_PROFILES.map((p) => [p.id, p]),
);

/** True when `rawId` has a bespoke curated ecology profile (Map-backed, prototype-safe). */
export function hasCuratedFieldGuideBiomeProfile(rawId: unknown): boolean {
  if (typeof rawId !== 'string') return false;
  const clean = rawId.trim().toLowerCase();
  return clean.length > 0 && BIOME_PROFILE_MAP.has(clean);
}

/** Filters biome ecology profiles by case-insensitive substring across id, name, geology, flora & zones. */
export function filterFieldGuideBiomeProfiles(
  profiles: readonly FieldGuideBiomeProfile[],
  rawQuery: string,
): readonly FieldGuideBiomeProfile[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return profiles;
  return profiles.filter((p) =>
    `${p.id} ${p.name} ${p.geology} ${p.floraAndPhenomena} ${p.elevationZones}`
      .toLowerCase()
      .includes(q),
  );
}

/** Resolves the ecology profile for any `RingSpec.generator` ID with graceful fallback. */
export function resolveGeneratorEcologyProfile(rawId: unknown): FieldGuideBiomeProfile {
  const sanitized = sanitizeFieldGuideLabel(rawId, 64).toLowerCase();
  const clean = sanitized.length > 0 ? sanitized : 'ring-v1';
  const hit = BIOME_PROFILE_MAP.get(clean);
  if (hit) return hit;
  const title = clean
    .replace(/-v\d+$/, '')
    .split('-')
    .filter(Boolean)
    .map((w) => `${w.slice(0, 1).toUpperCase()}${w.slice(1)}`)
    .join(' ');
  return {
    id: clean,
    name: title || clean,
    geology: `Pluggable procedural terrain profile (${clean}).`,
    floraAndPhenomena: 'Adaptive biome cover, atmospheric optics, and elevation-driven weather.',
    elevationZones: 'Littoral (< 15 m) · Midlands (15–400 m) · Highlands (> 400 m)',
  };
}

/** Classifies active world geometry into `Ringworld`, `Island Three`, or `Rama`. */
export function resolveHabitatGeometryClass(
  spec: Pick<RingSpec, 'ends' | 'radiusM' | 'widthM'> | null | undefined,
): FieldGuideHabitatClass {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return 'Ringworld';
  }
  const r =
    typeof spec.radiusM === 'number' && Number.isFinite(spec.radiusM) ? spec.radiusM : 3_200;
  const w = typeof spec.widthM === 'number' && Number.isFinite(spec.widthM) ? spec.widthM : 32_000;
  if (r >= 6_000 || w >= 42_000) return 'Rama';
  return 'Island Three';
}

/**
 * Classifies live circumferential position into Option B Land vs Window Strip `k/N`
 * (normalizing even `bands: 6`, odd `bands: 3`, and defaulted `oneill-banded-v1` -> `6` alternating `3L+3W` strips).
 */
export function resolveFieldGuideStrip(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'> | null | undefined,
  pos: Readonly<RingPos>,
): FieldGuideStripInfo {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') {
    return { kind: 'continuous', index: 0, total: 0, label: 'Continuous Land', isOptionB: false };
  }
  const hasExplicitBands = typeof spec.bands === 'number' && Number.isFinite(spec.bands);
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const rawBands = hasExplicitBands
    ? Math.floor(spec.bands as number)
    : gen === 'oneill-banded-v1'
      ? 6
      : 1;
  if (rawBands < 2 || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return { kind: 'continuous', index: 0, total: 0, label: 'Continuous Land', isOptionB: false };
  }
  const pairs =
    rawBands % 2 === 0
      ? Math.min(MAX_FIELD_GUIDE_OPTION_B_PAIRS, rawBands / 2)
      : Math.min(MAX_FIELD_GUIDE_OPTION_B_PAIRS, rawBands);
  const stripCount = pairs * 2;
  const f = wrapFieldGuideAbsS(pos, spec.circumferenceM) / spec.circumferenceM;
  const idx = floorMod(Math.floor(f * stripCount), stripCount);
  const pairNum = Math.floor(idx / 2) + 1;
  const kind: FieldGuideStripKind = idx % 2 === 0 ? 'land' : 'window';
  return {
    kind,
    index: pairNum,
    total: pairs,
    label: kind === 'land' ? `Land Strip ${pairNum}/${pairs}` : `Window Strip ${pairNum}/${pairs}`,
    isOptionB: true,
  };
}

export interface FieldGuideContext {
  readonly ringName: string;
  readonly generatorId: string;
  readonly biomeProfile: FieldGuideBiomeProfile;
  readonly habitatClass: FieldGuideHabitatClass;
  readonly isCylinder: boolean;
  readonly radiusM: number;
  readonly circumferenceM: number;
  readonly widthM: number;
  readonly gravityG0: number;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly effectiveGravityG: number;
  readonly stripLabel: string;
  readonly stripInfo: FieldGuideStripInfo;
  readonly activeEntryIds: readonly FieldGuideEntryId[];
  readonly liveNotes: Readonly<Partial<Record<FieldGuideEntryId, string>>>;
  readonly triggeredMilestones: readonly FieldGuideMilestoneId[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v);
}

function addModFinite(a: number, b: number, mod: number): number {
  const half = mod - a;
  return b >= half ? b - half : a + b;
}

function mulModFinite(a: number, k: number, mod: number): number {
  let acc = 0;
  let base = floorMod(a, mod);
  let rem = Math.trunc(k);
  while (rem > 0) {
    if (rem % 2 === 1) acc = addModFinite(acc, base, mod);
    base = addModFinite(base, base, mod);
    rem = Math.floor(rem / 2);
  }
  return acc;
}

/**
 * Wraps `(pos.ts0, pos.s)` into `[0, circumferenceM)` without IEEE-754 overflow for extreme
 * `ts0` (`1e305`) or `s` (`1e308`) inputs, normalizing `-0` to `0`.
 */
export function wrapFieldGuideAbsS(
  pos: Readonly<RingPos> | null | undefined,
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
  const tileWrapped = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const sWrapped = floorMod(s, circumferenceM);
  const result = addModFinite(tileWrapped, sWrapped, circumferenceM);
  return result === 0 ? 0 : result;
}

/** Evaluates live contextual phenomena & discovery triggers from world geometry and explorer pose. */
export function evaluateFieldGuideContext(input: FieldGuideSampleInput): FieldGuideContext {
  const { spec, pos } = input;
  const safeH = Number.isFinite(pos.h) ? pos.h : 0;
  const aglM =
    typeof input.groundH === 'number' && Number.isFinite(input.groundH)
      ? Math.max(0, safeH - input.groundH)
      : Math.max(0, safeH);
  const isCylinder = spec?.ends === 'caps';
  const g0G = spec && Number.isFinite(spec.gravityG) && spec.gravityG >= 0 ? spec.gravityG : 1;
  const radiusM = spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 1;
  const radialFrac = isCylinder ? clamp01(1 - Math.max(0, safeH) / radiusM) : 1;
  const effectiveGravityG = Math.round(g0G * radialFrac * 1_000) / 1_000;
  const oceanFrac = spec && Number.isFinite(spec.oceanFraction) ? spec.oceanFraction : 0.25;
  const daylight =
    typeof input.daylight === 'number' && Number.isFinite(input.daylight)
      ? clamp01(input.daylight)
      : 0.8;
  const sev = typeof input.stormSeverity === 'string' ? input.stormSeverity.toLowerCase() : 'calm';
  const stormActive = sev === 'watch' || sev === 'warning' || sev === 'gale' || sev === 'storm';

  const stripInfo = resolveFieldGuideStrip(spec, pos);
  const isBanded = isCylinder && stripInfo.isOptionB;
  const stripLabel = stripInfo.label;
  const rawGen = spec ? sanitizeFieldGuideLabel(spec.generator, 64).toLowerCase() : '';
  const generatorId = rawGen.length > 0 ? rawGen : 'ring-v1';
  const biomeProfile = resolveGeneratorEcologyProfile(generatorId);
  const habitatClass = resolveHabitatGeometryClass(spec);
  const circumferenceM =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : 262_144;
  const widthM = spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 0;

  const activeEntryIds: FieldGuideEntryId[] = [];
  const liveNotes: Partial<Record<FieldGuideEntryId, string>> = {};
  const triggeredMilestones: FieldGuideMilestoneId[] = [];

  if (oceanFrac > 0.02 && aglM < 15 && safeH <= 25) {
    activeEntryIds.push('coastal-shelf');
    liveNotes['coastal-shelf'] = `Now at ${Math.round(aglM)} m AGL near littoral zone`;
    triggeredMilestones.push('coastline');
  }
  if (safeH > 400) {
    activeEntryIds.push('alpine-ridges');
    liveNotes['alpine-ridges'] = `Current elevation ${Math.round(safeH)} m above datum`;
    triggeredMilestones.push('highland-overlook');
  }
  if (aglM > 900) {
    activeEntryIds.push('high-cruise');
    liveNotes['high-cruise'] = `Cruising at ${Math.round(aglM)} m AGL`;
    triggeredMilestones.push('high-cruise');
  }

  if (isCylinder) {
    activeEntryIds.push('oneill-gravity');
    const diamKm = ((radiusM * 2) / 1_000).toFixed(1);
    liveNotes['oneill-gravity'] =
      `Local g(h) = ${effectiveGravityG.toFixed(2)} g · Interior 2R = ${diamKm} km`;
    triggeredMilestones.push('oneill-visit');
    if (effectiveGravityG < 0.5) {
      triggeredMilestones.push('axial-low-g');
    }
    if (isBanded) {
      activeEntryIds.push('oneill-mirrors');
      liveNotes['oneill-mirrors'] =
        `Currently over ${stripLabel} (${stripInfo.total}L+${stripInfo.total}W · 45° solar mirrors)`;
    }
  } else {
    activeEntryIds.push('ringworld-horizon');
    const vRim = Math.sqrt(g0G * FIELD_GUIDE_G0_MPS2 * radiusM);
    const circKm = spec ? (spec.circumferenceM / 1_000).toFixed(0) : '—';
    liveNotes['ringworld-horizon'] =
      `Rim spin ≈ ${(vRim / 1_000).toFixed(1)} km/s · C = ${circKm} km`;
  }

  if (daylight < 0.35) {
    activeEntryIds.push('archlight-eclipse');
    liveNotes['archlight-eclipse'] = `Low solar daylight (${Math.round(daylight * 100)}%)`;
    triggeredMilestones.push('dusk-archlight');
  }
  if (stormActive) {
    activeEntryIds.push('living-storm');
    liveNotes['living-storm'] = `Active weather advisory: ${sev}`;
    triggeredMilestones.push('living-storm');
  }

  const rawName = spec ? sanitizeFieldGuideLabel(spec.name, MAX_FIELD_GUIDE_LABEL_CHARS) : '';
  const ringName = rawName.length > 0 ? rawName : 'Ringworld';

  return {
    ringName,
    generatorId,
    biomeProfile,
    habitatClass,
    isCylinder,
    radiusM,
    circumferenceM,
    widthM,
    gravityG0: g0G,
    altitudeM: Math.round(safeH * 10) / 10,
    aglM: Math.round(aglM * 10) / 10,
    effectiveGravityG,
    stripLabel,
    stripInfo,
    activeEntryIds,
    liveNotes,
    triggeredMilestones,
  };
}

/** Builds a clean shareable Markdown/plain field note summarizing active ecology, habitat, strip & live discoveries. */
export function buildFieldGuideNoteText(
  ctx: FieldGuideContext,
  discovered: readonly FieldGuideMilestoneId[] = [],
  liveHighlights: readonly FieldGuideLiveHighlight[] = [],
): string {
  const lines: string[] = [
    `# Arcward Field Note — ${ctx.ringName}`,
    `Habitat: ${ctx.habitatClass} | Generator: ${ctx.biomeProfile.name} (${ctx.generatorId})`,
    `Strip Sensor: ${ctx.stripInfo.label} | Local Gravity: ${ctx.effectiveGravityG.toFixed(2)} g | Altitude: ${Math.round(ctx.altitudeM)} m (${Math.round(ctx.aglM)} m AGL)`,
    `Geology: ${ctx.biomeProfile.geology}`,
    `Flora & Phenomena: ${ctx.biomeProfile.floraAndPhenomena}`,
    `Elevation Zones: ${ctx.biomeProfile.elevationZones}`,
  ];
  const liveLines = ctx.activeEntryIds
    .map((id) => {
      const entry = FIELD_GUIDE_ENTRIES.find((e) => e.id === id);
      const note = ctx.liveNotes[id];
      if (!entry) return null;
      return note ? `- ${entry.title}: ${note}` : `- ${entry.title}`;
    })
    .filter((v): v is string => v !== null);
  if (liveLines.length > 0) {
    lines.push('Live Phenomena:', ...liveLines);
  }
  if (liveHighlights.length > 0) {
    lines.push(
      'Live Field Observations:',
      ...liveHighlights.map((h) => `- [${h.tier}] ${h.title}: ${h.summary}`),
    );
  }
  lines.push(`Discoveries: ${discovered.length}/${FIELD_GUIDE_MILESTONES.length} milestones`);
  return lines.join('\n');
}

/** Sanitizes an arbitrary JSON value into a deduplicated set of known milestone IDs. */
export function normalizeDiscoveredMilestones(raw: unknown): FieldGuideMilestoneId[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw &&
        typeof raw === 'object' &&
        Object.hasOwn(raw, 'discovered') &&
        Array.isArray((raw as { discovered?: unknown }).discovered)
      ? (raw as { discovered: unknown[] }).discovered
      : [];
  const seen = new Set<FieldGuideMilestoneId>();
  for (const item of arr) {
    if (typeof item === 'string' && VALID_MILESTONE_IDS.has(item)) {
      seen.add(item as FieldGuideMilestoneId);
    }
  }
  return FIELD_GUIDE_MILESTONES.map((m) => m.id).filter((id) => seen.has(id));
}

export function loadDiscoveredMilestones(storage?: StorageLike | null): FieldGuideMilestoneId[] {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(FIELD_GUIDE_STORAGE_KEY);
    if (!raw || raw.length > MAX_FIELD_GUIDE_STORAGE_BYTES) return [];
    return normalizeDiscoveredMilestones(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveDiscoveredMilestones(
  storage: StorageLike | null | undefined,
  ids: readonly FieldGuideMilestoneId[],
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    const clean = normalizeDiscoveredMilestones(ids);
    storage.setItem(FIELD_GUIDE_STORAGE_KEY, JSON.stringify({ v: 1, discovered: clean }));
    return true;
  } catch {
    return false;
  }
}

interface GuardKeyLike {
  readonly code?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  readonly composedPath?: () => readonly unknown[];
}

interface GuardDocLike {
  readonly activeElement?: unknown;
  readonly documentElement?: { readonly classList?: { contains(c: string): boolean } };
  readonly body?: { readonly classList?: { contains(c: string): boolean } };
  readonly querySelector?: (selector: string) => unknown;
}

/** True when Clean View is active on `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isFieldGuideCleanViewActive(doc?: GuardDocLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore body classList errors on minimal stubs.
  }
  return isCleanViewActive(doc as unknown as KeyboardGuardDocumentLike | null | undefined);
}

const NO_ACTIVE_DOC: KeyboardGuardDocumentLike = { activeElement: null };

/**
 * Guards collision-free `Alt+Shift+3` (`Digit3`) against bare `Digit3` (ring class switch),
 * `Shift+3`, other modifiers, IME (`isComposing` / `keyCode === 229`), repeat, editable inputs
 * (including ARIA textbox/searchbox/combobox & Shadow DOM), open modals, and Clean View.
 */
export function shouldToggleFieldGuide(
  ev: GuardKeyLike,
  doc?: (GuardDocLike & { querySelectorAll?(selector: string): Iterable<unknown> }) | null,
  ownDialog?: unknown,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (ev.code !== 'Digit3') return false;
  const kEv = ev as unknown as KeyboardEventLike;
  const kDoc = doc as unknown as KeyboardGuardDocumentLike | null | undefined;
  if (
    isEditableKeyTarget(kEv, NO_ACTIVE_DOC) ||
    (doc?.activeElement != null &&
      isEditableKeyTarget(doc.activeElement as EventTarget, NO_ACTIVE_DOC))
  ) {
    return false;
  }
  if (isFieldGuideCleanViewActive(doc)) return false;
  if (ownDialog != null && typeof doc?.querySelectorAll === 'function') {
    try {
      const openDialogs = Array.from(doc.querySelectorAll('dialog[open]'));
      if (openDialogs.some((d) => d !== ownDialog)) return false;
      const ariaModals = Array.from(doc.querySelectorAll('[aria-modal="true"]:not([hidden])'));
      if (ariaModals.some((m) => m !== ownDialog)) return false;
      return true;
    } catch {
      // Fall through to standard modal guard on stub documents.
    }
  }
  if (hasOpenModalDialog(kDoc)) return false;
  return true;
}

/**
 * Guards capture-phase `Escape` when the Field Guide `<dialog>` is open: returns `true` only for
 * unmodified, non-repeat, non-defaultPrevented, non-IME (`keyCode !== 229`) `Escape` outside
 * editable controls (isolated via `NO_ACTIVE_DOC`), Clean View, and higher-stacked foreign modals.
 */
export function shouldCloseFieldGuideOnEscape(
  ev: GuardKeyLike,
  doc?: (GuardDocLike & { querySelectorAll?(selector: string): Iterable<unknown> }) | null,
  ownDialog?: unknown,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== 'Escape') return false;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
  if (isFieldGuideCleanViewActive(doc)) return false;
  const kEv = ev as unknown as KeyboardEventLike;
  if (
    isEditableKeyTarget(kEv, NO_ACTIVE_DOC) ||
    (doc?.activeElement != null &&
      isEditableKeyTarget(doc.activeElement as EventTarget, NO_ACTIVE_DOC))
  ) {
    return false;
  }
  if (typeof doc?.querySelectorAll === 'function') {
    try {
      const openDialogs = Array.from(doc.querySelectorAll('dialog[open]'));
      if (openDialogs.some((d) => d !== ownDialog)) return false;
      const ariaModals = Array.from(doc.querySelectorAll('[aria-modal="true"]:not([hidden])'));
      if (ariaModals.some((m) => m !== ownDialog)) return false;
    } catch {
      // Tolerate stub documents.
    }
  } else if (typeof doc?.querySelector === 'function') {
    try {
      const foreign = doc.querySelector('[aria-modal="true"]:not([hidden])');
      if (foreign != null && foreign !== ownDialog) return false;
    } catch {
      // Tolerate stub documents.
    }
  }
  return true;
}
