import { describe, expect, it, vi } from 'vitest';
import {
  defineCapability,
  META_TOOLS,
  toPromptApiTools,
  toRemoteMcpTools,
  toWebMcpTools,
  validateArgs,
} from './index.ts';

const cap = defineCapability({
  name: 'terrain.flatten',
  aliases: ['arcward_level'],
  summary: 'Level the ground.',
  tags: ['dig'],
  effect: 'world-edit',
  budget: { perMinute: 6 },
  surfaces: ['webmcp', 'remote-mcp', 'sidekick'],
  input: {
    type: 'object',
    required: ['mode', 'points'],
    additionalProperties: false,
    properties: {
      mode: { type: 'string', enum: ['dig', 'fill'] },
      points: {
        type: 'array',
        minItems: 1,
        maxItems: 2,
        items: {
          type: 'object',
          required: ['x'],
          properties: { x: { type: 'number', minimum: 0, maximum: 10 } },
        },
      },
      count: { type: 'integer', minimum: 1, maximum: 4 },
      note: { type: 'string', maxLength: 2 },
    },
  },
  run: (args, ctx: { player: string }) => ({ args, player: ctx.player }),
});
const valid = { mode: 'dig', points: [{ x: 15 }] };

describe('argument validation', () => {
  it('bounds open use_tool arguments across containers, repeated subtrees and cycles', () => {
    const use = { input: META_TOOLS[1].inputSchema };
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    let dag: object = {};
    for (let i = 0; i < 16; i++) dag = { a: dag, b: dag };
    const wide = Object.fromEntries(Array.from({ length: 1025 }, (_, i) => [i, true]));
    for (const args of [
      { values: new Array(1_000_000).fill(0) },
      wide,
      dag,
      cycle,
      { text: 'a'.repeat(65537) },
      { rows: Array.from({ length: 100 }, () => Array(101).fill(1)) },
    ]) {
      expect(validateArgs(use, { name: 'test', args }).ok).toBe(false);
    }
    expect(validateArgs(cap, { ...valid, note: 'a'.repeat(1_000_000) }).ok).toBe(false);
    expect(validateArgs(cap, { ...valid, note: '🪐🪐' }).ok).toBe(true);
  });
  it('clamps recursively without mutating the input', () => {
    expect(validateArgs(cap, { ...valid, count: -2 })).toEqual({
      ok: true,
      args: { mode: 'dig', points: [{ x: 10 }], count: 1 },
    });
    expect(valid.points[0]?.x).toBe(15);
  });
  it('rejects malformed fields, arrays, extras, missing and inherited values', () => {
    for (const raw of [
      null,
      [],
      {},
      Object.create(valid),
      { ...valid, mode: 'unknown' },
      { ...valid, extra: true },
      { ...valid, count: 1.5 },
      { ...valid, note: 'abc' },
      ...[[], [{}], [{ x: '1' }], [{ x: NaN }], [{ x: Infinity }], new Array(1), [{}, {}, {}]].map(
        (points) => ({ ...valid, points }),
      ),
    ]) {
      expect(validateArgs(cap, raw).ok).toBe(false);
    }
  });
  it('discards prototype keys even inside open objects and never invokes accessors', () => {
    const raw = JSON.parse(
      '{"mode":"dig","constructor":2,"points":[{"x":2,"meta":{"prototype":1,"__proto__":{"bad":true}}}]}',
    );
    expect(validateArgs(cap, raw)).toEqual({
      ok: true,
      args: { mode: 'dig', points: [{ x: 2, meta: {} }] },
    });
    const get = vi.fn();
    expect(
      validateArgs(cap, Object.defineProperty({ ...valid }, 'mode', { get, enumerable: true })).ok,
    ).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });
});

it('keeps effect, budget, aliases and schemas while isolating surfaces and execution', async () => {
  const remoteOnly = { ...cap, name: 'world.read', aliases: [], surfaces: ['remote-mcp'] as const };
  const caps = [cap, remoteOnly];
  expect(cap.effect).toBe('world-edit');
  expect(cap.budget.perMinute).toBe(6);
  const remote = toRemoteMcpTools(caps);
  expect(remote.map((t) => t.name)).toEqual([
    'arcward_terrain_flatten',
    'arcward_level',
    'arcward_world_read',
  ]);
  expect(remote[0]).not.toHaveProperty('run');
  expect(remote[0]?.inputSchema).toEqual(cap.input);
  expect(toPromptApiTools(caps).map((t) => t.name)).toEqual(['terrain.flatten', 'arcward_level']);
  const web = toWebMcpTools(caps, { player: 'pilot' });
  expect(web.map((t) => t.name)).toEqual(['arcward_terrain_flatten', 'arcward_level']);
  expect(await web[1]?.execute(valid)).toEqual({
    player: 'pilot',
    args: { mode: 'dig', points: [{ x: 10 }] },
  });
  await expect(web[0]?.execute({})).rejects.toThrow();
  expect(META_TOOLS.map((t) => t.name)).toEqual(['find_tools', 'use_tool', 'sidekick_say']);
});

it('rejects ambiguous aliases and deduplicates a tool’s own generated name', () => {
  expect(() => toRemoteMcpTools([cap, { ...cap, name: 'other.tool' }])).toThrow(/arcward_level/);
  expect(toRemoteMcpTools([{ ...cap, aliases: ['arcward_terrain_flatten'] }])).toHaveLength(1);
});
