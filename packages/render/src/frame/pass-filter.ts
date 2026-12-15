// Zero-glob pass metadata types and flag filtering shared by `passes.ts`, `passes-lazy.ts`,
// `renderer.ts`, and per-pass tests so tests and the render worker do not eagerly pull all
// `src/*/pass.ts` modules via `import.meta.glob`.
import type { RenderPassFactory, RingSpec } from '@arcward/core';

/**
 * Pass flags auto-activated in core when `isClosedCylinderRing(ring)` is true unless opted out
 * via `?flags=no-<flag>` or `?flags=-<flag>` (#2219). Open `ends === 'rim'` rings never create
 * or execute these passes.
 */
export const CLOSED_CYLINDER_AUTO_FLAGS: readonly string[] = [
  'endcap-veil',
  'oneill-mirror-glint',
  'axial-beams',
  'cylinder-cityglow',
  'habitat-lights',
];

const CLOSED_CYLINDER_AUTO_FLAG_SET: ReadonlySet<string> = new Set(CLOSED_CYLINDER_AUTO_FLAGS);

/** True when `ring` describes a closed cylinder (`ends === 'caps'` or Option B `bands > 1`). */
export function isClosedCylinderRing(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): boolean {
  return (
    ring?.ends === 'caps' ||
    (typeof ring?.bands === 'number' && Number.isFinite(ring.bands) && ring.bands > 1)
  );
}

function isFlagDisabled(flags: ReadonlySet<string>, flagName: string): boolean {
  return flags.has(`no-${flagName}`) || flags.has(`-${flagName}`);
}

/** Legacy consolidated pass flags mapped cleanly to their canonical Flag Hub pass flag (#6468, #6486, #6535, #6584, #6626, #6650, #6672, #6702, #6721). */
export const PASS_FLAG_ALIASES: Readonly<Record<string, string | readonly string[]>> = {
  'cloud-glories': ['cloud-glory', 'fog-bow'],
  'cloud-lightning': 'upper-sprites',
  'galactic-band': ['galactic-rift', 'zodiacal-band', 'gegenschein'],
  'halo-sundogs': [
    'ice-halo',
    'parhelic-circle',
    'tangent-halo',
    'circumzenithal-arc',
    'sun-pillars',
  ],
  'lenticular-caps': 'banner-clouds',
  'meteor-shower': 'rim-meteors',
  'noctilucent-clouds': ['noctilucent', 'nacreous-clouds', 'airglow-limb'],
  'render-clouds': 'cirrus-wisps',
  'sea-phosphor': 'shore-glow',
  'sky-rainbow': ['gorge-spraybows', 'lunar-moonbow'],
  'sky-trails': 'wingtip-trails',
  'solar-corona': 'eclipse-corona',
  'subsun-glitter': 'subsun-glint',
  'sun-shafts': 'anticrepuscular-rays',
  'valley-mist': 'valley-inversion',
};

// URL pins influence scoring, not the eager boot set. The renderer admits these
// flags only as the post-first-view director requests their chunks.
export const MANAGED_MICRO_ECOLOGY_IDS = [
  'kelp-forest',
  'reef-shoals',
  'meadow-fireflies',
  'meadow-butterflies',
  'river-dragonflies',
  'canyon-swifts',
  'sky-flocks',
  'thermal-eagles',
  'micro-life',
] as const;

export interface PassMeta {
  /** The pass runs only when this flag is set. */
  readonly flag?: string;
  /** Optional flags that suppress this pass when active (e.g. `atmo-hifi` supersedes M1 sky/atmosphere). */
  readonly supersededBy?: readonly string[];
}

export interface PassModule extends PassMeta {
  default: RenderPassFactory;
}

export interface PassEntry {
  /** Folder name, for errors before the pass has a name. */
  id: string;
  module: PassModule;
}

export interface LazyPassEntry {
  /** Folder name, for errors before the pass has a name. */
  readonly id: string;
  /** Static flag/supersession metadata, or `undefined` when unlisted (falls back to lazy probe). */
  readonly meta?: PassMeta;
  /** Dynamically imports this pass's `src/<id>/pass.ts` chunk. */
  readonly load: () => Promise<PassModule>;
}

/** True when a pass described by `meta` should run for `(flags, ring)`. */
export function isPassEnabled(
  meta: PassMeta,
  flags: ReadonlySet<string>,
  ring?: Pick<RingSpec, 'ends' | 'bands'> | null,
): boolean {
  if (meta.supersededBy?.some((f) => flags.has(f))) return false;
  const flagName = meta.flag;
  if (flagName === undefined || flags.has(flagName)) return true;
  const legacyEntry = Object.hasOwn(PASS_FLAG_ALIASES, flagName)
    ? PASS_FLAG_ALIASES[flagName]
    : undefined;
  const legacyAliases: readonly string[] =
    legacyEntry === undefined ? [] : typeof legacyEntry === 'string' ? [legacyEntry] : legacyEntry;
  if (
    legacyAliases.length > 0 &&
    !isFlagDisabled(flags, flagName) &&
    legacyAliases.some((alias) => flags.has(alias) && !isFlagDisabled(flags, alias))
  ) {
    return true;
  }
  return (
    isClosedCylinderRing(ring) &&
    CLOSED_CYLINDER_AUTO_FLAG_SET.has(flagName) &&
    !isFlagDisabled(flags, flagName)
  );
}

/**
 * The entries that should run with these flags (plus closed-cylinder passes when `ring` closes
 * its ends or enables Option B strips, unless explicitly opted out via `no-<flag>` / `-<flag>`).
 */
export function enabledPasses(
  entries: readonly PassEntry[],
  flags: ReadonlySet<string>,
  ring?: Pick<RingSpec, 'ends' | 'bands'> | null,
): PassEntry[] {
  return entries.filter((e) => isPassEnabled(e.module, flags, ring));
}

/**
 * Filters lazy pass descriptors without importing dormant pass chunks. Entries without static
 * `meta` remain candidates so newly added `src/<feature>/pass.ts` passes still work gracefully
 * before their metadata entry is registered (caught by `passes-lazy.test.ts`).
 */
export function enabledLazyPasses(
  entries: readonly LazyPassEntry[],
  flags: ReadonlySet<string>,
  ring?: Pick<RingSpec, 'ends' | 'bands'> | null,
): LazyPassEntry[] {
  return entries.filter((e) => e.meta === undefined || isPassEnabled(e.meta, flags, ring));
}
