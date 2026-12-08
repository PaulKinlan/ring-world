// `pnpm --filter @arcward/rng bench`: throughput of the per-sample paths in V8 (Node).
// Target from the task: hash2 over 100M calls per second. Numbers go in the log.
import { hash2, hash3, Pcg32, seed32, seedFromName } from './index.ts';

const s = seed32(seedFromName('bench'));

function bench(name: string, calls: number, run: (n: number) => number): void {
  run(calls); // warm up and let the JIT settle
  let best = Number.POSITIVE_INFINITY;
  let sink = 0;
  for (let rep = 0; rep < 5; rep++) {
    const t0 = performance.now();
    sink ^= run(calls);
    best = Math.min(best, performance.now() - t0);
  }
  const perSec = (calls / best) * 1000;
  console.log(
    `${name.padEnd(24)} ${(perSec / 1e6).toFixed(1).padStart(7)} M/s  (best of 5 x ${calls / 1e6}M, sink ${sink & 1})`,
  );
}

/** The PCG32 step with BigInt state, to compare against the uint32-halves implementation. */
function bigintPcg(n: number): number {
  const M = (1n << 64n) - 1n;
  let state = 0x853c49e6748fea9bn;
  const inc = 0xda3e39cb94b95bdbn;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const old = state;
    state = (state * 6364136223846793005n + inc) & M;
    const xs = Number((((old >> 18n) ^ old) >> 27n) & 0xffffffffn);
    const rot = Number(old >> 59n);
    acc ^= (xs >>> rot) | (xs << (-rot & 31));
  }
  return acc;
}

bench('hash2', 1_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc ^= hash2(s, i & 1023, i >> 10);
  return acc;
});
bench('hash2 (10M)', 10_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc ^= hash2(s, i & 4095, i >> 12);
  return acc;
});
bench('hash3', 1_000_000, (n) => {
  let acc = 0;
  for (let i = 0; i < n; i++) acc ^= hash3(s, i & 127, (i >> 7) & 127, i >> 14);
  return acc;
});
bench('Pcg32.nextU32 (halves)', 1_000_000, (n) => {
  const r = new Pcg32(1n);
  let acc = 0;
  for (let i = 0; i < n; i++) acc ^= r.nextU32();
  return acc;
});
bench('pcg32 step (BigInt)', 1_000_000, bigintPcg);
