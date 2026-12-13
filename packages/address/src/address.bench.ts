// Pure-TS benchmark suite for @arcward/address (#5641).
// Stage 0 / Stage 1 (Design 70): URL parsing, sector syllable encoding/decoding, canonicalization,
// and slug/name derivation are string- and regex-bound with sub-microsecond latency (`JS_WINS`).
import type { WorldAddress } from '@arcward/core';
import { Pcg32, seedFromName } from '@arcward/rng';
import { expect, test } from 'vitest';
import {
  dateOfDay,
  decodeSector,
  encodeSector,
  featureName,
  formatAddress,
  normaliseRingName,
  parseAddress,
  randomRingName,
  ringOfTheDay,
  toSharedAddress,
} from './index.ts';

const SAMPLE_URLS = [
  'https://arcward.app/r/amber-arch/tavu-mirel?c=great&l=squares&g=0.98&w=1600&t=0.25&h=142.5&f=clouds,shadows',
  'https://arcward.app/w/stillwater-ring/tavu-mirel?c=bishop&ends=caps&bands=6&l=artificial&day=12h&gen=oneill-banded-v1',
  'https://arcward.app/r/Crimson%20Horizon/tavu-mirel?c=orbital&l=orbital&t=0.731&h=18.2',
  '/r/pale-crown/tavu-mirel?c=small&r=50000&o=0.35&flags=hifi,weather',
  'https://arcward.app/r/iron-equator?c=tuned&l=squares&x=123.5&y=-42.25',
  'https://arcward.app/r/cobalt-orbit/tavu-mirel?c=great&t=0.5&f=daylight',
  'https://arcward.app/w/glass-meridian/tavu-mirel?c=bishop&g=1&w=32&day=24h',
  'https://arcward.app/r/red-arch/tavu-mirel?c=great&l=squares&t=0.125&h=270',
] as const;

const PARSED_ADDRESSES: WorldAddress[] = SAMPLE_URLS.map((u) => {
  const parsed = parseAddress(u);
  if ('error' in parsed) throw new Error(`fixture URL failed to parse: ${u} (${parsed.error})`);
  return parsed;
});

const SECTOR_N = 1024;
const SECTOR_COORDS: [number, number][] = [];
const SECTOR_NAMES: string[] = [];
{
  const rng = new Pcg32(seedFromName('address-bench-sectors'));
  for (let k = 0; k < SECTOR_N; k++) {
    const i = rng.nextU32() & 0x00ff_ffff;
    const j = (rng.nextU32() & 0x3fff) - 0x2000;
    SECTOR_COORDS.push([i, j]);
    SECTOR_NAMES.push(encodeSector(i, j));
  }
}

const RAW_RING_NAMES = [
  '  Amber Arch!!  ',
  'Crimson---Horizon_2026',
  'Stillwater Ring',
  'GLASS MERIDIAN',
  'pale.crown/north',
  'Iron  Equator',
  'Cobalt_Orbit',
  'Red--Arch',
] as const;

const DAILY_DATES: string[] = [];
for (let k = 0; k < 64; k++) {
  DAILY_DATES.push(dateOfDay(20_400 + k));
}

const FEATURE_KINDS = ['peak', 'ridge', 'canyon', 'basin', 'vista', 'shore', 'waterfall'] as const;

let sink = 0;

test('address: URL parse, canonical format & shared-toggle throughput', async ({ bench }) => {
  const _parseAddress = parseAddress;
  const _formatAddress = formatAddress;
  const _toSharedAddress = toSharedAddress;

  const bParse = bench('parseAddress (8 URLs)', () => {
    let acc = 0;
    for (let i = 0; i < SAMPLE_URLS.length; i++) {
      const parsed = _parseAddress(SAMPLE_URLS[i] as string);
      if (!('error' in parsed)) acc += parsed.ring.length + parsed.flags.length;
    }
    sink += acc;
  });

  const bFormat = bench('formatAddress (8 addresses)', () => {
    let acc = 0;
    for (let i = 0; i < PARSED_ADDRESSES.length; i++) {
      acc += _formatAddress(PARSED_ADDRESSES[i] as WorldAddress).length;
    }
    sink += acc;
  });

  const bShared = bench('toSharedAddress + formatAddress (8)', () => {
    let acc = 0;
    for (let i = 0; i < PARSED_ADDRESSES.length; i++) {
      const shared = _toSharedAddress(PARSED_ADDRESSES[i] as WorldAddress);
      acc += _formatAddress(shared).length;
    }
    sink += acc;
  });

  const r = await bench.compare(bParse, bFormat, bShared, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const parseUs = (r.get('parseAddress (8 URLs)').latency.mean * 1e3) / SAMPLE_URLS.length;
  const formatUs =
    (r.get('formatAddress (8 addresses)').latency.mean * 1e3) / PARSED_ADDRESSES.length;
  const sharedUs =
    (r.get('toSharedAddress + formatAddress (8)').latency.mean * 1e3) / PARSED_ADDRESSES.length;
  console.log(
    `[address-url] parse=${parseUs.toFixed(2)} us/url format=${formatUs.toFixed(2)} us/url shared+format=${sharedUs.toFixed(2)} us/url verdict=JS_WINS`,
  );
  expect(sink).toBeGreaterThan(0);
});

test('address: sector encode/decode, slug normalisation & name derivation', async ({ bench }) => {
  const _encodeSector = encodeSector;
  const _decodeSector = decodeSector;
  const _normaliseRingName = normaliseRingName;
  const _featureName = featureName;
  const _ringOfTheDay = ringOfTheDay;
  const _randomRingName = randomRingName;

  const bEncode = bench('encodeSector (1024)', () => {
    let acc = 0;
    for (let k = 0; k < SECTOR_N; k++) {
      const [i, j] = SECTOR_COORDS[k] as [number, number];
      acc += _encodeSector(i, j).length;
    }
    sink += acc;
  });

  const bDecode = bench('decodeSector (1024)', () => {
    let acc = 0;
    for (let k = 0; k < SECTOR_N; k++) {
      const pair = _decodeSector(SECTOR_NAMES[k] as string);
      if (pair) acc += pair[0] + pair[1];
    }
    sink += acc;
  });

  const bNorm = bench('normaliseRingName (64x8)', () => {
    let acc = 0;
    for (let rep = 0; rep < 64; rep++) {
      for (let k = 0; k < RAW_RING_NAMES.length; k++) {
        acc += _normaliseRingName(RAW_RING_NAMES[k] as string).length;
      }
    }
    sink += acc;
  });

  const bFeature = bench('featureName (256)', () => {
    let acc = 0;
    for (let k = 0; k < 256; k++) {
      acc += _featureName(FEATURE_KINDS[k % FEATURE_KINDS.length] as string, k * 1.6180339).length;
    }
    sink += acc;
  });

  const bDaily = bench('randomRingName + ringOfTheDay (64)', () => {
    const rng = new Pcg32(seedFromName('address-daily-bench'));
    const nextUnit = (): number => rng.nextFloat();
    let acc = 0;
    for (let k = 0; k < 64; k++) {
      const daily = _ringOfTheDay(DAILY_DATES[k] as string);
      const rnd = _randomRingName(nextUnit);
      acc += daily.ring.length + rnd.length;
    }
    sink += acc;
  });

  const r = await bench.compare(bEncode, bDecode, bNorm, bFeature, bDaily, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const encNs = (r.get('encodeSector (1024)').latency.mean * 1e6) / SECTOR_N;
  const decNs = (r.get('decodeSector (1024)').latency.mean * 1e6) / SECTOR_N;
  const normNs =
    (r.get('normaliseRingName (64x8)').latency.mean * 1e6) / (64 * RAW_RING_NAMES.length);
  const featNs = (r.get('featureName (256)').latency.mean * 1e6) / 256;
  const dailyNs = (r.get('randomRingName + ringOfTheDay (64)').latency.mean * 1e6) / 64;
  console.log(
    `[address-codec] encodeSector=${encNs.toFixed(1)} ns decodeSector=${decNs.toFixed(1)} ns normalise=${normNs.toFixed(1)} ns featureName=${featNs.toFixed(1)} ns daily+random=${dailyNs.toFixed(1)} ns verdict=JS_WINS`,
  );
  expect(sink).toBeGreaterThan(0);
});
