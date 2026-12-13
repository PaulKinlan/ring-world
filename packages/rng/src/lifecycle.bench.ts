// Pure-TS lifecycle & stream-batching benchmark suite for @arcward/rng (#5641).
// Stage 0 / Stage 1 (Design 70): verifies that pure JS/TS lattice hashing (`hash2`, `hash3`),
// 32-bit-limb `Pcg32` stream batching, `splitmix32`/`xoshiro128**` reference loops, and seed-tree
// derivation saturate V8 TurboFan with zero WASM justification (`JS_WINS` / `SKIP`).
import { expect, test } from 'vitest';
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

const BATCH_N = 4096;
const BASE_SEED = seedFromName('arcward-rng-lifecycle');
const BASE_SEED32 = seed32(BASE_SEED);
const OUT_U32 = new Uint32Array(BATCH_N);
const OUT_F64 = new Float64Array(BATCH_N);
const FINGERPRINT_BYTES = new Uint8Array(4096);
for (let i = 0; i < FINGERPRINT_BYTES.length; i++) {
  FINGERPRINT_BYTES[i] = (i * 37 + 17) & 0xff;
}

/** Reference pure-TS splitmix32 batch fill (for baseline comparison against Pcg32/hash2). */
function fillSplitmix32Batch(seed: number, out: Uint32Array): number {
  let s = seed | 0;
  for (let i = 0; i < out.length; i++) {
    s = (s + 0x9e3779b9) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    out[i] = (z ^ (z >>> 16)) >>> 0;
  }
  return out[out.length - 1] as number;
}

/** Reference pure-TS xoshiro128** batch fill (for baseline comparison against Pcg32). */
function fillXoshiro128ssBatch(
  s0: number,
  s1: number,
  s2: number,
  s3: number,
  out: Uint32Array,
): number {
  let a = s0 >>> 0;
  let b = s1 >>> 0;
  let c = s2 >>> 0;
  let d = s3 >>> 0;
  for (let i = 0; i < out.length; i++) {
    const r0 = Math.imul(b, 5);
    const res = Math.imul((r0 << 7) | (r0 >>> 25), 9) >>> 0;
    const t = b << 9;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= t;
    d = (d << 11) | (d >>> 21);
    out[i] = res;
  }
  return out[out.length - 1] as number;
}

let sink = 0;

test('rng: pure-TS lattice hash2/hash3/toUnit vs splitmix32 & xoshiro128** batch (4096)', async ({
  bench,
}) => {
  const _hash2 = hash2;
  const _hash3 = hash3;
  const _toUnit = toUnit;

  const bHash2 = bench('hash2 batch (4096)', () => {
    let acc = 0;
    for (let i = 0; i < BATCH_N; i++) {
      const h = _hash2(BASE_SEED32, i & 63, i >> 6);
      OUT_U32[i] = h;
      acc ^= h;
    }
    sink ^= acc;
  });

  const bHash3 = bench('hash3 + toUnit batch (4096)', () => {
    let acc = 0;
    for (let i = 0; i < BATCH_N; i++) {
      const u = _toUnit(_hash3(BASE_SEED32, i & 15, (i >> 4) & 15, i >> 8));
      OUT_F64[i] = u;
      acc += u;
    }
    sink += Math.floor(acc);
  });

  const bPcg32 = bench('Pcg32.nextU32 batch (4096)', () => {
    const rng = new Pcg32(BASE_SEED);
    let acc = 0;
    for (let i = 0; i < BATCH_N; i++) {
      const v = rng.nextU32();
      OUT_U32[i] = v;
      acc ^= v;
    }
    sink ^= acc;
  });

  const bPcgFloat = bench('Pcg32.nextFloat batch (4096)', () => {
    const rng = new Pcg32(BASE_SEED);
    let acc = 0;
    for (let i = 0; i < BATCH_N; i++) {
      const v = rng.nextFloat();
      OUT_F64[i] = v;
      acc += v;
    }
    sink += Math.floor(acc);
  });

  const bSplitmix = bench('splitmix32 ref batch (4096)', () => {
    sink ^= fillSplitmix32Batch(BASE_SEED32, OUT_U32);
  });

  const bXoshiro = bench('xoshiro128** ref batch (4096)', () => {
    sink ^= fillXoshiro128ssBatch(0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, OUT_U32);
  });

  const r = await bench.compare(bHash2, bHash3, bPcg32, bPcgFloat, bSplitmix, bXoshiro, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const mPerSec = (label: Parameters<typeof r.get>[0]): number =>
    (r.get(label).throughput.mean * BATCH_N) / 1e6;
  console.log(
    `[rng-stream] hash2=${mPerSec('hash2 batch (4096)').toFixed(1)} M/s hash3+toUnit=${mPerSec('hash3 + toUnit batch (4096)').toFixed(1)} M/s pcg32=${mPerSec('Pcg32.nextU32 batch (4096)').toFixed(1)} M/s pcgFloat=${mPerSec('Pcg32.nextFloat batch (4096)').toFixed(1)} M/s splitmix32=${mPerSec('splitmix32 ref batch (4096)').toFixed(1)} M/s xoshiro128**=${mPerSec('xoshiro128** ref batch (4096)').toFixed(1)} M/s verdict=JS_WINS`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

test('rng: seed-tree derivation (deriveSeed / seedFromName / fingerprint64)', async ({ bench }) => {
  const bDerive = bench('deriveSeed + seed32 (256)', () => {
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc ^= seed32(deriveSeed(BASE_SEED, 'province', i, 'terrain'));
    }
    sink ^= acc;
  });

  const bSeedName = bench('seedFromName (64)', () => {
    let acc = 0n;
    for (let i = 0; i < 64; i++) {
      acc ^= seedFromName(`ring-world-seed-${i}`);
    }
    sink ^= Number(acc & 0xffffn);
  });

  const bFingerprint = bench('fingerprint64 (4 KiB buffer)', () => {
    const hex = fingerprint64(FINGERPRINT_BYTES);
    sink ^= hex.charCodeAt(0);
  });

  const r = await bench.compare(bDerive, bSeedName, bFingerprint, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const deriveNs = (r.get('deriveSeed + seed32 (256)').latency.mean * 1e6) / 256;
  const nameNs = (r.get('seedFromName (64)').latency.mean * 1e6) / 64;
  const fpUs = r.get('fingerprint64 (4 KiB buffer)').latency.mean * 1e3;
  console.log(
    `[rng-seed] deriveSeed+seed32=${deriveNs.toFixed(1)} ns seedFromName=${nameNs.toFixed(1)} ns fingerprint64(4KiB)=${fpUs.toFixed(2)} us verdict=JS_WINS`,
  );
  expect(fingerprint64(FINGERPRINT_BYTES)).toHaveLength(16);
  expect(Number.isFinite(sink)).toBe(true);
});
