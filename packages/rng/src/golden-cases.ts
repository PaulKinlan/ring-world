// Fixed inputs for the golden vectors. The same cases run in Node and in Chromium and must
// give the stored outputs in golden/rng.json in both. Bigints are stored as hex strings.
import {
  deriveSeed,
  fingerprint64,
  hash2,
  hash3,
  Pcg32,
  seed32,
  seedFromName,
  toUnit,
} from './index.ts';

const hex = (s: bigint) => s.toString(16).padStart(16, '0');

export const NAMES = ['', 'a', 'amber-hollow', 'tavu-mirel', 'ü-ring', '環の世界'] as const;
const COORDS = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [-1, -1, -1],
  [2147483647, -2147483648, 7],
  [4821, -112, 3],
] as const;

export function goldenCases() {
  const root = seedFromName('amber-hollow');
  const s32 = seed32(root);
  const pcg = new Pcg32(deriveSeed(root, 'features', 7));
  const bytes = new Uint8Array(4096);
  for (let i = 0; i < bytes.length; i++) bytes[i] = hash2(s32, i, 0) & 0xff;
  const floats = new Float32Array(256);
  for (let i = 0; i < floats.length; i++) floats[i] = toUnit(hash2(s32, i, 1)) * 1000 - 500;
  return {
    seedFromName: Object.fromEntries(NAMES.map((n) => [n, hex(seedFromName(n))])),
    deriveSeed: {
      'root,tavu-mirel': hex(deriveSeed(root, 'tavu-mirel')),
      'root,tavu-mirel,4821,-112': hex(deriveSeed(root, 'tavu-mirel', 4821, -112)),
      'root,0': hex(deriveSeed(root, 0)),
      'root,"0"': hex(deriveSeed(root, '0')),
      'root,-9007199254740991': hex(deriveSeed(root, -9007199254740991)),
      '0,0': hex(deriveSeed(0n, 0)),
    },
    seed32: s32,
    hash2: COORDS.map(([x, y]) => hash2(s32, x, y)),
    hash3: COORDS.map(([x, y, z]) => hash3(s32, x, y, z)),
    hash2Seed0: COORDS.map(([x, y]) => hash2(0, x, y)),
    toUnit: [0, 1, 0x80000000, 0xffffffff].map(toUnit),
    pcg32: {
      nextU32: Array.from({ length: 8 }, () => pcg.nextU32()),
      nextFloat: Array.from({ length: 4 }, () => pcg.nextFloat()),
      range: Array.from({ length: 4 }, () => pcg.range(-10, 10)),
      pick: Array.from({ length: 8 }, () => pcg.pick(NAMES)),
    },
    fingerprint64: {
      empty: fingerprint64(new Uint8Array(0)),
      hashBytes4096: fingerprint64(bytes),
      float32x256: fingerprint64(new Uint8Array(floats.buffer)),
    },
  };
}
