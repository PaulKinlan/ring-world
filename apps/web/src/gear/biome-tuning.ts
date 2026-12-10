// Curated M5 Field Gear Thermal Cloak, Torch & Shelter Beacon Biome Tuning
// covering all 24 live `@arcward/worldgen` generators + upcoming
// `bioluminescent-fjords-v1` & `redwood-calderas-v1` (`26` curated entries)
// plus deterministic fallback for future `27+` slugs (#5220).
import type { RingSpec } from '@arcward/core';

export type GearThermalCloakTier = 'standard-jacket' | 'insulated-cloak' | 'pressurized-shell';
export type GearTorchOutputMode = 'low-glare' | 'warm-amber' | 'high-beam' | 'cryo-flare';

export interface GearBiomeTuning {
  readonly generator: string;
  readonly biomeName: string;
  readonly thermalCloakTier: GearThermalCloakTier;
  readonly torchOutputMode: GearTorchOutputMode;
  readonly beaconWarmthRadiusM: number;
  readonly fieldNote: string;
}

/** Curated cloak, torch & shelter-beacon tuning across 26 built-in worldgen generators. */
export const GEAR_BIOME_TUNINGS: Readonly<Record<string, GearBiomeTuning>> = Object.freeze({
  'alpine-fjord-v1': Object.freeze({
    generator: 'alpine-fjord-v1',
    biomeName: 'Alpine Fjord',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'cryo-flare',
    beaconWarmthRadiusM: 32,
    fieldNote: 'Insulated cloak + cryo-flare torch cut glacial gusts along fjord headwalls.',
  }),
  'archipelago-v1': Object.freeze({
    generator: 'archipelago-v1',
    biomeName: 'Volcanic Archipelago',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Salt-sealed jacket & warm-amber torch preserve night vision across sea squalls.',
  }),
  'badlands-hoodoos-v1': Object.freeze({
    generator: 'badlands-hoodoos-v1',
    biomeName: 'Badlands Hoodoos',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'low-glare',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Low-glare torch prevents dust scatter; deploy beacon before desert night drop.',
  }),
  'basalt-columns-v1': Object.freeze({
    generator: 'basalt-columns-v1',
    biomeName: 'Basalt Columns',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 30,
    fieldNote: 'High-beam torch reveals dark hexagonal drop-offs across coastal basalt shelves.',
  }),
  'bioluminescent-fjords-v1': Object.freeze({
    generator: 'bioluminescent-fjords-v1',
    biomeName: 'Bioluminescent Fjords',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'low-glare',
    beaconWarmthRadiusM: 34,
    fieldNote: 'Low-glare torch preserves luminous tide glow while insulated cloak holds warmth.',
  }),
  'braided-delta-v1': Object.freeze({
    generator: 'braided-delta-v1',
    biomeName: 'Braided Delta',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Warm-amber beam cuts river mist; stake shelter beacons on dry gravel bars.',
  }),
  'canyon-rift-v1': Object.freeze({
    generator: 'canyon-rift-v1',
    biomeName: 'Canyon Rift',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 30,
    fieldNote: 'High-beam torch probes deep canyon shadow walls; cloak shields vertical drafts.',
  }),
  'cloud-forest-v1': Object.freeze({
    generator: 'cloud-forest-v1',
    biomeName: 'Cloud Forest',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 30,
    fieldNote: 'Warm-amber torch penetrates dense canopy fog without washing out wet foliage.',
  }),
  'coral-atoll-v1': Object.freeze({
    generator: 'coral-atoll-v1',
    biomeName: 'Coral Atoll',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'low-glare',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Low-glare beam avoids lagoon reflection; anchor beacons above tidal reef flats.',
  }),
  'desert-dunes-v1': Object.freeze({
    generator: 'desert-dunes-v1',
    biomeName: 'Desert Dunes',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 32,
    fieldNote: 'Reflective cloak handles midday heat and deep shadow-band desert freezes.',
  }),
  'fist-of-god-v1': Object.freeze({
    generator: 'fist-of-god-v1',
    biomeName: 'Fist of God Spire',
    thermalCloakTier: 'pressurized-shell',
    torchOutputMode: 'cryo-flare',
    beaconWarmthRadiusM: 38,
    fieldNote: 'Pressurized rim shell & high-output beacon required on thin-air spire ascents.',
  }),
  'glacial-icecap-v1': Object.freeze({
    generator: 'glacial-icecap-v1',
    biomeName: 'Glacial Icecap',
    thermalCloakTier: 'pressurized-shell',
    torchOutputMode: 'cryo-flare',
    beaconWarmthRadiusM: 36,
    fieldNote: 'Sealed thermal shell + cryo-flare torch sustain survival through polar whiteout.',
  }),
  'glacial-lagoons-v1': Object.freeze({
    generator: 'glacial-lagoons-v1',
    biomeName: 'Glacial Lagoons',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'cryo-flare',
    beaconWarmthRadiusM: 32,
    fieldNote: 'Insulated cloak resists meltwater spray; anchor beacons on dry moraine ridges.',
  }),
  'karst-towers-v1': Object.freeze({
    generator: 'karst-towers-v1',
    biomeName: 'Karst Towers',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 28,
    fieldNote: 'High-beam torch illuminates limestone chimneys and hidden valley floor caverns.',
  }),
  'limestone-cenotes-v1': Object.freeze({
    generator: 'limestone-cenotes-v1',
    biomeName: 'Limestone Cenotes',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 30,
    fieldNote: 'High-beam torch maps flooded cenote shafts; cloak buffers cool cavern drafts.',
  }),
  'mangrove-deltas-v1': Object.freeze({
    generator: 'mangrove-deltas-v1',
    biomeName: 'Mangrove Deltas',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Warm-amber beam threads dense mangrove roots; anchor beacons on firm levees.',
  }),
  'mesa-buttes-v1': Object.freeze({
    generator: 'mesa-buttes-v1',
    biomeName: 'Mesa Buttes',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'low-glare',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Low-glare torch reduces redrock bounce; plant shelter beacons on plateau rims.',
  }),
  'obsidian-steppes-v1': Object.freeze({
    generator: 'obsidian-steppes-v1',
    biomeName: 'Obsidian Steppes',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 32,
    fieldNote: 'High-beam torch cuts jet-black volcanic plains; cloak blocks abrasive ash wind.',
  }),
  'oneill-banded-v1': Object.freeze({
    generator: 'oneill-banded-v1',
    biomeName: "O'Neill Banded Cylinder",
    thermalCloakTier: 'pressurized-shell',
    torchOutputMode: 'low-glare',
    beaconWarmthRadiusM: 30,
    fieldNote: 'Low-glare torch avoids mirror glare; anchor beacons strictly on 3L+3W Land Strips.',
  }),
  'oneill-habitat-v1': Object.freeze({
    generator: 'oneill-habitat-v1',
    biomeName: "O'Neill Habitat Cylinder",
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Controlled cylinder climate favors light field jacket & warm-amber night torch.',
  }),
  'topopolis-v1': Object.freeze({
    generator: 'topopolis-v1',
    biomeName: 'Topopolis Cylinder',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Controlled cylinder climate favors light field jacket & warm-amber night torch.',
  }),
  'redwood-calderas-v1': Object.freeze({
    generator: 'redwood-calderas-v1',
    biomeName: 'Redwood Calderas',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 30,
    fieldNote: 'Warm-amber torch cuts towering redwood mist; cloak shields cool caldera evenings.',
  }),
  'ring-v1': Object.freeze({
    generator: 'ring-v1',
    biomeName: 'Arcward Ringworld',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Balanced field jacket, warm-amber torch & 28 m shelter beacon coverage.',
  }),
  'salt-flats-v1': Object.freeze({
    generator: 'salt-flats-v1',
    biomeName: 'Salt Flats',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'low-glare',
    beaconWarmthRadiusM: 30,
    fieldNote:
      'Low-glare optics tame salt-pan reflection; cloak guards sharp night radiation chill.',
  }),
  'sea-stacks-v1': Object.freeze({
    generator: 'sea-stacks-v1',
    biomeName: 'Sea Stacks',
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 32,
    fieldNote: 'Stormproof cloak + high-beam torch handle coastal spray and sheer stack ledges.',
  }),
  'terraced-garden-v1': Object.freeze({
    generator: 'terraced-garden-v1',
    biomeName: 'Terraced Garden',
    thermalCloakTier: 'standard-jacket',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: 'Warm-amber torch & light jacket suit mild cultivated contour valleys.',
  }),
  'volcanic-caldera-v1': Object.freeze({
    generator: 'volcanic-caldera-v1',
    biomeName: 'Volcanic Caldera',
    thermalCloakTier: 'pressurized-shell',
    torchOutputMode: 'high-beam',
    beaconWarmthRadiusM: 34,
    fieldNote: 'Sealed shell filters sulfur haze; high-beam torch pierces fumarole plumes.',
  }),
});

/** Frozen list of all curated gear biome tuning generator keys (`26` built-in generators). */
export const GEAR_TUNING_GENERATORS: readonly string[] = Object.freeze(
  Object.keys(GEAR_BIOME_TUNINGS),
);

const MAX_GENERATOR_SLUG_LEN = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

/** True when `generator` has an own curated gear tuning entry (case-insensitive, prototype-safe). */
export function hasCuratedGearBiomeTuning(generator: string | null | undefined): boolean {
  if (typeof generator !== 'string') return false;
  const normalized = stripControlChars(generator).trim().toLowerCase();
  return normalized.length > 0 && Object.hasOwn(GEAR_BIOME_TUNINGS, normalized);
}

function titleCaseWord(word: string): string {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function humanizeGeneratorSlug(slug: string): string {
  const parts = slug
    .trim()
    .replace(/-v\d+$/i, '')
    .split(/[^a-zA-Z0-9]+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return 'Ring Sector';
  return parts.map(titleCaseWord).join(' ');
}

/**
 * Resolves curated thermal cloak, torch & shelter-beacon tuning for all 24+ live
 * `@arcward/worldgen` generators plus deterministic fallback for future `27+` slugs.
 */
export function resolveGearBiomeTuning(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): GearBiomeTuning {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
  const cleaned =
    typeof safeSpec?.generator === 'string'
      ? stripControlChars(safeSpec.generator).trim().slice(0, MAX_GENERATOR_SLUG_LEN)
      : '';
  const raw = cleaned.length > 0 ? cleaned : 'ring-v1';
  const normalized = raw.toLowerCase();
  if (Object.hasOwn(GEAR_BIOME_TUNINGS, normalized)) {
    const exact = GEAR_BIOME_TUNINGS[normalized];
    if (exact) return exact;
  }
  const biomeName = humanizeGeneratorSlug(raw);
  return {
    generator: raw,
    biomeName,
    thermalCloakTier: 'insulated-cloak',
    torchOutputMode: 'warm-amber',
    beaconWarmthRadiusM: 28,
    fieldNote: `Insulated field kit & 28 m shelter beacons tuned for ${biomeName} expeditions.`,
  };
}
