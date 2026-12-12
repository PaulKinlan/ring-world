import type { CapabilityMetadata, CapabilitySummary } from './registry.ts';
import type { InputSchema } from './validate.ts';

type Searchable = Pick<CapabilityMetadata, 'name' | 'summary' | 'tags' | 'input' | 'surfaces'>;
interface Index {
  tools: [name: string, summary: string, schema: number][];
  schemas: InputSchema[];
  postings: Record<string, number[]>;
}
function words(text: string) {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

// Assign IDs in canonical name order, so equal scores need only a numeric tie-break.
// Each posting packs a tool ID and its strongest field weight into one integer.
const stride = 8;
export function buildSearchIndex(caps: readonly Searchable[]): Uint8Array {
  const index: Index = { tools: [], schemas: [], postings: Object.create(null) };
  const schemas = new Map<string, number>();
  const visible = caps
    .filter((cap) => cap.surfaces.includes('sidekick'))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const cap of visible) {
    if (index.tools.at(-1)?.[0] === cap.name)
      throw new TypeError(`Duplicate capability: ${cap.name}`);
    const key = JSON.stringify(cap.input);
    let schema = schemas.get(key);
    if (schema === undefined) {
      schema = index.schemas.push(cap.input) - 1;
      schemas.set(key, schema);
    }
    const id = index.tools.push([cap.name, cap.summary, schema]) - 1;
    const weights = new Map<string, number>();
    for (const word of words(cap.summary)) weights.set(word, 1);
    for (const word of words(cap.tags.join(' '))) weights.set(word, 2);
    for (const word of words(cap.name)) weights.set(word, 4);
    for (const [word, weight] of weights) {
      index.postings[word] ??= [];
      index.postings[word].push(id * stride + weight);
    }
  }
  return new TextEncoder().encode(JSON.stringify(index));
}

// The asset is immutable. Decode once per loaded byte array, not once per query.
const decoded = new WeakMap<Uint8Array, Index>();
export interface SearchObserver {
  event(name: 'sidekick.search.miss'): void;
}
/** Bind the caller’s @arcward/obs recorder once; queries never enter telemetry. */
export function createToolSearch(obs: SearchObserver) {
  return (index: Uint8Array, query: string, limit = 5) => findTools(index, query, limit, obs);
}
export function findTools(
  bytes: Uint8Array,
  query: string,
  limit = 5,
  obs?: SearchObserver,
): CapabilitySummary[] {
  let index = decoded.get(bytes);
  if (!index) {
    index = JSON.parse(new TextDecoder().decode(bytes)) as Index;
    decoded.set(bytes, index);
  }
  const scores = new Map<number, number>();
  for (const word of words(query)) {
    if (!Object.hasOwn(index.postings, word)) continue;
    for (const posting of index.postings[word] ?? []) {
      const id = Math.floor(posting / stride);
      scores.set(id, (scores.get(id) ?? 0) + (posting % stride));
    }
  }
  if (!scores.size) obs?.event('sidekick.search.miss');
  const count = Number.isFinite(limit) ? Math.max(1, Math.min(5, Math.floor(limit))) : 5;
  const results: CapabilitySummary[] = [];
  for (const [id] of [...scores].sort(([a, x], [b, y]) => y - x || a - b).slice(0, count)) {
    const tool = index.tools[id];
    if (!tool) continue;
    const [name, summary, schema] = tool;
    const input = index.schemas[schema];
    if (input) results.push({ name, summary, input });
  }
  return results;
}
