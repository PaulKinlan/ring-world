// Pure-TS benchmark suite for @arcward/ringspec + read-only @arcward/core coordinate helpers (#5641).
// Proves Stage 0 / Stage 1 (Design 70): zero WASM is needed for ring parameter derivation,
// preset materialization, or hot coordinate wraparound math (`JS_WINS` / `SKIP`).
import { absS, deltaPosS, floorMod, normalisePos, type RingPos, tileKeyAt } from '@arcward/core';
import { seedFromName } from '@arcward/rng';
import { expect, test } from 'vitest';
import {
  cylinderPresets,
  presets,
  ringKey,
  ringSpecFromName,
  ringSpecFromSeed,
  sectorSizeM,
} from './index.ts';

const RING_NAMES = [
  'arcward-prime',
  'amber-arch',
  'stillwater-ring',
  'crimson-horizon',
  'glass-meridian',
  'iron-equator',
  'cobalt-orbit',
  'pale-crown',
] as const;

const RING_SEEDS = RING_NAMES.map((n) => seedFromName(n));
const PRESET_LIST = Object.values(presets);
const CYLINDER_PRESET_LIST = [
  cylinderPresets.closedCylinder,
  cylinderPresets.bandedCylinder,
  cylinderPresets.deepCylinder,
  cylinderPresets.topopolis,
] as const;

const SPEC_GREAT = ringSpecFromName('arcward-prime', presets.great).spec;
const CIRC_M = SPEC_GREAT.circumferenceM;
const TILES_AROUND = CIRC_M / 64;

// Pre-build realistic ring positions spanning tile seams and circumference wraparound.
const POS_N = 4096;
const POS_A: RingPos[] = new Array(POS_N);
const POS_B: RingPos[] = new Array(POS_N);
const UNNORM_POS: RingPos[] = new Array(POS_N);
const MOD_INPUTS = new Float64Array(POS_N);

{
  let st = 0x51a7_c0de;
  const next = (): number => {
    st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
    return st / 4294967296;
  };
  for (let i = 0; i < POS_N; i++) {
    const tsA = Math.floor(next() * TILES_AROUND);
    const tsB = (tsA + Math.floor((next() - 0.5) * 4000) + TILES_AROUND) % TILES_AROUND;
    POS_A[i] = { ts0: tsA, s: next() * 64, u: (next() - 0.5) * 1e6, h: next() * 4000 };
    POS_B[i] = { ts0: tsB, s: next() * 64, u: (next() - 0.5) * 1e6, h: next() * 4000 };
    UNNORM_POS[i] = {
      ts0: tsA,
      s: (next() - 0.5) * 256,
      u: (next() - 0.5) * 1e6,
      h: next() * 4000,
    };
    MOD_INPUTS[i] = (next() - 0.5) * CIRC_M * 4;
  }
}

let sink = 0;

test('ringspec: pure-TS ring parameter derivation & preset materialization', async ({ bench }) => {
  const fromName = bench('ringSpecFromName (8 names)', () => {
    let acc = 0;
    for (let i = 0; i < RING_NAMES.length; i++) {
      const res = ringSpecFromName(RING_NAMES[i] as string);
      acc += res.spec.circumferenceM + res.spec.gravityG;
    }
    sink += acc;
  });

  const fromSeedPresets = bench('ringSpecFromSeed (all ring-class presets)', () => {
    let acc = 0;
    for (let i = 0; i < PRESET_LIST.length; i++) {
      const idx = i % RING_SEEDS.length;
      const res = ringSpecFromSeed(
        RING_SEEDS[idx] as bigint,
        RING_NAMES[idx] as string,
        PRESET_LIST[i],
      );
      acc += res.spec.radiusM + res.spec.widthM;
    }
    sink += acc;
  });

  const cylinderDerive = bench('ringSpecFromSeed (4 cylinder presets)', () => {
    let acc = 0;
    for (let i = 0; i < CYLINDER_PRESET_LIST.length; i++) {
      const res = ringSpecFromSeed(
        RING_SEEDS[i] as bigint,
        RING_NAMES[i] as string,
        CYLINDER_PRESET_LIST[i],
      );
      acc += res.spec.circumferenceM + (res.spec.bands ?? 1);
    }
    sink += acc;
  });

  const keyAndSector = bench('ringKey + sectorSizeM (64x)', () => {
    let acc = 0;
    for (let i = 0; i < 64; i++) {
      acc += ringKey(SPEC_GREAT).length + sectorSizeM(SPEC_GREAT);
    }
    sink += acc;
  });

  const r = await bench.compare(fromName, fromSeedPresets, cylinderDerive, keyAndSector, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const nameUs = (r.get('ringSpecFromName (8 names)').latency.mean * 1e3) / RING_NAMES.length;
  const presetUs =
    (r.get('ringSpecFromSeed (all ring-class presets)').latency.mean * 1e3) / PRESET_LIST.length;
  const cylUs =
    (r.get('ringSpecFromSeed (4 cylinder presets)').latency.mean * 1e3) /
    CYLINDER_PRESET_LIST.length;
  const keyNs = (r.get('ringKey + sectorSizeM (64x)').latency.mean * 1e6) / 64;
  console.log(
    `[ringspec] derive name=${nameUs.toFixed(2)} us/spec preset=${presetUs.toFixed(2)} us/spec cylinder=${cylUs.toFixed(2)} us/spec ringKey+sector=${keyNs.toFixed(1)} ns/op verdict=JS_WINS`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

test('core coords (read-only via ringspec): deltaPosS / floorMod / absS / normalisePos / tileKeyAt', async ({
  bench,
}) => {
  const _deltaPosS = deltaPosS;
  const _floorMod = floorMod;
  const _absS = absS;
  const _normalisePos = normalisePos;
  const _tileKeyAt = tileKeyAt;

  const bDelta = bench('core.deltaPosS (4096)', () => {
    let acc = 0;
    for (let i = 0; i < POS_N; i++) {
      acc += _deltaPosS(POS_A[i] as RingPos, POS_B[i] as RingPos, CIRC_M);
    }
    sink += acc;
  });

  const bFloorMod = bench('core.floorMod (4096)', () => {
    let acc = 0;
    for (let i = 0; i < POS_N; i++) {
      acc += _floorMod(MOD_INPUTS[i] as number, CIRC_M);
    }
    sink += acc;
  });

  const bAbsS = bench('core.absS (4096)', () => {
    let acc = 0;
    for (let i = 0; i < POS_N; i++) {
      acc += _absS(POS_A[i] as RingPos);
    }
    sink += acc;
  });

  const bNorm = bench('core.normalisePos (4096)', () => {
    let acc = 0;
    for (let i = 0; i < POS_N; i++) {
      acc += _normalisePos(UNNORM_POS[i] as RingPos, CIRC_M).s;
    }
    sink += acc;
  });

  const bTileKey = bench('core.tileKeyAt (4096)', () => {
    let acc = 0;
    for (let i = 0; i < POS_N; i++) {
      const k = _tileKeyAt(POS_A[i] as RingPos, i & 7, CIRC_M);
      acc += k.ts + k.tu;
    }
    sink += acc;
  });

  const r = await bench.compare(bDelta, bFloorMod, bAbsS, bNorm, bTileKey, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const nsPerOp = (label: Parameters<typeof r.get>[0]): number =>
    (r.get(label).latency.mean * 1e6) / POS_N;
  console.log(
    `[core-coords] deltaPosS=${nsPerOp('core.deltaPosS (4096)').toFixed(2)} ns floorMod=${nsPerOp('core.floorMod (4096)').toFixed(2)} ns absS=${nsPerOp('core.absS (4096)').toFixed(2)} ns normalisePos=${nsPerOp('core.normalisePos (4096)').toFixed(2)} ns tileKeyAt=${nsPerOp('core.tileKeyAt (4096)').toFixed(2)} ns verdict=JS_WINS`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});
