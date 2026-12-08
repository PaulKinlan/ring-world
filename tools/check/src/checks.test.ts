import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDeterminism } from './determinism.ts';
import { checkImports } from './imports.ts';
import { checkLayers } from './layers.ts';
import { formatBoard, readTasks } from './tasks.ts';
import { readWorkspace } from './workspace.ts';

const fx = (name: string) => resolve(import.meta.dirname, '../fixtures', name);
const repo = resolve(import.meta.dirname, '../../..');

describe('layers', () => {
  it('passes a well-formed workspace', () => {
    expect(checkLayers(readWorkspace(fx('good')))).toEqual([]);
  });
  it('rejects upward and same-layer dependencies and a missing layer', () => {
    const errors = checkLayers(readWorkspace(fx('bad-layer')));
    expect(
      errors.some((e) => e.includes('@arcward/core (layer 0) may not depend on @arcward/rng')),
    ).toBe(true);
    expect(
      errors.some((e) =>
        e.includes('@arcward/same (layer 1) may not depend on @arcward/rng (layer 1)'),
      ),
    ).toBe(true);
    expect(errors.some((e) => e.includes('@arcward/noise: missing "arcward"'))).toBe(true);
  });
});

describe('imports', () => {
  it('passes a well-formed workspace', () => {
    expect(checkImports(fx('good'), readWorkspace(fx('good')))).toEqual([]);
  });
  it('rejects deep imports, escaping relative imports and undeclared packages', () => {
    const errors = checkImports(fx('bad-imports'), readWorkspace(fx('bad-imports')));
    expect(errors.some((e) => e.includes("deep import '@arcward/core/src/thing.ts'"))).toBe(true);
    expect(errors.some((e) => e.includes('leaves the package'))).toBe(true);
    expect(
      errors.some((e) => e.includes('imports @arcward/core but @arcward/noise does not list it')),
    ).toBe(true);
  });
});

describe('determinism', () => {
  it('passes a package that uses only exact operations', () => {
    expect(checkDeterminism(fx('good'), ['packages/rng'])).toEqual([]);
  });
  it('rejects Math.sin, **, Math.random and Date.now, but not comments or tests', () => {
    const errors = checkDeterminism(fx('bad-determinism'), ['packages/noise']);
    expect(errors).toHaveLength(4);
    expect(errors.map((e) => e.split("'")[1])).toEqual([
      'Math.sin',
      '2 ** 3',
      'Math.random',
      'Date.now',
    ]);
  });
});

describe('task files', () => {
  it('passes well-formed task files and prints a board', () => {
    const { tasks, errors } = readTasks(fx('good-tasks'));
    expect(errors).toEqual([]);
    expect(tasks.map((t) => t.id)).toEqual(['a', 'b']);
    const board = formatBoard(tasks, new Set(['a']));
    expect(board).toContain('done  a [S] *');
    expect(board).toContain('ready b [M]');
  });
  it('rejects bad YAML, wrong ids, unknown deps, status fields and cycles', () => {
    const { errors } = readTasks(fx('bad-tasks'));
    const has = (s: string) => errors.some((e) => e.includes(s));
    expect(has('a.md: front matter is not valid YAML')).toBe(true);
    expect(has("id 'wrong' must match the file name 'b'")).toBe(true);
    expect(has("depends on unknown task 'nope'")).toBe(true);
    expect(has('size must be S, M or L')).toBe(true);
    expect(has('no status field')).toBe(true);
    expect(has("missing section '## Goal'")).toBe(true);
    expect(has('dependency cycle')).toBe(true);
  });
  it('accepts the real task files in this repository', () => {
    expect(readTasks(repo).errors).toEqual([]);
  });
});
