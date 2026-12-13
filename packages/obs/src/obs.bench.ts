// Pure-TS benchmark suite for `@arcward/obs` (`docs/tasks/bench-platform-packages-suite.md`).
// Covers `Hist.add()` + percentile extraction (`p50`/`p95`/`p99`), zero-alloc `obs.begin`/`end`
// spans + counters, per-frame amortized observability budget (`< 0.05 ms/frame`), PII/URL/stack
// scrubbing, NDJSON/batch splitting, warm-loop heap delta, and cold ESM parse cost.
import type { ObsContext, ObsRecord } from '@arcward/core';
import { afterAll, describe, test } from 'vitest';
import { splitBatches, takeNextBatch, utf8Length } from './batch.ts';
import { Hist } from './hist.ts';
import { attachLocal, flushObs, initObs, obs, stopObs } from './recorder.ts';
import { scrubContextAddress, scrubStack, scrubText, scrubUrl } from './scrub.ts';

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
  ): Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  readFileSync(path: string, enc: 'utf8'): string;
};
type BuiltinPath = { join(...parts: string[]): string; dirname(p: string): string };
type BuiltinUrl = { fileURLToPath(url: string): string };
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
const RUN_OPTS = { time: 160, warmupTime: 40 };
let checksumSink = 0;

function percentileSorted(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] ?? 0;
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

function measureColdEsmParse(): { files: number; jsBytes: number; parseMs: number | null } {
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

let deliveredCount = 0;
initObs({ thread: 'main', dev: false, sampleEvery: 1 });
attachLocal((records) => {
  deliveredCount += records.length;
});

const FRAME_HIST = obs.hist('main.frame.ms');
const PASS_HISTS = [
  obs.hist('render.gpu.sky'),
  obs.hist('render.gpu.terrain'),
  obs.hist('render.gpu.water'),
  obs.hist('render.gpu.taa'),
];
for (let i = 0; i < 64; i++) FRAME_HIST.add(1.1 + (i % 7) * 0.15);

const SAMPLE_HIST = new Hist('bench.sim.step');
for (let i = 0; i < 120; i++) SAMPLE_HIST.add(0.4 + (i % 11) * 0.08);

const DIRTY_TEXT =
  'Failed loading https://user:secret@arcward.app/r/demo?token=abc123 for alice@example.com at frame 912';
const DIRTY_URL = 'https://user:pass@arcward.app/assets/sky.wgsl?session=xyz#top';
const DIRTY_WORLD_ADDR =
  'https://arcward.app/r/spinward-ridge?t=0.5&look=1.2,0.1&flags=hud&token=leaked#frag';
const DIRTY_STACK = [
  'Error: pipeline stall for player@example.com',
  '    at renderSky (https://user:tok@arcward.app/assets/render.js?v=42:120:14)',
  '    at stepFrame (https://arcward.app/assets/main.js?cache=bust:88:9)',
  '    at tick (https://arcward.app/assets/worker.js:14:3)',
].join('\n');

const OBS_CTX: ObsContext = {
  build: 'bench',
  gen: '1-dev',
  address: 'seed:00000000000000ff',
  quality: 'high',
  gpu: 'bench',
  session: 'bench-s1',
};

const BATCH_RECORDS: readonly ObsRecord[] = Array.from({ length: 64 }, (_, i) =>
  i % 4 === 0
    ? {
        k: 'hist',
        n: `render.gpu.pass${i % 8}`,
        th: 'render',
        t: 1_700_000_000_000 + i,
        count: 60,
        p50: 0.4,
        p95: 0.9,
        p99: 1.1,
        max: 1.3,
      }
    : {
        k: 'span',
        n: `sim.sys${i % 6}`,
        th: 'sim',
        t0: 1_700_000_000_000 + i,
        d: 0.12 + (i % 5) * 0.02,
      },
);

let spanFlushCtr = 0;

function runPerFrameObsBudget(iter: number): number {
  const t0 = obs.begin('frame');
  for (let p = 0; p < 4; p++) {
    const h = PASS_HISTS[p] as Hist;
    h.add(0.25 + ((iter + p) & 7) * 0.04);
  }
  obs.count('net.bytes.rx', 128);
  obs.gauge('sim.entities', 64 + (iter & 15));
  obs.end(t0);
  if ((++spanFlushCtr & 255) === 0) flushObs();
  return deliveredCount;
}

describe('@arcward/obs pure-JS/TS suite', () => {
  test('Histogram recording & percentile summary', async ({ bench }) => {
    await bench.compare(
      bench('Hist.add() single sample', () => {
        SAMPLE_HIST.add(0.84);
        checksumSink = (checksumSink + SAMPLE_HIST.count) | 0;
      }),
      bench('Hist.percentile(p50 + p95 + p99) + summary()', () => {
        const s = SAMPLE_HIST.summary();
        checksumSink = (checksumSink + ((s.p50 * 1000) | 0) + ((s.p95 * 1000) | 0)) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('Recorder hot path and per-frame budget (< 0.05 ms/frame)', async ({ bench }) => {
    let localIter = 0;
    await bench.compare(
      bench('obs.begin + obs.end zero-alloc span pair', () => {
        const tok = obs.begin('render.encode');
        obs.end(tok);
        if ((++localIter & 511) === 0) flushObs();
        checksumSink = (checksumSink + tok) | 0;
      }),
      bench('full per-frame obs tax (1 span + 4 hists + 2 counters)', () => {
        checksumSink = (checksumSink + runPerFrameObsBudget(++localIter)) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('PII scrubbing and batch flush serialization', async ({ bench }) => {
    await bench.compare(
      bench('scrubText + scrubUrl + scrubContextAddress', () => {
        const a = scrubText(DIRTY_TEXT);
        const b = scrubUrl(DIRTY_URL);
        const c = scrubContextAddress(DIRTY_WORLD_ADDR);
        checksumSink = (checksumSink + a.length + b.length + c.length) | 0;
      }),
      bench('scrubStack (4-frame trace)', () => {
        const out = scrubStack(DIRTY_STACK);
        checksumSink = (checksumSink + out.length) | 0;
      }),
      bench('splitBatches + utf8Length (64 records)', () => {
        const res = splitBatches(OBS_CTX, BATCH_RECORDS);
        const bytes = utf8Length(res.bodies[0] ?? '');
        checksumSink = (checksumSink + res.bodies.length + bytes) | 0;
      }),
      bench('takeNextBatch (64 records)', () => {
        const next = takeNextBatch(OBS_CTX, BATCH_RECORDS);
        checksumSink = (checksumSink + next.consumed + (next.body?.length ?? 0)) | 0;
      }),
      RUN_OPTS,
    );
  });

  afterAll(() => {
    const summary: WarmMetrics[] = [
      measureWarmLoop('hist-add-sample', 4000, 25, (iter) => {
        SAMPLE_HIST.add(0.4 + (iter & 15) * 0.05);
        return SAMPLE_HIST.count;
      }),
      measureWarmLoop('hist-summary-percentiles', 1000, 25, () => {
        const s = SAMPLE_HIST.summary();
        return ((s.p50 + s.p95 + s.p99) * 1000) | 0;
      }),
      measureWarmLoop('obs-begin-end-span', 2000, 25, (iter) => {
        const tok = obs.begin('sim.step');
        obs.end(tok);
        if ((iter & 255) === 255) flushObs();
        return tok;
      }),
      measureWarmLoop('per-frame-obs-budget', 1000, 25, (iter) => runPerFrameObsBudget(iter)),
      measureWarmLoop('scrub-text-url-addr', 1000, 25, () => {
        return (
          scrubText(DIRTY_TEXT).length +
          scrubUrl(DIRTY_URL).length +
          scrubContextAddress(DIRTY_WORLD_ADDR).length
        );
      }),
      measureWarmLoop('scrub-stack-4frames', 500, 25, () => scrubStack(DIRTY_STACK).length),
      measureWarmLoop(
        'split-batches-64records',
        200,
        25,
        () => splitBatches(OBS_CTX, BATCH_RECORDS).bodies.length,
      ),
    ];
    stopObs();
    const cold = measureColdEsmParse();
    console.log(
      `[bench:platform:obs] ${JSON.stringify({ checksumSink, coldParse: cold, summary })}`,
    );
  });
});
