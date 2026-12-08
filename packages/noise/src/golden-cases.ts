// Fixed inputs for the golden fingerprints: a 256 x 256 sample of each function. The same
// cases run in Node and in Chromium and must give golden/noise.json in both.
import { fingerprint64 } from '@arcward/rng';
import {
  fbm2,
  gradient2,
  gradient2d,
  type Octaves,
  type Periodic2,
  ridged2,
  value2,
  warp2,
} from './index.ts';

const SEED = 0x5eed_0001 | 0;
const N = 256;
const P: Periodic2 = { periodX: 16, periodY: 0 };
const O: Octaves = { octaves: 8, lacunarity: 2, gain: 0.5, firstPeriodX: 4, firstPeriodY: 0 };

function grid(channels: number, f: (x: number, y: number, a: Float64Array, i: number) => void) {
  const a = new Float64Array(N * N * channels);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      // 1/16 of a cell apart, offset so no sample sits on a lattice line; negative y too.
      f(i / 16 + 1 / 128, j / 16 - 8 + 3 / 256, a, (j * N + i) * channels);
    }
  }
  return fingerprint64(new Uint8Array(a.buffer));
}

const d = new Float64Array(3);

export function goldenCases() {
  return {
    value2: grid(1, (x, y, a, i) => {
      a[i] = value2(SEED, x, y, P);
    }),
    gradient2: grid(1, (x, y, a, i) => {
      a[i] = gradient2(SEED, x, y, P);
    }),
    gradient2d: grid(3, (x, y, a, i) => {
      gradient2d(SEED, x, y, P, d);
      a.set(d, i);
    }),
    fbm2: grid(1, (x, y, a, i) => {
      a[i] = fbm2(SEED, x / 4, y / 4, O);
    }),
    'fbm2 octaves 2..6': grid(1, (x, y, a, i) => {
      a[i] = fbm2(SEED, x / 4, y / 4, O, 2, 6);
    }),
    ridged2: grid(1, (x, y, a, i) => {
      a[i] = ridged2(SEED, x / 4, y / 4, O);
    }),
    warp2: grid(3, (x, y, a, i) => {
      warp2(SEED, x / 4, y / 4, O, 0.75, d);
      a.set(d, i);
    }),
  };
}
