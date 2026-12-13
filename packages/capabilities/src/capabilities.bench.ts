// Pure-TS benchmark suite for `@arcward/capabilities` (`docs/tasks/bench-platform-packages-suite.md`).
// Covers registry projection, search index build/lookup, bounded JSON validation,
// warm-loop `heapUsed` allocation tracking, and cold ESM `SourceTextModule` parse cost.
import { afterAll, describe, test } from 'vitest';
import {
  type Capability,
  defineCapability,
  toPromptApiTools,
  toRemoteMcpTools,
  toWebMcpTools,
} from './registry.ts';
import { buildSearchIndex, createToolSearch, findTools, type SearchObserver } from './search.ts';
import { type InputSchema, validateArgs, validateSerializedArgs } from './validate.ts';

interface WarmMetrics {
  readonly label: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly opsPerSec: number;
  readonly heapDeltaBytesPerOp: number;
}

type BuiltinFs = {
  readdirSync(
    path: string,
    opts: { withFileTypes: true },
  ): Array<{
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }>;
  readFileSync(path: string, enc: 'utf8'): string;
};
type BuiltinPath = {
  join(...parts: string[]): string;
  dirname(p: string): string;
};
type BuiltinUrl = {
  fileURLToPath(url: string): string;
};
type BuiltinModule = {
  stripTypeScriptTypes?(code: string, opts?: { mode?: 'strip' | 'transform' }): string;
};
type BuiltinVm = {
  SourceTextModule?: new (code: string, opts?: { identifier?: string }) => unknown;
};
type NodeProcessLike = {
  memoryUsage?: () => { heapUsed: number };
  getBuiltinModule?: (id: string) => unknown;
};

const NODE_PROC = (globalThis as { process?: NodeProcessLike }).process;

const SCHEMAS: readonly InputSchema[] = [
  {
    type: 'object',
    properties: {
      s: { type: 'number', minimum: 0, maximum: 9.6e11 },
      u: { type: 'number', minimum: -2.5e8, maximum: 2.5e8 },
      h: { type: 'number', minimum: -50_000, maximum: 100_000 },
      radiusKm: { type: 'integer', minimum: 1, maximum: 128 },
      labels: {
        type: 'array',
        minItems: 1,
        maxItems: 8,
        items: { type: 'string', minLength: 1, maxLength: 64 },
      },
      includeAgents: { type: 'boolean' },
    },
    required: ['s', 'u', 'h'],
    additionalProperties: false,
  },
  {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 128 },
      limit: { type: 'integer', minimum: 1, maximum: 25 },
      mode: { type: 'string', enum: ['walk', 'glide', 'fly', 'swim'] },
    },
    required: ['query'],
    additionalProperties: false,
  },
];

const DOMAINS = ['world', 'terrain', 'weather', 'presence', 'survey', 'nav', 'biome', 'telemetry'];
const VERBS = ['inspect', 'sample', 'locate', 'list', 'measure', 'explain'];

const CAPABILITIES: readonly Capability[] = Array.from({ length: 48 }, (_, i) => {
  const domain = DOMAINS[i % DOMAINS.length] as string;
  const verb = VERBS[Math.floor(i / DOMAINS.length) % VERBS.length] as string;
  const schema = SCHEMAS[i % SCHEMAS.length] as InputSchema;
  return defineCapability({
    name: `${domain}.${verb}.${i}`,
    summary: `${verb} ${domain} ring coordinate data, elevation profile, and shard status #${i}`,
    tags: [domain, verb, i % 2 === 0 ? 'ring' : 'province', 'diagnostic'],
    surfaces: i % 4 === 0 ? ['sidekick', 'webmcp', 'remote-mcp'] : ['sidekick', 'webmcp'],
    effect: i % 3 === 0 ? 'read' : 'self',
    budget: { perMinute: 30 + (i % 4) * 15 },
    input: schema,
    run: (args) => args,
  });
});

const SEARCH_INDEX_BYTES = buildSearchIndex(CAPABILITIES);
const NOOP_OBS: SearchObserver = { event() {} };
const WARM_SEARCH = createToolSearch(SEARCH_INDEX_BYTES, NOOP_OBS);

const VALID_COORD_CAP = CAPABILITIES[0] as Capability;
const VALID_COORD_ARGS = {
  s: 123_456_789.5,
  u: -14_250.25,
  h: 412.5,
  radiusKm: 32,
  labels: ['spinward-ridge', 'coastal-basin', 'arch-shadow'],
  includeAgents: true,
};
const VALID_COORD_JSON = JSON.stringify(VALID_COORD_ARGS);
const INVALID_COORD_ARGS = { s: 'bad', u: 10, extra: true };

const RUN_OPTS = { time: 180, warmupTime: 40 };
let checksumSink = 0;

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)));
  return sorted[idx] ?? 0;
}

function measureWarmLoop(
  label: string,
  batchSize: number,
  rounds: number,
  fn: (iter: number) => number,
): WarmMetrics {
  for (let i = 0; i < batchSize * 3; i++) checksumSink = (checksumSink + fn(i)) | 0;
  const samplesMs: number[] = [];
  const heapBefore = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  let totalCalls = 0;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let k = 0; k < batchSize; k++) {
      checksumSink = (checksumSink + fn(totalCalls++)) | 0;
    }
    samplesMs.push((performance.now() - t0) / batchSize);
  }
  const heapAfter = NODE_PROC?.memoryUsage?.().heapUsed ?? 0;
  const sorted = samplesMs.slice().sort((a, b) => a - b);
  const meanMs = samplesMs.reduce((a, b) => a + b, 0) / samplesMs.length;
  return {
    label,
    p50Ms: percentileSorted(sorted, 0.5),
    p95Ms: percentileSorted(sorted, 0.95),
    opsPerSec: meanMs > 0 ? 1000 / meanMs : 0,
    heapDeltaBytesPerOp: totalCalls > 0 ? (heapAfter - heapBefore) / totalCalls : 0,
  };
}

function measureColdEsmParse(): {
  files: number;
  jsBytes: number;
  parseMs: number | null;
} {
  const fs = NODE_PROC?.getBuiltinModule?.('node:fs') as BuiltinFs | undefined;
  const path = NODE_PROC?.getBuiltinModule?.('node:path') as BuiltinPath | undefined;
  const url = NODE_PROC?.getBuiltinModule?.('node:url') as BuiltinUrl | undefined;
  const mod = NODE_PROC?.getBuiltinModule?.('node:module') as BuiltinModule | undefined;
  const vm = NODE_PROC?.getBuiltinModule?.('node:vm') as BuiltinVm | undefined;
  if (!fs || !path || !url) return { files: 0, jsBytes: 0, parseMs: null };
  const srcDir = path.dirname(url.fileURLToPath(import.meta.url));
  const sources: Array<{ id: string; code: string }> = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'fixtures' && ent.name !== 'test-workers') walk(full);
      } else if (
        ent.isFile() &&
        ent.name.endsWith('.ts') &&
        !ent.name.endsWith('.test.ts') &&
        !ent.name.endsWith('.bench.ts')
      ) {
        const ts = fs.readFileSync(full, 'utf8');
        const js = mod?.stripTypeScriptTypes ? mod.stripTypeScriptTypes(ts, { mode: 'strip' }) : ts;
        sources.push({ id: `cold-parse://${full}`, code: js });
      }
    }
  };
  walk(srcDir);
  const jsBytes = sources.reduce((sum, s) => sum + s.code.length, 0);
  const STM = vm?.SourceTextModule;
  if (typeof STM !== 'function') return { files: sources.length, jsBytes, parseMs: null };
  const t0 = performance.now();
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i] as { id: string; code: string };
    const m = new STM(s.code, { identifier: `${s.id}?cold=${i}` });
    if (m) checksumSink = (checksumSink + s.code.length) | 0;
  }
  return { files: sources.length, jsBytes, parseMs: performance.now() - t0 };
}

describe('@arcward/capabilities pure-JS/TS suite', () => {
  test('registry projection and search index build', async ({ bench }) => {
    await bench.compare(
      bench('registry projection (48 caps -> 3 surfaces)', () => {
        const a = toPromptApiTools(CAPABILITIES);
        const b = toWebMcpTools(CAPABILITIES);
        const c = toRemoteMcpTools(CAPABILITIES);
        checksumSink = (checksumSink + a.length + b.length + c.length) | 0;
      }),
      bench('search index build (48 sidekick tools)', () => {
        const bytes = buildSearchIndex(CAPABILITIES);
        checksumSink = (checksumSink + bytes.byteLength) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('tool search lookup: warm index vs cold copy decode', async ({ bench }) => {
    await bench.compare(
      bench('warm createToolSearch query hit (5 results)', () => {
        const hits = WARM_SEARCH('terrain elevation ring coordinate', 5);
        checksumSink = (checksumSink + hits.length) | 0;
      }),
      bench('cold findTools copy-bytes parse + lookup', () => {
        const copy = SEARCH_INDEX_BYTES.slice();
        const hits = findTools(copy, 'weather province status', 5, NOOP_OBS);
        checksumSink = (checksumSink + hits.length) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('input schema validation throughput', async ({ bench }) => {
    await bench.compare(
      bench('validateArgs structured input', () => {
        const res = validateArgs(VALID_COORD_CAP, VALID_COORD_ARGS);
        checksumSink = (checksumSink + (res.ok ? 1 : 0)) | 0;
      }),
      bench('validateSerializedArgs JSON pre-scan + parse + clean', () => {
        const res = validateSerializedArgs(VALID_COORD_CAP, VALID_COORD_JSON);
        checksumSink = (checksumSink + (res.ok ? 1 : 0)) | 0;
      }),
      bench('validateArgs fast rejection path', () => {
        const res = validateArgs(VALID_COORD_CAP, INVALID_COORD_ARGS);
        checksumSink = (checksumSink + (res.ok ? 0 : 1)) | 0;
      }),
      RUN_OPTS,
    );
  });

  afterAll(() => {
    const summary: WarmMetrics[] = [
      measureWarmLoop('registry-project-48', 250, 25, () => {
        return (
          toPromptApiTools(CAPABILITIES).length +
          toWebMcpTools(CAPABILITIES).length +
          toRemoteMcpTools(CAPABILITIES).length
        );
      }),
      measureWarmLoop(
        'search-index-build-48',
        100,
        25,
        () => buildSearchIndex(CAPABILITIES).length,
      ),
      measureWarmLoop(
        'warm-tool-search',
        1000,
        25,
        () => WARM_SEARCH('terrain elevation', 5).length,
      ),
      measureWarmLoop('cold-findTools-copy', 200, 25, () => {
        return findTools(SEARCH_INDEX_BYTES.slice(), 'weather province', 5, NOOP_OBS).length;
      }),
      measureWarmLoop('validate-args-valid', 1000, 25, () => {
        return validateArgs(VALID_COORD_CAP, VALID_COORD_ARGS).ok ? 1 : 0;
      }),
      measureWarmLoop('validate-serialized-json', 500, 25, () => {
        return validateSerializedArgs(VALID_COORD_CAP, VALID_COORD_JSON).ok ? 1 : 0;
      }),
    ];
    const cold = measureColdEsmParse();
    console.log(
      `[bench:platform:capabilities] ${JSON.stringify({ checksumSink, coldParse: cold, summary })}`,
    );
  });
});
