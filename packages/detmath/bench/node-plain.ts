// `pnpm bench:node`: the same comparison as src/speed.bench.ts, in plain Node (native ES
// modules, no test runner in between), timed with performance.now.
import { datan, datan2, dcos, dexp, dhypot, dlog, dpow, dsin, dtan } from '../src/index.ts';

const N = 4096;
let s = 7;
const rnd = (): number => {
  s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
  return s / 4294967296;
};
const fill = (f: () => number): Float64Array => Float64Array.from({ length: N }, f);
const small = fill(() => (rnd() * 2 - 1) * 10);
const wide = fill(() => (rnd() * 2 - 1) * 2 ** 20 * Math.PI);
const pos = fill(() => rnd() * 1000);
const expo = fill(() => (rnd() * 2 - 1) * 50);
const other = fill(() => (rnd() * 2 - 1) * 10);

let sink = 0;
function rate(f: (a: number, b: number) => number, xs: Float64Array, ys: Float64Array): number {
  const pass = (): void => {
    let acc = 0;
    for (let i = 0; i < N; i++) acc += f(xs[i] as number, ys[i] as number);
    sink += acc;
  };
  for (let w = 0; w < 300; w++) pass(); // warm up and let the JIT settle
  const t0 = performance.now();
  let reps = 0;
  while (performance.now() - t0 < 500) {
    pass();
    reps++;
  }
  return (reps * N) / (performance.now() - t0) / 1000; // millions per second
}

type F2 = (a: number, b: number) => number;
const cases: [string, F2, F2, Float64Array, Float64Array][] = [
  ['sin |x|<10', (x) => dsin(x), (x) => Math.sin(x), small, small],
  ['sin |x|<2^20 pi', (x) => dsin(x), (x) => Math.sin(x), wide, wide],
  ['cos |x|<10', (x) => dcos(x), (x) => Math.cos(x), small, small],
  ['tan |x|<10', (x) => dtan(x), (x) => Math.tan(x), small, small],
  ['atan', (x) => datan(x), (x) => Math.atan(x), other, other],
  ['atan2', (y, x) => datan2(y, x), (y, x) => Math.atan2(y, x), other, small],
  ['exp', (x) => dexp(x), (x) => Math.exp(x), expo, expo],
  ['log', (x) => dlog(x), (x) => Math.log(x), pos, pos],
  ['pow', (x, y) => dpow(x, y), (x, y) => x ** y, pos, other],
  ['hypot', (x, y) => dhypot(x, y), (x, y) => Math.hypot(x, y), other, small],
];
console.log(`node ${process.version}\tdetmath M/s\tMath M/s\tslowdown`);
for (const [name, f, g, xs, ys] of cases) {
  const a = rate(f, xs, ys);
  const b = rate(g, xs, ys);
  console.log(`${name}\t${a.toFixed(1)}\t${b.toFixed(1)}\t${(b / a).toFixed(2)}x`);
}
if (Number.isNaN(sink)) console.log('(sink is NaN)');
