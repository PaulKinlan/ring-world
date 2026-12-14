// On-demand lazy loader & lightweight catalog metadata for non-default world generators (#4765).
// Keeps all 26 non-default generator implementations (and their embedded WASM kernels) out of
// bare-`/` browser worker & UI bundles while loading any requested generator cleanly on demand.
import {
  DEFAULT_WORLD_GENERATOR,
  type RingEnds,
  type RingSpec,
  type WorldGeneratorId,
} from '@arcward/core';
import { resolveGeneratorIdForSpec, worldGeneratorStore } from './dispatch.ts';
import { ringV1Generator } from './ring-v1.ts';
import { listRegisteredWorldGenerators, registerWorldGenerator } from './store.ts';
import type { WorldGenerator } from './types.ts';

/** Pure catalog metadata for a world generator (zero executable terrain/WASM dependencies). */
export interface WorldGeneratorMeta {
  readonly id: WorldGeneratorId;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly RingEnds[];
}

type GeneratorModule = Record<string, unknown>;
type GeneratorLoader = () => Promise<GeneratorModule>;

const RIM_AND_CAPS: readonly RingEnds[] = Object.freeze(['rim', 'caps'] as const);
const CAPS_ONLY: readonly RingEnds[] = Object.freeze(['caps'] as const);

// Explicit dynamic import loaders keep all 26 non-default generator modules out of bare-`/`
// bundles while working identically across Vite/Rolldown browser & worker builds, Vitest,
// raw Node ESM, and Cloudflare workerd (avoids build-time glob macro guards that evaluate
// false after Vite bundle expansion, #6122).
const LAZY_LOADERS: ReadonlyMap<string, GeneratorLoader> = new Map<string, GeneratorLoader>([
  ['alpine-fjord-v1', () => import('./alpine-fjord-v1.ts')],
  ['archipelago-v1', () => import('./archipelago-v1.ts')],
  ['badlands-hoodoos-v1', () => import('./badlands-hoodoos-v1.ts')],
  ['basalt-columns-v1', () => import('./basalt-columns-v1.ts')],
  ['bioluminescent-fjords-v1', () => import('./bioluminescent-fjords-v1.ts')],
  ['braided-delta-v1', () => import('./braided-delta-v1.ts')],
  ['canyon-rift-v1', () => import('./canyon-rift-v1.ts')],
  ['cloud-forest-v1', () => import('./cloud-forest-v1.ts')],
  ['coral-atoll-v1', () => import('./coral-atoll-v1.ts')],
  ['desert-dunes-v1', () => import('./desert-dunes-v1.ts')],
  ['fist-of-god-v1', () => import('./fist-of-god-v1.ts')],
  ['glacial-icecap-v1', () => import('./glacial-icecap-v1.ts')],
  ['glacial-lagoons-v1', () => import('./glacial-lagoons-v1.ts')],
  ['karst-towers-v1', () => import('./karst-towers-v1.ts')],
  ['limestone-cenotes-v1', () => import('./limestone-cenotes-v1.ts')],
  ['mangrove-deltas-v1', () => import('./mangrove-deltas-v1.ts')],
  ['mesa-buttes-v1', () => import('./mesa-buttes-v1.ts')],
  ['obsidian-steppes-v1', () => import('./obsidian-steppes-v1.ts')],
  ['oneill-banded-v1', () => import('./oneill-banded-v1.ts')],
  ['oneill-habitat-v1', () => import('./oneill-habitat-v1.ts')],
  ['redwood-calderas-v1', () => import('./redwood-calderas-v1.ts')],
  ['salt-flats-v1', () => import('./salt-flats-v1.ts')],
  ['sea-stacks-v1', () => import('./sea-stacks-v1.ts')],
  ['terraced-garden-v1', () => import('./terraced-garden-v1.ts')],
  ['topopolis-v1', () => import('./topopolis-v1.ts')],
  ['volcanic-caldera-v1', () => import('./volcanic-caldera-v1.ts')],
]);

/** Pure static metadata for built-in non-default generators (verified against live modules in tests). */
const STATIC_META_BY_ID: Readonly<Record<string, Omit<WorldGeneratorMeta, 'id'>>> = Object.freeze({
  'alpine-fjord-v1': Object.freeze({
    label: 'Alpine Fjords',
    summary:
      'Steep glaciated U-shaped coastal fjords, deep sapphire sea-inlets, snow-capped cirque peaks, and elevated hanging glacial tarns.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'archipelago-v1': Object.freeze({
    label: 'Volcanic Archipelago & Turquoise Atolls',
    summary:
      'Deep-cobalt global ocean punctuated by ring-seeded crescent coral atolls, shallow turquoise lagoons, and volcanic caldera spires.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'badlands-hoodoos-v1': Object.freeze({
    label: 'Painted Badlands & Hoodoos',
    summary:
      'Bryce-Canyon stratified terracotta and ochre sandstone benches, eroded fluted hoodoo pillars, incised dry arroyos, and sweeping red-rock flats.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'basalt-columns-v1': Object.freeze({
    label: 'Basalt Columns',
    summary:
      "Giant's Causeway coastal basalt headlands, stepped columnar cliff shelves, dramatic coastal sea-stacks, and sheltered emerald coves.",
    supportsEnds: RIM_AND_CAPS,
  }),
  'bioluminescent-fjords-v1': Object.freeze({
    label: 'Bioluminescent Fjords',
    summary:
      'Steep-walled coastal fjords with deep luminous tidal channels, hanging-valley waterfall benches, sculpted sea-arch headlands, and snow-dusted high cirques.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'braided-delta-v1': Object.freeze({
    label: 'Braided Delta',
    summary:
      'Sweeping alluvial braided river-delta islands, sunlit shallow sand shoals, meandering oxbow lagoons, and gently rising outer bluffs.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'canyon-rift-v1': Object.freeze({
    label: 'Grand Terraced Red-Rock Canyons',
    summary:
      'High arid sandstone mesa plateaus carved by sinuous braided chasm rivers, stepped geological terrace benches, and rim escarpments.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'cloud-forest-v1': Object.freeze({
    label: 'Tepui Cloud Forest',
    summary:
      'Mount Roraima towering flat-topped emerald tepui tablelands dropping into misty jungle valleys, winding rivers, and waterfall plunge basins.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'coral-atoll-v1': Object.freeze({
    label: 'Coral Atolls',
    summary:
      'Sunlit shallow turquoise lagoon rings, curving white-sand barrier reef necklaces, and steep cobalt outer ocean trenches.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'desert-dunes-v1': Object.freeze({
    label: 'Desert Dunes',
    summary:
      'Wind-sculpted asymmetric barchan & star sand-dune ergs, carved sandstone yardang mesas, and sunken emerald desert oasis pools.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'glacial-icecap-v1': Object.freeze({
    label: 'Glacial Icecap',
    summary:
      'Sweeping polar ice-dome plateaus, dark-granite nunatak peaks, deep meltwater glacial outlet valleys, and fractured coastal ice-shelf bays.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'glacial-lagoons-v1': Object.freeze({
    label: 'Iceberg Glacial Lagoons',
    summary:
      'Jökulsárlón serrated alpine moraines and calving glacier headwalls emptying into proglacial lagoons framed by braided outwash plains and barrier spits.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'karst-towers-v1': Object.freeze({
    label: 'Karst Towers',
    summary:
      'Guilin-inspired limestone karst spire clusters with mossy crowns, winding emerald river channels, and sunken misty sinkholes.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'limestone-cenotes-v1': Object.freeze({
    label: 'Turquoise Cenote Karst',
    summary:
      'Sunlit Yucatán limestone plateau punctuated by deep circular turquoise water-filled sinkhole cenotes with scalloped rim benches and emerald jungle basins.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'mangrove-deltas-v1': Object.freeze({
    label: 'Tidal Mangrove Deltas',
    summary:
      'Braided estuarine river-delta islands, shallow tidal channels, warm silty sandbars, lush mangrove hummocks, and coastal backwater basins.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'mesa-buttes-v1': Object.freeze({
    label: 'Mesa Buttes',
    summary:
      'Monument-Valley stratified red-rock mesas, broad flat-topped sandstone buttes, winding dry arroyos, and emerald oasis basins.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'obsidian-steppes-v1': Object.freeze({
    label: 'Obsidian Basalt Steppes',
    summary:
      'Stepped columnar basalt plateaus, fractured obsidian scarps, windswept high mesas, and deep cold tectonic rift lakes sculpted for high-altitude flight.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'oneill-banded-v1': Object.freeze({
    label: "O'Neill Island Three (3 Land + 3 Window Bands)",
    summary:
      'Alternating land and transparent window strips with beveled retaining-wall cliffs and longitudinal glazing mullions.',
    supportsEnds: CAPS_ONLY,
  }),
  'oneill-habitat-v1': Object.freeze({
    label: "O'Neill Habitat (Continuous Land)",
    summary:
      'Pastoral closed-cylinder interior with scaled hills, central waterway, and terraced end-cap foothills.',
    supportsEnds: CAPS_ONLY,
  }),
  'redwood-calderas-v1': Object.freeze({
    label: 'Redwood Mist Calderas',
    summary:
      'Monumental ancient ringed caldera basins with lush sheltering mist-basin floors, stepped crater-rim amphitheaters, radial erosion gullies, and thermal-spring lakes.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'salt-flats-v1': Object.freeze({
    label: 'Salar Salt Flats',
    summary:
      'Salar de Uyuni vast mirror-flat crystalline mineral salt plains and shallow reflective turquoise brine pans encircled by highland cordillera ridges.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'sea-stacks-v1': Object.freeze({
    label: 'Sea-Stack Headland Coast',
    summary:
      'Dramatic Pacific-coast sculpted headlands, crescent sand coves, terraced coastal bluffs, and isolated towering offshore sea-stacks rising from turquoise bays.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'terraced-garden-v1': Object.freeze({
    label: 'Terraced Garden',
    summary:
      'Monumental stepped agricultural terraces, broad geometric irrigation canals, sunken orchard basins, and pastoral Builder parkland.',
    supportsEnds: RIM_AND_CAPS,
  }),
  'topopolis-v1': Object.freeze({
    label: "Topopolis (Heaven's River)",
    summary:
      'Very long closed cylinder with four meandering rivers along its length and mountain barriers at both ends.',
    supportsEnds: CAPS_ONLY,
  }),
  'volcanic-caldera-v1': Object.freeze({
    label: 'Volcanic Calderas',
    summary:
      'Collapsed obsidian-basalt caldera rings, sunken turquoise crater lakes, and terraced geothermal valley shelves.',
    supportsEnds: RIM_AND_CAPS,
  }),
});

function formatFallbackLabel(id: string): string {
  return id
    .replace(/-v\d+$/, '')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => (part[0] ? `${part[0].toUpperCase()}${part.slice(1)}` : ''))
    .join(' ');
}

function isWorldGeneratorValue(v: unknown): v is WorldGenerator {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const g = v as Partial<WorldGenerator>;
  return (
    typeof g.id === 'string' &&
    typeof g.heightAt === 'function' &&
    typeof g.materialAt === 'function' &&
    typeof g.sampleCoarse === 'function' &&
    typeof g.generateTile === 'function' &&
    typeof g.generateOverview === 'function' &&
    typeof g.groundFor === 'function'
  );
}

function extractGeneratorFromModule(
  mod: GeneratorModule,
  expectedId: string,
): WorldGenerator | null {
  for (const val of Object.values(mod)) {
    if (isWorldGeneratorValue(val) && val.id.toLowerCase() === expectedId) {
      return val;
    }
  }
  for (const val of Object.values(mod)) {
    if (isWorldGeneratorValue(val)) return val;
  }
  return null;
}

const pendingLoads = new Map<string, Promise<WorldGenerator>>();

/** True when `id` names the built-in default `'ring-v1'` or any built-in lazy generator. */
export function isBuiltinWorldGeneratorId(id: string): boolean {
  if (typeof id !== 'string') return false;
  const lower = id.trim().toLowerCase();
  if (lower.length === 0) return false;
  return lower === DEFAULT_WORLD_GENERATOR || LAZY_LOADERS.has(lower);
}

/**
 * True when `spec` requires a built-in non-default generator that is not yet registered in
 * `worldGeneratorStore`. O(1) synchronous check so bare-`/` `ring-v1` paths stay 100% synchronous.
 */
export function needsWorldGeneratorLoad(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): boolean {
  const id = resolveGeneratorIdForSpec(spec);
  if (!id) return false;
  const lower = id.toLowerCase();
  if (worldGeneratorStore.has(id) || worldGeneratorStore.has(lower)) return false;
  return LAZY_LOADERS.has(lower);
}

/**
 * Ensures the `WorldGenerator` for `id` is loaded and registered in `worldGeneratorStore`.
 * - `'ring-v1'`, empty, or already-registered ids resolve immediately without dynamic import.
 * - Built-in non-default ids dynamically load only that single generator chunk (deduplicated
 *   across concurrent callers; transient failures clear the pending entry so retries work).
 * - Unknown ids fall back cleanly to `ringV1Generator`.
 */
export function ensureWorldGenerator(id?: WorldGeneratorId | null): Promise<WorldGenerator> {
  if (typeof id !== 'string') return Promise.resolve(ringV1Generator);
  const key = id.trim();
  if (key.length === 0) return Promise.resolve(ringV1Generator);
  const lower = key.toLowerCase();
  if (lower === DEFAULT_WORLD_GENERATOR) return Promise.resolve(ringV1Generator);

  const existing = worldGeneratorStore.get(key) ?? worldGeneratorStore.get(lower);
  if (existing) return Promise.resolve(existing);

  const loader = LAZY_LOADERS.get(lower);
  if (!loader) return Promise.resolve(ringV1Generator);

  const inflight = pendingLoads.get(lower);
  if (inflight) return inflight;

  const task = loader()
    .then((mod) => {
      const gen = extractGeneratorFromModule(mod, lower);
      if (!gen) return ringV1Generator;
      registerWorldGenerator(gen);
      return gen;
    })
    .finally(() => {
      if (pendingLoads.get(lower) === task) {
        pendingLoads.delete(lower);
      }
    });

  pendingLoads.set(lower, task);
  return task;
}

/**
 * Ensures the `WorldGenerator` required by `spec` is loaded and registered in `worldGeneratorStore`.
 * Immediately returns `ringV1Generator` for canonical open rings with zero dynamic chunk fetch.
 */
export function ensureGeneratorForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): Promise<WorldGenerator> {
  const id = resolveGeneratorIdForSpec(spec);
  if (!id) return Promise.resolve(ringV1Generator);
  return ensureWorldGenerator(id);
}

/** Dynamically loads and registers every built-in non-default world generator in parallel. */
export async function loadAllWorldGenerators(): Promise<readonly WorldGenerator[]> {
  await Promise.all([...LAZY_LOADERS.keys()].map((id) => ensureWorldGenerator(id)));
  return listRegisteredWorldGenerators();
}

/**
 * Returns lightweight catalog metadata for every built-in generator (loaded or unloaded) plus
 * any custom runtime-registered generators in deterministic sorted id order, without bundling
 * the 26 non-default generator implementations.
 */
export function listWorldGeneratorMeta(): readonly WorldGeneratorMeta[] {
  const byId = new Map<string, WorldGeneratorMeta>();
  byId.set(ringV1Generator.id, {
    id: ringV1Generator.id,
    label: ringV1Generator.label,
    summary: ringV1Generator.summary,
    supportsEnds: ringV1Generator.supportsEnds,
  });

  for (const id of LAZY_LOADERS.keys()) {
    const live = worldGeneratorStore.get(id);
    if (live) {
      byId.set(live.id, {
        id: live.id,
        label: live.label,
        summary: live.summary,
        supportsEnds: live.supportsEnds,
      });
    } else if (Object.hasOwn(STATIC_META_BY_ID, id)) {
      const meta = STATIC_META_BY_ID[id];
      if (meta) {
        byId.set(id, {
          id: id as WorldGeneratorId,
          label: meta.label,
          summary: meta.summary,
          supportsEnds: meta.supportsEnds,
        });
      }
    } else {
      byId.set(id, {
        id: id as WorldGeneratorId,
        label: formatFallbackLabel(id),
        summary: 'Procedural world generator.',
        supportsEnds: RIM_AND_CAPS,
      });
    }
  }

  for (const gen of worldGeneratorStore.values()) {
    byId.set(gen.id, {
      id: gen.id,
      label: gen.label,
      summary: gen.summary,
      supportsEnds: gen.supportsEnds,
    });
  }

  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
