// Lazy sim system discovery for the production Sim Worker (#4765):
// Keeps the 8 always-wired core systems synchronous so zero-optional-flag worker startup has
// zero async delay, while splitting the 15 flag-gated optional sim systems behind non-eager
// `import.meta.glob` chunks so dormant systems never bundle into the Sim Worker entry.
//
// Strict 1:1 disjoint partition parity against every on-disk `src/*/system.ts` is enforced by
// `packages/sim/src/core/systems-lazy.test.ts`.
import { CORE_SYSTEM_IDS, discoverCoreSystems, sortSystems } from './systems-core.ts';
import type { System, World } from './types.ts';

export { CORE_SYSTEM_IDS, discoverCoreSystems, sortSystems };

interface DroppedPackViewMarkerPos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export type DroppedPackViewAttachHook = (
  world: World,
  msg: { droppedPack?: { pos: DroppedPackViewMarkerPos } },
) => void;

interface SystemModule {
  system?: System;
  attachDroppedPackViewMarker?: DroppedPackViewAttachHook;
}

export interface SystemMeta {
  /** Flag that activates this system in `world.flags`. */
  readonly flag: string;
  /** A second flag that also activates it. */
  readonly alsoFlag?: string;
}

export interface LazySystemEntry {
  /** Folder name under `packages/sim/src/`. */
  readonly id: string;
  /** Static flag gate metadata, or `undefined` for an unlisted fallback system. */
  readonly meta?: SystemMeta;
  /** Dynamically imports this system's `src/<id>/system.ts` chunk. */
  readonly load: () => Promise<SystemModule>;
}

/**
 * Static flag-gating metadata for every opt-in `src/<id>/system.ts` in `@arcward/sim`.
 * Kept in strict disjoint 1:1 parity with on-disk systems by `systems-lazy.test.ts`.
 */
export const LAZY_SYSTEM_METADATA: Readonly<Record<string, SystemMeta>> = {
  artifacts: { flag: 'physical-artifacts' },
  atlas: { flag: 'sim-atlas', alsoFlag: 'atlas-reach' },
  building: { flag: 'building' },
  cairns: { flag: 'signal-cairns' },
  'echo-stones': { flag: 'echo-stones' },
  ecology: { flag: 'ecology' },
  fauna: { flag: 'fauna' },
  gear: { flag: 'survival' },
  inventory: { flag: 'survival' },
  journal: { flag: 'field-journal' },
  markings: { flag: 'world-markings' },
  'pump-basin': { flag: 'pump-basin' },
  sidekick: { flag: 'sidekick' },
  survival: { flag: 'survival' },
  'survival-death': { flag: 'survival' },
  'system-space': { flag: 'system-space' },
  thermals: { flag: 'ring-thermals' },
  'topopolis-sim': { flag: 'topopolis-sim' },
  transit: { flag: 'transit' },
  'weather-terminator': { flag: 'terminator-weather' },
};

/**
 * Default-on bare `/` lazy sim system ids bundled into `./default-lazy-systems.ts` so bare `/`
 * fetches 1 chunk instead of 5 staggered per-system chunks (`#5607`), while keeping all 10 opt-in
 * systems split on demand.
 */
export const DEFAULT_BOOT_LAZY_SYSTEM_IDS: readonly string[] = [
  'building',
  'echo-stones',
  'ecology',
  'fauna',
  'markings',
];

let defaultLazySystemsPromise: Promise<typeof import('./default-lazy-systems.ts')> | null = null;

function loadDefaultLazySystemsBundle(): Promise<typeof import('./default-lazy-systems.ts')> {
  defaultLazySystemsPromise ??= import('./default-lazy-systems.ts');
  return defaultLazySystemsPromise;
}

// Negative globs exclude the 7 statically imported core systems and the 5 bundled default-on
// lazy systems so Vite emits zero `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings and zero facade chunks
// while still auto-discovering any opt-in or future system folder.
const OPT_IN_SYSTEM_LOADERS: Readonly<Record<string, () => Promise<SystemModule>>> =
  import.meta.glob<SystemModule>([
    '../*/system.ts',
    '!../clock/system.ts',
    '!../craft/system.ts',
    '!../digging/system.ts',
    '!../fly/system.ts',
    '!../player/system.ts',
    '!../survey/system.ts',
    '!../water/system.ts',
    '!../building/system.ts',
    '!../echo-stones/system.ts',
    '!../ecology/system.ts',
    '!../fauna/system.ts',
    '!../markings/system.ts',
  ]);

const LAZY_SYSTEM_LOADERS: Readonly<Record<string, () => Promise<SystemModule>>> = {
  ...OPT_IN_SYSTEM_LOADERS,
  ...Object.fromEntries(
    DEFAULT_BOOT_LAZY_SYSTEM_IDS.map((id) => [
      `../${id}/system.ts`,
      async (): Promise<SystemModule> => {
        const { DEFAULT_LAZY_SYSTEM_MODULES } = await loadDefaultLazySystemsBundle();
        const mod = DEFAULT_LAZY_SYSTEM_MODULES[id];
        if (!mod) throw new Error(`missing default lazy sim system module "${id}"`);
        return mod;
      },
    ]),
  ),
};

/**
 * Returns sorted lightweight lazy descriptors for all opt-in `src/<id>/system.ts` modules
 * without importing any dormant system code.
 */
export function discoverLazySystems(
  loaders: Readonly<Record<string, () => Promise<SystemModule>>> = LAZY_SYSTEM_LOADERS,
  metadata: Readonly<Record<string, SystemMeta>> = LAZY_SYSTEM_METADATA,
): LazySystemEntry[] {
  if (!loaders || typeof loaders !== 'object' || Array.isArray(loaders)) return [];
  return Object.keys(loaders)
    .sort()
    .map((path) => {
      const id = path.split('/')[1] ?? path;
      const load = loaders[path] as () => Promise<SystemModule>;
      const meta = Object.hasOwn(metadata, id) ? metadata[id] : undefined;
      return meta !== undefined ? { id, meta, load } : { id, load };
    });
}

/**
 * Filters lazy sim system descriptors to those enabled by `flags`. Entries without static `meta`
 * remain candidates so newly added `src/<id>/system.ts` files still load safely until registered.
 */
export function enabledLazySystems(
  entries: readonly LazySystemEntry[],
  flags: ReadonlySet<string>,
): LazySystemEntry[] {
  return entries.filter(
    ({ meta }) =>
      meta === undefined ||
      flags.has(meta.flag) ||
      (meta.alsoFlag !== undefined && flags.has(meta.alsoFlag)),
  );
}

/**
 * Loads only the lazy systems enabled by `flags` in parallel and merges them with the core
 * systems in deterministic `(order, name)` execution order.
 */
export async function loadEnabledSystems(
  flags: ReadonlySet<string>,
  lazyEntries: readonly LazySystemEntry[] = discoverLazySystems(),
  coreSystems: readonly System[] = discoverCoreSystems(),
): Promise<System[]> {
  const candidates = enabledLazySystems(lazyEntries, flags);
  if (candidates.length === 0) return sortSystems(coreSystems);
  const loaded = await Promise.all(
    candidates.map(async (entry) => {
      const mod = await entry.load();
      if (!mod?.system || typeof mod.system !== 'object') {
        throw new Error(`sim system "${entry.id}" does not export \`system\``);
      }
      return mod.system;
    }),
  );
  return sortSystems([...coreSystems, ...loaded]);
}
