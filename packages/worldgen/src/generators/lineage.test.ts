import { describe, expect, it } from 'vitest';
import {
  GENERATOR_PARENTS,
  generatorLineage,
  generatorParent,
  hasByLineage,
  inheritEntry,
  lineageKeys,
  lineageValues,
  resolveByLineage,
} from './lineage.ts';
import { getWorldGenerator } from './registry.ts';

const parents = Object.freeze({ 'child-v1': 'root-v1', 'grandchild-v1': 'child-v1' });

describe('generator lineage', () => {
  it('walks a lineage nearest first, is prototype-safe and stops on a cycle', () => {
    expect(generatorParent('child-v1', parents)).toBe('root-v1');
    expect(generatorParent('root-v1', parents)).toBeUndefined();
    expect(generatorParent('toString', parents)).toBeUndefined();
    expect(generatorLineage('grandchild-v1', parents)).toEqual([
      'grandchild-v1',
      'child-v1',
      'root-v1',
    ]);
    expect(generatorLineage('a', { a: 'b', b: 'a' })).toEqual(['a', 'b']);
  });

  it('names only registered generators in the shipped lineage', () => {
    for (const [child, parent] of Object.entries(GENERATOR_PARENTS)) {
      expect(getWorldGenerator(child), child).toBeDefined();
      expect(getWorldGenerator(parent), parent).toBeDefined();
    }
  });

  it('resolves a derived generator to its nearest ancestor entry re-tagged, keeping its own entry', () => {
    const own = Object.freeze({ generatorId: 'child-v1', scale: 5 });
    const rootOnly = Object.freeze({
      'root-v1': Object.freeze({ generatorId: 'root-v1', scale: 2 }),
    });
    const withOwn = Object.freeze({ 'root-v1': rootOnly['root-v1'], 'child-v1': own });
    expect(resolveByLineage(withOwn, 'child-v1', 'generatorId', parents)).toBe(own);
    const inherited = resolveByLineage(rootOnly, 'grandchild-v1', 'generatorId', parents);
    expect(inherited).toEqual({ generatorId: 'grandchild-v1', scale: 2 });
    expect(resolveByLineage(rootOnly, 'grandchild-v1', 'generatorId', parents)).toBe(inherited);
    expect(resolveByLineage(rootOnly, 'other-v1', 'generatorId', parents)).toBeUndefined();
    expect(hasByLineage(rootOnly, 'grandchild-v1', parents)).toBe(true);
    expect(hasByLineage(rootOnly, 'other-v1', parents)).toBe(false);
  });

  it('lists derived generators beside the map keys, each with its inherited entry', () => {
    const rootOnly = Object.freeze({ 'root-v1': Object.freeze({ generatorId: 'root-v1' }) });
    expect(lineageKeys(rootOnly, parents).sort()).toEqual(['child-v1', 'grandchild-v1', 'root-v1']);
    expect(
      lineageValues(rootOnly, 'generatorId', parents)
        .map((e) => e.generatorId)
        .sort(),
    ).toEqual(['child-v1', 'grandchild-v1', 'root-v1']);
    expect(lineageKeys(rootOnly)).toEqual(['root-v1']);
  });

  it('writes a derived entry as a frozen delta over its parent, tracking later parent changes', () => {
    const parent = { id: 'root-v1', name: 'Root', tags: ['a'] };
    const child = inheritEntry(parent, { id: 'child-v1', name: 'Child' });
    expect(child).toEqual({ id: 'child-v1', name: 'Child', tags: ['a'] });
    expect(child.tags).toBe(parent.tags);
    expect(Object.isFrozen(child)).toBe(true);
    expect(parent.id).toBe('root-v1');
  });
});
