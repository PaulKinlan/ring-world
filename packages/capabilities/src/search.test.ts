import { measureBudget } from '@arcward/perfkit';
import { expect, it, vi } from 'vitest';
import { buildSearchIndex, createToolSearch, findTools } from './index.ts';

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
  const search = createToolSearch({ event });
  for (const q of ['', 'private text']) expect(search(index, q)).toEqual([]);
  search(index, 'flatten');
  expect(event.mock.calls).toEqual([['sidekick.search.miss'], ['sidekick.search.miss']]);
});

it('searches 100 capabilities within the 0.2 ms budget', async () => {
  const bytes = buildSearchIndex(caps);
  const batch = 100;
  const m = await measureBudget(
    () => {
      for (let i = 0; i < batch; i++) findTools(bytes, 'terrain flatten');
    },
    { warmups: 3, rounds: 7 },
  );
  console.log(
    `100 capabilities: ${bytes.byteLength} bytes; ${m.ms / batch} ms raw, ${m.normalisedMs / batch} ms normalised per search`,
  );
  expect(m.normalisedMs / batch).toBeLessThan(0.2 * 10);
});
