// Speed of each function against its Math.* counterpart over the same 4096 inputs.
// Target (task detmath): within 3x of Math.*. Runs in both bench projects (Node and Chromium);
// run with `pnpm bench` in this package. Not part of `pnpm test` (timings are noisy).
import { expect, test } from 'vitest';
import { datan, datan2, dcos, dexp, dhypot, dlog, dpow, dsin, dtan } from './index.ts';

const N = 4096;
let s = 7;
const rnd = (): number => {
  s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
  return s / 4294967296;
};
const fill = (f: () => number): Float64Array => Float64Array.from({ length: N }, f);
const small = fill(() => (rnd() * 2 - 1) * 10); // typical angles
const wide = fill(() => (rnd() * 2 - 1) * 2 ** 20 * Math.PI); // the far end of the range
const pos = fill(() => rnd() * 1000);
const expo = fill(() => (rnd() * 2 - 1) * 50);
const other = fill(() => (rnd() * 2 - 1) * 10);

let sink = 0;
const one = (f: (x: number) => number, xs: Float64Array) => (): void => {
  let acc = 0;
  for (let i = 0; i < N; i++) acc += f(xs[i] as number);
  sink += acc;
};
const two =
  (f: (x: number, y: number) => number, xs: Float64Array, ys: Float64Array) => (): void => {
    let acc = 0;
    for (let i = 0; i < N; i++) acc += f(xs[i] as number, ys[i] as number);
    sink += acc;
  };

const CASES: [string, () => void, () => void][] = [
  ['sin |x|<10', one(dsin, small), one(Math.sin, small)],
  ['sin |x|<2^20 pi', one(dsin, wide), one(Math.sin, wide)],
  ['cos |x|<10', one(dcos, small), one(Math.cos, small)],
  ['tan |x|<10', one(dtan, small), one(Math.tan, small)],
  ['atan', one(datan, other), one(Math.atan, other)],
  ['atan2', two(datan2, other, small), two(Math.atan2, other, small)],
  ['exp', one(dexp, expo), one(Math.exp, expo)],
  ['log', one(dlog, pos), one(Math.log, pos)],
  ['pow', two(dpow, pos, other), two(Math.pow, pos, other)],
  ['hypot', two(dhypot, other, small), two(Math.hypot, other, small)],
];

const engine = typeof window === 'undefined' ? 'node' : 'chromium';

// Under Vitest in Node, calls between our modules go through the module runner's
// getters, which stops inlining and makes these numbers several times too slow; there the
// figures are only reported. `pnpm bench:node` measures plain Node. Chromium loads native
// modules, so its numbers are real and held to the target.
for (const [name, ours, theirs] of CASES) {
  test(`${engine}: ${name}`, async ({ bench }) => {
    const r = await bench.compare(bench('detmath', ours), bench('Math', theirs), { time: 300 });
    const a = r.get('detmath').throughput.mean;
    const b = r.get('Math').throughput.mean;
    const ratio = b / a;
    console.log(
      `${engine}\t${name}\tdetmath ${((a * N) / 1e6).toFixed(1)} M/s\tMath ${((b * N) / 1e6).toFixed(1)} M/s\tslowdown ${ratio.toFixed(2)}x`,
    );
    expect(sink).not.toBeNaN();
    if (engine === 'chromium') expect(ratio).toBeLessThan(3);
  });
}
