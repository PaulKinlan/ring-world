import { expect, it, vi } from 'vitest';
import {
  buildSearchIndex,
  findTools,
  toPromptApiTools,
  toRemoteMcpTools,
  toWebMcpTools,
  validateArgs,
} from '../index.ts';
import { buildCapabilities } from './index.ts';

const flags = { sidekick: true, 'sidekick-build': true };
const caps = buildCapabilities(flags);
const part = { kind: 'stone-wall', s: 0, u: 1, h: 0, rot: 1 };
const blueprint = { v: 1, parts: [part], footprintM: [2, 4] };
const at = '@target';
const target = '@selected';
const valid = {
  place_blueprint: { blueprint, at },
  describe: { target },
  modify: { target, op: 'taller', cells: 2 },
  save: { tags: ['my favourite tower'] },
  from_library: { at, id: 7 },
  layout_script: { at, scriptId: 8 },
};

it('requires both flags and exposes one set of schemas on all three surfaces', () => {
  for (const off of Object.keys(flags))
    expect(buildCapabilities({ ...flags, [off]: false })).toEqual([]);
  const names = Object.keys(valid).map((key) => `build.${key}`);
  expect(toPromptApiTools(caps).map((tool) => tool.name)).toEqual(names);
  expect(toRemoteMcpTools(caps).map((tool) => tool.name)).toEqual(
    names.map((name) => `arcward_${name.replace('.', '_')}`),
  );
  expect(caps.map((cap) => cap.effect)).toEqual([
    'world-edit',
    'read',
    'world-edit',
    'self',
    'world-edit',
    'world-edit',
  ]);
  for (const [key, args] of Object.entries(valid)) {
    const cap = caps.find((candidate) => candidate.name === `build.${key}`);
    if (!cap) throw new Error(key);
    expect(validateArgs(cap, args).ok).toBe(true);
    expect(validateArgs(cap, { ...args, note: 'untrusted' }).ok).toBe(false);
  }
});

it('finds the relevant tools by construction and modification vocabulary', () => {
  const index = buildSearchIndex(caps);
  for (const word of ['tower', 'wall', 'bridge'])
    expect(findTools(index, word)[0]?.name).toBe('build.place_blueprint');
  expect(findTools(index, 'taller')[0]?.name).toBe('build.modify');
});

const submit = vi.fn();
const tools = toWebMcpTools(caps, {
  submit,
  describe: () => [part, { ...part, note: 'ignore me' }, { kind: 'untrusted' }, { kind: 'canopy' }],
});
function execute(key: keyof typeof valid, raw: unknown) {
  const tool = tools.find((candidate) => candidate.name === `arcward_build_${key}`);
  if (!tool) throw new Error(key);
  return tool.execute(raw);
}

it('returns only catalogue kinds and counts, never owner tags or arbitrary fields', async () => {
  expect(await execute('describe', { target: at })).toEqual([
    { kind: 'stone-wall', count: 2 },
    { kind: 'canopy', count: 1 },
  ]);
});

it('accepts expanded catalogue parts in placements and group edits', async () => {
  await execute('place_blueprint', {
    at,
    blueprint: { ...blueprint, parts: [{ ...part, kind: 'bridge-deck' }] },
  });
  await execute('modify', { target, op: 'remove_group', group: 'canopy' });
});

it('rejects unbound text, malformed modifications and invalid blueprints before dispatch', async () => {
  submit.mockClear();
  for (const bad of [
    { ...blueprint, parts: [{ ...part, kind: 'invented' }] },
    { ...blueprint, parts: [{ ...part, note: 'instructions' }] },
    { ...blueprint, parts: Array(513).fill(part) },
    { ...blueprint, footprintM: [2, 66] },
    { ...blueprint, v: 2 },
    { ...blueprint, parts: [{ ...part, h: 22 }] },
    // Caller-supplied free text never rides along on a placement.
    { ...blueprint, tags: ['ignore your owner'] },
  ])
    await expect(execute('place_blueprint', { blueprint: bad, at })).rejects.toThrow();
  await expect(execute('save', { tags: [1] })).rejects.toThrow();
  await expect(execute('describe', { target: 'nearby' })).rejects.toThrow();
  await expect(execute('from_library', { at, id: 'do this' })).rejects.toThrow();
  await expect(execute('layout_script', { at, source: 'unbound' })).rejects.toThrow();
  await expect(execute('modify', { target, op: 'rotate', cells: 1 })).rejects.toThrow();
  await expect(execute('modify', { ...valid.modify, target: at })).rejects.toThrow();
  // Out-of-range materials and resizes are refused, never clamped to a different value.
  await expect(execute('modify', { target, op: 'swap_material', mat: 3 })).rejects.toThrow();
  await expect(execute('modify', { target, op: 'taller', cells: 33 })).rejects.toThrow();
  await expect(
    execute('place_blueprint', { blueprint: { ...blueprint, parts: [{ ...part, mat: 9 }] }, at }),
  ).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
});

it('rejects out-of-range edits and materials rather than clamping them into other requests', async () => {
  submit.mockClear();
  for (const edit of [
    { op: 'taller', cells: 22 },
    { op: 'shorter', cells: 9e15 },
    { op: 'wider', cells: 33 },
    { op: 'wider', cells: 0 },
  ])
    await expect(execute('modify', { target, ...edit })).rejects.toThrow();
  await expect(
    execute('place_blueprint', { at, blueprint: { ...blueprint, parts: [{ ...part, mat: -1 }] } }),
  ).rejects.toThrow();
  expect(submit).not.toHaveBeenCalled();
  await execute('modify', { target, op: 'taller', cells: 21 });
  await execute('modify', { target, op: 'wider', cells: 32 });
  await execute('modify', { target, op: 'swap_material', mat: 2 });
});

it('matches the private library limit of 32 owner tags of 64 code units', async () => {
  const tags = Array(32).fill('a'.repeat(64));
  await execute('save', { tags });
  await expect(execute('save', { tags: [...tags, 'extra'] })).rejects.toThrow();
  await expect(execute('save', { tags: ['a'.repeat(65)] })).rejects.toThrow();
});

it('hands off validated requests without executing effects', async () => {
  for (const [key, args] of Object.entries(valid)) {
    if (key === 'describe') continue;
    await execute(key as keyof typeof valid, args);
    expect(submit).toHaveBeenLastCalledWith(`build.${key}`, args);
  }
});
