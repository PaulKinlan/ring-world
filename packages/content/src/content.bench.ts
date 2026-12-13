// Pure-TS benchmark suite for @arcward/content (#5641).
// Stage 0 / Stage 1 (Design 70): frozen JSON catalog indexing, species/province table lookup,
// deterministic seed selection, and schema validation run in pure JS/TS (`JS_WINS` / `SKIP`).
import type { RingClass, StarClass } from '@arcward/core';
import { expect, test } from 'vitest';
import {
  autumnColourOf,
  leafHabitOf,
  material,
  materials,
  plantSpecies,
  plantSpeciesFor,
  provinceStyles,
  ringClass,
  ringClasses,
  starClass,
  starClasses,
  validate,
  waterLookFor,
  waterLooks,
} from './index.ts';

const RING_IDS: readonly RingClass[] = ringClasses.map((r) => r.id);
const STAR_IDS: readonly StarClass[] = starClasses.map((s) => s.id);
const MAT_KEYS: readonly string[] = materials.map((m) => m.key);
const PROV_IDS: readonly string[] = provinceStyles.map((p) => p.id);
const PROV_LIST = provinceStyles;
const SPECIES = plantSpecies();

// Precompute deterministic 32-bit hashes for seed-indexed catalog selection benchmark.
const SELECT_N = 4096;
const SEED_INDICES = new Uint32Array(SELECT_N);
{
  let h = 0x1357_9bdf;
  for (let i = 0; i < SELECT_N; i++) {
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
    h = (h + 0x9e3779b9) >>> 0;
    SEED_INDICES[i] = h;
  }
}

let sink = 0;

test('content: catalog lookups (ringClass, starClass, material, waterLookFor, plantSpeciesFor)', async ({
  bench,
}) => {
  const _ringClass = ringClass;
  const _starClass = starClass;
  const _material = material;
  const _waterLookFor = waterLookFor;
  const _plantSpeciesFor = plantSpeciesFor;
  const _leafHabitOf = leafHabitOf;
  const _autumnColourOf = autumnColourOf;

  const bRingStarMat = bench('ringClass + starClass + material (1024)', () => {
    let acc = 0;
    for (let i = 0; i < 1024; i++) {
      const rc = _ringClass(RING_IDS[i % RING_IDS.length] as RingClass);
      const sc = _starClass(STAR_IDS[i % STAR_IDS.length] as StarClass);
      const mt = _material(MAT_KEYS[i % MAT_KEYS.length] as string);
      acc += rc.reference.radiusM + sc.temperatureK + mt.id;
    }
    sink += acc;
  });

  const bWaterLook = bench('waterLookFor (2048)', () => {
    let acc = 0;
    for (let i = 0; i < 2048; i++) {
      const wl = _waterLookFor(PROV_IDS[i % PROV_IDS.length] as string);
      acc += wl.roughness + wl.waveScale;
    }
    sink += acc;
  });

  const bPlantLookup = bench('plantSpeciesFor + leafHabitOf + autumnColourOf (2048)', () => {
    let acc = 0;
    for (let i = 0; i < 2048; i++) {
      const indices = _plantSpeciesFor(PROV_IDS[i % PROV_IDS.length] as string);
      const spIdx = indices[i % indices.length] ?? 0;
      const sp = SPECIES[spIdx];
      if (sp) {
        const habit = _leafHabitOf(sp);
        const col = _autumnColourOf(sp);
        acc += habit.length + col[0];
      }
    }
    sink += acc;
  });

  const r = await bench.compare(bRingStarMat, bWaterLook, bPlantLookup, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const rsmNs = (r.get('ringClass + starClass + material (1024)').latency.mean * 1e6) / 1024;
  const waterNs = (r.get('waterLookFor (2048)').latency.mean * 1e6) / 2048;
  const plantNs =
    (r.get('plantSpeciesFor + leafHabitOf + autumnColourOf (2048)').latency.mean * 1e6) / 2048;
  console.log(
    `[content-lookup] ring+star+mat=${rsmNs.toFixed(1)} ns waterLookFor=${waterNs.toFixed(1)} ns plant+habit+autumn=${plantNs.toFixed(1)} ns verdict=JS_WINS`,
  );
  expect(waterLooks().length).toBeGreaterThan(0);
  expect(Number.isFinite(sink)).toBe(true);
});

test('content: deterministic seed selection & full manifest validation', async ({ bench }) => {
  const _plantSpeciesFor = plantSpeciesFor;
  const _validate = validate;

  const bSeedSelect = bench('deterministic province+species selection (4096)', () => {
    let acc = 0;
    const pLen = PROV_LIST.length;
    for (let i = 0; i < SELECT_N; i++) {
      const h = SEED_INDICES[i] as number;
      const prov = PROV_LIST[h % pLen];
      if (prov) {
        const indices = _plantSpeciesFor(prov.id);
        const sp = SPECIES[indices[(h >>> 8) % indices.length] ?? 0];
        acc += prov.heightAmplitudeM + (sp ? sp.densityPerHa : 0);
      }
    }
    sink += acc;
  });

  const bValidate = bench('validate() full catalog + water schema', () => {
    const issues = _validate();
    sink += issues.length;
  });

  const r = await bench.compare(bSeedSelect, bValidate, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  const selNs =
    (r.get('deterministic province+species selection (4096)').latency.mean * 1e6) / SELECT_N;
  const valUs = r.get('validate() full catalog + water schema').latency.mean * 1e3;
  console.log(
    `[content-manifest] seedSelect=${selNs.toFixed(1)} ns/pick validateAll=${valUs.toFixed(1)} us/pass verdict=JS_WINS`,
  );
  expect(validate()).toHaveLength(0);
  expect(Number.isFinite(sink)).toBe(true);
});
