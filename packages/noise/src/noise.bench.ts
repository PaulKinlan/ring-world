// `pnpm --filter @arcward/noise bench`: cost per call in V8 (Node). Target from the task:
// fbm2 with 8 octaves under 150 ns per call. Numbers go in the log.
import {
  fbm2,
  fbm2Batch,
  fbm2Tile,
  gradient2,
  gradient2d,
  type Octaves,
  type Periodic2,
  ridged2,
  ridged2Batch,
  ridged2Tile,
  value2,
  warp2,
  warp2Batch,
  warp2Tile,
} from './index.ts';

const SEED = 0x2468_ace0;
const P: Periodic2 = { periodX: 4096, periodY: 0 };
const O: Octaves = { octaves: 8, lacunarity: 2, gain: 0.5, firstPeriodX: 4096, firstPeriodY: 0 };
const out = new Float64Array(3);

// Each loop is written out: one shared loop calling f would see every function at one call
// site, which V8 then cannot inline, and would measure the call instead of the noise.
const X = (i: number) => (i & 1023) * 0.173;
const Y = (i: number) => (i >> 10) * 0.311;

function time(name: string, calls: number, run: (n: number) => number): void {
  run(calls); // warm up and let the JIT settle
  let best = Number.POSITIVE_INFINITY;
  let sink = 0;
  for (let rep = 0; rep < 5; rep++) {
    const t0 = performance.now();
    sink += run(calls);
    best = Math.min(best, performance.now() - t0);
  }
  const ns = (best * 1e6) / calls;
  console.log(
    `${name.padEnd(22)} ${ns.toFixed(1).padStart(7)} ns/call  (best of 5 x ${calls / 1e6}M, sink ${sink > 0 ? 1 : 0})`,
  );
}

time('value2', 2_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc += value2(SEED, X(i), Y(i), P);
  return acc;
});
time('gradient2', 2_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc += gradient2(SEED, X(i), Y(i), P);
  return acc;
});
time('gradient2d', 2_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) {
    gradient2d(SEED, X(i), Y(i), P, out);
    acc += out[0] as number;
  }
  return acc;
});
time('fbm2 8 octaves', 1_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc += fbm2(SEED, X(i), Y(i), O);
  return acc;
});
time('fbm2 octaves 4..8', 1_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc += fbm2(SEED, X(i), Y(i), O, 4, 8);
  return acc;
});
time('ridged2 8 octaves', 1_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc += ridged2(SEED, X(i), Y(i), O);
  return acc;
});
time('warp2 8 octaves', 500_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) {
    warp2(SEED, X(i), Y(i), O, 1, out);
    acc += out[0] as number;
  }
  return acc;
});

const tileOut = new Float64Array(65 * 65);
const tileCount = 100;
time('fbm2Tile 65x65 (8o)', tileCount * 65 * 65, () => {
  let acc = 0;
  for (let t = 0; t < tileCount; t++) {
    fbm2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, 65, 65, O, tileOut);
    acc += tileOut[0] as number;
  }
  return acc;
});
time('ridged2Tile 65x65', tileCount * 65 * 65, () => {
  let acc = 0;
  for (let t = 0; t < tileCount; t++) {
    ridged2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, 65, 65, O, tileOut);
    acc += tileOut[0] as number;
  }
  return acc;
});
time('warp2Tile 65x65 (8o)', tileCount * 65 * 65, () => {
  let acc = 0;
  for (let t = 0; t < tileCount; t++) {
    warp2Tile(SEED, 4095.5, -32.25, 1 / 64, 1 / 64, 65, 65, O, 1, tileOut);
    acc += tileOut[0] as number;
  }
  return acc;
});

const batchN = 4096;
const batchReps = 100;
const bxs = Float64Array.from({ length: batchN }, (_, i) => X(i));
const bys = Float64Array.from({ length: batchN }, (_, i) => Y(i));
const bout = new Float64Array(batchN);
time('fbm2Batch 4096 (8o)', batchN * batchReps, () => {
  let acc = 0;
  for (let r = 0; r < batchReps; r++) {
    fbm2Batch(SEED, bxs, bys, O, bout);
    acc += bout[0] as number;
  }
  return acc;
});
time('ridged2Batch 4096', batchN * batchReps, () => {
  let acc = 0;
  for (let r = 0; r < batchReps; r++) {
    ridged2Batch(SEED, bxs, bys, O, bout);
    acc += bout[0] as number;
  }
  return acc;
});
time('warp2Batch 4096 (8o)', batchN * batchReps, () => {
  let acc = 0;
  for (let r = 0; r < batchReps; r++) {
    warp2Batch(SEED, bxs, bys, O, 1, bout);
    acc += bout[0] as number;
  }
  return acc;
});
