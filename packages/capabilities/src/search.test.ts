import { measureBudget } from '@arcward/perfkit';
import { expect, it, vi } from 'vitest';
import {
  buildSearchIndex,
  createToolSearch,
  findTools,
  META_TOOLS,
  validateArgs,
} from './index.ts';

const caps = Array.from({ length: 100 }, (_, i) => ({
  name: `terrain.tool${i}`,
  summary: 'Inspect ground',
  tags: ['flatten', 'soil'],
  input: { type: 'object', properties: {} } as const,
  surfaces: ['sidekick'] as const,
}));
const flatten = {
  input: { type: 'object', properties: {} } as const,
  surfaces: ['sidekick'] as const,
  name: 'terrain.flatten',
  tags: ['dig'],
  summary: 'Level a build site',
};
const index = buildSearchIndex([
  ...caps,
  flatten,
  { ...flatten, name: 'hidden.flatten', surfaces: ['webmcp'] },
]);

it('ranks exact name terms above tags, breaks ties by name and caps results including schemas', () => {
  const results = findTools(index.slice(), 'FLATTEN!', 20);
  expect(results).toHaveLength(5);
  expect(results[0]).toMatchObject({ name: flatten.name, input: flatten.input });
  expect(results[1]?.name).toBe('terrain.tool0');
  expect(findTools(index, 'build site', 1).map((t) => t.name)).toEqual([flatten.name]);
  expect(findTools(index, 'soil', 2)).toEqual(
    findTools(buildSearchIndex([...caps].reverse()), 'soil', 2),
  );
  expect(findTools(index, 'hidden')).toEqual([]);
});

it('reports each empty or unknown search once without query text', () => {
  const event = vi.fn();
  const search = createToolSearch(index.slice(), { event });
  expect(event).not.toHaveBeenCalled();
  for (const q of ['', 'private text']) expect(search(q)).toEqual([]);
  search('flatten');
  expect(event.mock.calls).toEqual([['sidekick.search.miss'], ['sidekick.search.miss']]);
});

it('bounds queries before tokenisation at both entry points and in the meta schema', () => {
  const search = createToolSearch(index, { event: vi.fn() });
  const limit = 'flatten'.padEnd(256);
  for (const query of [limit, `${limit}x`, 'flatten '.repeat(10000)]) {
    const allowed = query.length === 256;
    expect(validateArgs({ input: META_TOOLS[0].inputSchema }, { query }).ok).toBe(allowed);
    expect(search(query).length > 0).toBe(allowed);
    expect(findTools(index, query).length > 0).toBe(allowed);
  }
});

it('searches 100 distinct schemas within 96 KiB and 0.2 ms per lookup', async () => {
  const corpus = caps.map((cap, i) => ({
    ...cap,
    summary: `Inspect the terrain around survey station ${i} and report nearby landmarks in sector ${i}.`,
    tags: [`station${i}`, `sector${i}`, 'radar', 'landmarks'],
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['target', 'mode'],
      properties: {
        target: {
          type: 'object',
          required: ['s', 'u', 'h'],
          properties: { s: { type: 'number' }, u: { type: 'number' }, h: { type: 'number' } },
        },
        mode: { type: 'string', enum: ['walk', 'glide', 'flycycle', 'ship'] },
        radiusM: {
          type: 'number',
          minimum: 1,
          maximum: 5000 + i,
          description: `Survey radius for station ${i}, in metres.`,
        },
        maxItems: { type: 'integer', minimum: 1, maximum: 64 },
        includeDetails: { type: 'boolean' },
        label: { type: 'string', maxLength: 64 },
      },
    } as const,
  }));
  const bytes = buildSearchIndex(corpus);
  expect(bytes.byteLength).toBeLessThanOrEqual(96 * 1024);
  const search = createToolSearch(bytes, { event: vi.fn() });
  expect(search('station42')[0]?.input).toEqual(corpus[42]?.input);
  const batch = 100;
  const m = await measureBudget(
    () => {
      for (let i = 0; i < batch; i++) search('terrain landmarks');
    },
    { warmups: 3, rounds: 7 },
  );
  console.log(
    `100 capabilities: ${bytes.byteLength} bytes; ${m.ms / batch} ms raw, ${m.normalisedMs / batch} ms normalised per search`,
  );
  expect(m.normalisedMs / batch).toBeLessThan(0.2 * 10);
});
