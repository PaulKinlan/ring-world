// The default-on lists are derived from the flag definitions (`defaults` on a page flag, the render-only entries in `default-flags.ts`, the scenery names). These tests pin the contract that derivation must keep, not the content of today's lists.
import { describe, expect, it } from 'vitest';
import { RENDER_PASS_FLAGS } from '../flag-hub/render-pass-flags.ts';
import { BARE_ROOT_LAZY_WORKER_FLAGS } from './bare-launchers.ts';
import {
  DEFAULT_FLAGS_BY_GROUP,
  DEFAULT_GROUP_POLICY,
  DEFAULT_GROUPS,
  defaultEntries,
  defaultFlagsByGroup,
  RENDER_ONLY_DEFAULTS,
} from './default-flags.ts';
import { allFlags, type FeatureFlag } from './flags.ts';
import { SCENERY_DEFAULT_FLAGS } from './scenery-defaults.ts';
import {
  DOCKED_TOOLS_DEFAULT_FLAGS,
  LIVING_RING_DEFAULT_FLAGS,
  LIVING_RING_UMBRELLA,
  M15_HIFI_VISUAL_FLAGS,
  resolveBareRootWorkerFlags,
  resolveSkeletonDefaultFlags,
  SCENERY_UMBRELLA,
  SKELETON_DEFAULT_FLAGS,
  WORLD_OBJECTS_DEFAULT_FLAGS,
} from './wire.ts';

const PAGE_FLAGS = new Map(allFlags().map((f) => [f.name, f]));
const PASS_FLAG_NAMES = new Set(RENDER_PASS_FLAGS.map(([, flag]) => flag));

function flag(name: string, defaults?: FeatureFlag['defaults']): FeatureFlag {
  return { name, task: 'test', turnsOn: 'nothing', ...(defaults ? { defaults } : {}) };
}

describe('default-on membership comes from the flag definitions', () => {
  it('every default-on name is a registered page flag or a render pass flag', () => {
    for (const group of DEFAULT_GROUPS) {
      for (const name of DEFAULT_FLAGS_BY_GROUP[group]) {
        expect(
          PAGE_FLAGS.has(name) || PASS_FLAG_NAMES.has(name),
          `${group}: "${name}" is neither a page flag file nor a render pass`,
        ).toBe(true);
      }
    }
  });

  it('no name is in two groups, and a group lists a name once', () => {
    const all = DEFAULT_GROUPS.flatMap((g) => DEFAULT_FLAGS_BY_GROUP[g]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('every page flag that declares a default group is in that group', () => {
    const declared = [...PAGE_FLAGS.values()].filter((f) => f.defaults !== undefined);
    expect(declared.length).toBeGreaterThan(0);
    for (const f of declared) {
      expect(DEFAULT_FLAGS_BY_GROUP[f.defaults?.group ?? 'core']).toContain(f.name);
    }
  });

  it('every page flag that declares a skeleton default group is found by the resolver', () => {
    const resolved = new Set(resolveSkeletonDefaultFlags(new Set()));
    for (const f of PAGE_FLAGS.values()) {
      if (f.defaults === undefined) continue;
      const inSkeleton = DEFAULT_GROUP_POLICY[f.defaults.group].inSkeletonDefaults;
      expect(resolved.has(f.name), `${f.name} (${f.defaults.group})`).toBe(inSkeleton);
    }
  });

  it('the ring of light reaches the render worker on a plain link, also on a low-quality start', () => {
    expect(resolveSkeletonDefaultFlags(new Set())).toContain('ring-pulse');
    expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: true })).toContain('ring-pulse');
  });

  it('a page flag that is on by default and has a render pass of its own name sends that name to the workers', () => {
    const pageOnly = [...PAGE_FLAGS.values()].filter(
      (f) =>
        f.defaultEnabled &&
        PASS_FLAG_NAMES.has(f.name) &&
        !f.defaults &&
        !f.bootWorkerFlags?.includes(f.name),
    );
    expect(pageOnly.map((f) => f.name)).toEqual([]);
  });

  it('the resolver returns every group on a plain start and nothing outside them', () => {
    const resolved = resolveSkeletonDefaultFlags(new Set());
    const expected = DEFAULT_GROUPS.filter(
      (g) => DEFAULT_GROUP_POLICY[g].inSkeletonDefaults,
    ).flatMap((g) => DEFAULT_FLAGS_BY_GROUP[g]);
    expect(resolved).toEqual(expected);
    expect(resolved).toEqual([...SKELETON_DEFAULT_FLAGS]);
  });

  it('the group constants are the derived groups', () => {
    expect(M15_HIFI_VISUAL_FLAGS).toEqual(DEFAULT_FLAGS_BY_GROUP['m15-hifi']);
    expect(LIVING_RING_DEFAULT_FLAGS).toEqual(DEFAULT_FLAGS_BY_GROUP['living-ring']);
    expect(WORLD_OBJECTS_DEFAULT_FLAGS).toEqual(DEFAULT_FLAGS_BY_GROUP['world-objects']);
    expect(DOCKED_TOOLS_DEFAULT_FLAGS).toEqual(DEFAULT_FLAGS_BY_GROUP['docked-tools']);
    expect(SCENERY_DEFAULT_FLAGS).toEqual(DEFAULT_FLAGS_BY_GROUP.scenery);
    expect(BARE_ROOT_LAZY_WORKER_FLAGS).toEqual(DEFAULT_FLAGS_BY_GROUP['bare-root-lazy']);
  });

  it('each group follows its policy when the page starts low, loses the stack or opts out', () => {
    const groups = DEFAULT_GROUPS.filter((g) => DEFAULT_GROUP_POLICY[g].inSkeletonDefaults);
    const on = (requested: string[], lowStart = false): Set<string> =>
      new Set(resolveSkeletonDefaultFlags(new Set(requested), { lowStart }));
    const low = on([], true);
    const noHifi = on(['no-render-hifi']);
    for (const g of groups) {
      const policy = DEFAULT_GROUP_POLICY[g];
      const names = DEFAULT_FLAGS_BY_GROUP[g];
      expect(names.every((n) => low.has(n)) !== policy.dropOnLowStart, `${g} low start`).toBe(true);
      expect(
        names.every((n) => noHifi.has(n)) !== policy.dropWhenHifiDisabled,
        `${g} no hifi`,
      ).toBe(true);
      if (policy.umbrella !== undefined) {
        const opted = on([`no-${policy.umbrella}`]);
        expect(
          names.some((n) => opted.has(n)),
          `${g} umbrella`,
        ).toBe(false);
      }
    }
    expect(DEFAULT_GROUP_POLICY['living-ring'].umbrella).toBe(LIVING_RING_UMBRELLA);
    expect(DEFAULT_GROUP_POLICY.scenery.umbrella).toBe(SCENERY_UMBRELLA);
  });

  it('a no-<name> token drops that one default and keeps the others', () => {
    for (const name of SKELETON_DEFAULT_FLAGS) {
      // `no-render-hifi` is the umbrella opt-out of the whole M1.5 stack, covered above.
      if (name === 'render-hifi') continue;
      const resolved = resolveSkeletonDefaultFlags(new Set([`no-${name}`]));
      expect(resolved).not.toContain(name);
      expect(resolved).toHaveLength(SKELETON_DEFAULT_FLAGS.length - 1);
    }
  });

  it('the bare-root lazy flags resolve as the group, less an opt-out', () => {
    expect(resolveBareRootWorkerFlags(new Set())).toEqual(DEFAULT_FLAGS_BY_GROUP['bare-root-lazy']);
    expect(resolveBareRootWorkerFlags(new Set(), false)).toEqual([]);
    expect(resolveBareRootWorkerFlags(new Set(['no-ui-onboarding-and-privacy']))).toEqual([]);
    const [first] = DEFAULT_FLAGS_BY_GROUP['bare-root-lazy'];
    expect(first).toBeDefined();
    expect(resolveBareRootWorkerFlags(new Set([`-${first}`]))).not.toContain(first);
  });
});

describe('the names with no page flag file', () => {
  it('each render-only entry is a render pass flag with no page flag file', () => {
    for (const e of RENDER_ONLY_DEFAULTS) {
      expect(PASS_FLAG_NAMES.has(e.name), `${e.name} is not a render pass flag`).toBe(true);
      expect(
        PAGE_FLAGS.has(e.name),
        `${e.name} has a page flag file: declare its group there and delete this entry`,
      ).toBe(false);
    }
  });

  it('each scenery name is a render pass flag with no page flag file', () => {
    for (const name of SCENERY_DEFAULT_FLAGS) {
      expect(PASS_FLAG_NAMES.has(name), `${name} is not a render pass flag`).toBe(true);
      expect(PAGE_FLAGS.has(name), `${name} has a page flag file`).toBe(false);
    }
  });
});

describe('deriving the lists', () => {
  it('orders a group by `order` across page flags and render-only entries', () => {
    const entries = defaultEntries(
      [flag('b', { group: 'core', order: 3 }), flag('a', { group: 'core', order: 1 })],
      [{ name: 'c', group: 'core', order: 2 }],
      ['s2', 's1'],
    );
    const by = defaultFlagsByGroup(entries);
    expect(by.core).toEqual(['a', 'c', 'b']);
    expect(by.scenery).toEqual(['s2', 's1']);
  });

  it('throws on a name in two groups', () => {
    const entries = defaultEntries(
      [flag('x', { group: 'core', order: 0 })],
      [{ name: 'x', group: 'm15-hifi', order: 0 }],
      [],
    );
    expect(() => defaultFlagsByGroup(entries)).toThrow(/"x" is listed in both/);
  });

  it('throws on two names sharing an order in a group', () => {
    const entries = defaultEntries(
      [flag('x', { group: 'core', order: 0 }), flag('y', { group: 'core', order: 0 })],
      [],
      [],
    );
    expect(() => defaultFlagsByGroup(entries)).toThrow(/share order 0 in "core"/);
  });
});
