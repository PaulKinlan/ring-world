// The default-on flag lists, derived from the flag definitions. A page flag file says in its own `defaults` field which group it belongs to and where it sits in it (`flags.ts`); this module reads those through `virtual:arcward-flag-manifest` and adds the names that have no page file. `wire.ts` resolves them for a page start.
import { DEFAULT_FLAG_ENTRIES } from 'virtual:arcward-flag-manifest';
import type { DefaultGroup, FlagDefaults } from './flag-helpers.ts';
import { SCENERY_DEFAULT_FLAGS } from './scenery-defaults.ts';

/** Structural minimal descriptor accepted by `defaultEntries`. */
export interface FlagDefaultSource {
  readonly name: string;
  readonly defaults?: FlagDefaults;
}

/** The umbrella opt-out for the `scenery` group: `?flags=no-scenery`. */
export const SCENERY_UMBRELLA = 'scenery';

/** The umbrella opt-out for the `living-ring` group: `?flags=no-living-ring`. */
export const LIVING_RING_UMBRELLA = 'living-ring';

/** The umbrella flag & opt-out for `/w/` shared worlds: `?flags=no-shared-worlds`. */
export const SHARED_WORLDS_UMBRELLA = 'shared-worlds';

/**
 * What a group does to the names in it when a default list is resolved. `umbrella` is the `no-<umbrella>` token that drops the whole group, `dropOnLowStart` leaves it out when the page starts on low quality (`low-start.ts`), `dropWhenHifiDisabled` leaves it out under `?flags=no-render-hifi` (the stack it draws on top of goes). `inSkeletonDefaults` is false for a group that is not part of the game page's default list (the bare-root lazy worker flags have their own resolver).
 */
export interface DefaultGroupPolicy {
  readonly umbrella?: string;
  readonly dropOnLowStart: boolean;
  readonly dropWhenHifiDisabled: boolean;
  readonly inSkeletonDefaults: boolean;
}

/**
 * The groups in the order `SKELETON_DEFAULT_FLAGS` lists them. A `Record` so a new `DefaultGroup` fails to compile until it says what it does. The decision records behind each group are on the constants in `wire.ts`.
 */
export const DEFAULT_GROUP_POLICY: Readonly<Record<DefaultGroup, DefaultGroupPolicy>> = {
  'baseline-render': {
    dropOnLowStart: false,
    dropWhenHifiDisabled: false,
    inSkeletonDefaults: true,
  },
  'm15-hifi': { dropOnLowStart: false, dropWhenHifiDisabled: true, inSkeletonDefaults: true },
  core: { dropOnLowStart: false, dropWhenHifiDisabled: false, inSkeletonDefaults: true },
  'living-ring': {
    umbrella: LIVING_RING_UMBRELLA,
    dropOnLowStart: true,
    dropWhenHifiDisabled: true,
    inSkeletonDefaults: true,
  },
  'world-objects': { dropOnLowStart: true, dropWhenHifiDisabled: false, inSkeletonDefaults: true },
  // Holds `a11y-settings`, which applies the saved accessibility settings: never drop it (#7566).
  'docked-tools': { dropOnLowStart: false, dropWhenHifiDisabled: false, inSkeletonDefaults: true },
  scenery: {
    umbrella: SCENERY_UMBRELLA,
    dropOnLowStart: true,
    dropWhenHifiDisabled: true,
    inSkeletonDefaults: true,
  },
  'bare-root-lazy': {
    dropOnLowStart: false,
    dropWhenHifiDisabled: false,
    inSkeletonDefaults: false,
  },
};

/** The group names in `DEFAULT_GROUP_POLICY`'s order. */
export const DEFAULT_GROUPS = Object.keys(DEFAULT_GROUP_POLICY) as readonly DefaultGroup[];

/** A default-on name that has no page flag file, so it cannot carry its own `defaults`. */
export interface DefaultEntry {
  readonly name: string;
  readonly group: DefaultGroup;
  readonly order: number;
}

/**
 * The default-on names that are render passes with no page flag file, so there is no file in `apps/web` to hold their group. Each is a render pass flag (`PASS_METADATA` in `@arcward/render`) that the workers read; `default-flags.test.ts` fails if one gains a page flag file (it then moves there), loses its pass, or collides with another entry. `order` sits on the same scale as the page flags of the group, so the two interleave as the group always listed them.
 *
 * The scenery group is not here: its names live in `scenery-defaults.ts`, which the render worker also imports and so cannot depend on this app's flag files.
 */
export const RENDER_ONLY_DEFAULTS: readonly DefaultEntry[] = [
  { name: 'render-sky', group: 'baseline-render', order: 0 },
  { name: 'render-atmosphere', group: 'baseline-render', order: 1 },
  { name: 'render-terrain', group: 'baseline-render', order: 2 },
  { name: 'surfaces', group: 'm15-hifi', order: 2 },
  { name: 'render-shadows', group: 'm15-hifi', order: 3 },
  { name: 'render-water', group: 'm15-hifi', order: 4 },
  { name: 'render-reflections', group: 'm15-hifi', order: 5 },
  { name: 'render-trees', group: 'm15-hifi', order: 6 },
  { name: 'render-ground-cover', group: 'm15-hifi', order: 7 },
  { name: 'render-clouds', group: 'm15-hifi', order: 8 },
  { name: 'render-ambient', group: 'm15-hifi', order: 9 },
  { name: 'render-waterfalls', group: 'm15-hifi', order: 11 },
  { name: 'overview-skirt', group: 'm15-hifi', order: 12 },
  { name: 'taa', group: 'm15-hifi', order: 14 },
  { name: 'render-post', group: 'm15-hifi', order: 15 },
];

/** Every default-on entry: the page flags' `defaults`, the render-only names and the scenery names. */
export function defaultEntries(
  flags: readonly FlagDefaultSource[],
  renderOnly: readonly DefaultEntry[] = RENDER_ONLY_DEFAULTS,
  scenery: readonly string[] = SCENERY_DEFAULT_FLAGS,
): readonly DefaultEntry[] {
  const entries: DefaultEntry[] = [...renderOnly];
  for (const f of flags) {
    if (f.defaults) entries.push({ name: f.name, ...f.defaults });
  }
  scenery.forEach((name, order) => {
    entries.push({ name, group: 'scenery', order });
  });
  return entries;
}

/**
 * The names of each group in `order`. Throws on a name listed twice (in two groups, or as a page flag and a render-only entry) and on two names with one `order` in a group, so a mistake fails the tests that load this module.
 */
export function defaultFlagsByGroup(
  entries: readonly DefaultEntry[],
): Readonly<Record<DefaultGroup, readonly string[]>> {
  const out = Object.fromEntries(DEFAULT_GROUPS.map((g) => [g, [] as DefaultEntry[]])) as Record<
    DefaultGroup,
    DefaultEntry[]
  >;
  const seen = new Map<string, DefaultGroup>();
  for (const e of entries) {
    const other = seen.get(e.name);
    if (other !== undefined) {
      throw new TypeError(`default flag "${e.name}" is listed in both "${other}" and "${e.group}"`);
    }
    seen.set(e.name, e.group);
    out[e.group].push(e);
  }
  const names = {} as Record<DefaultGroup, readonly string[]>;
  for (const group of DEFAULT_GROUPS) {
    const sorted = out[group].sort((a, b) => a.order - b.order);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (prev !== undefined && cur !== undefined && prev.order === cur.order) {
        throw new TypeError(
          `default flags "${prev.name}" and "${cur.name}" share order ${cur.order} in "${group}"`,
        );
      }
    }
    names[group] = sorted.map((e) => e.name);
  }
  return names;
}

/** The default-on names of each group, derived once from the flag files. */
export const DEFAULT_FLAGS_BY_GROUP: Readonly<Record<DefaultGroup, readonly string[]>> =
  defaultFlagsByGroup(defaultEntries(DEFAULT_FLAG_ENTRIES));
