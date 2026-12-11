// Tests first for `web-field-note-template` (#4916, design 49): every combination of present and
// absent facts gives complete sentences; the same photo gives the same note.
import type { RingSpec } from '@arcward/core';
import { dayLengthS } from '@arcward/light';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import {
  type FieldNoteFacts,
  type FieldNoteFeature,
  type FieldNoteLineage,
  type FieldNotePose,
  type FieldNoteTerrain,
  type FieldNoteWeather,
  fieldNoteFacts,
} from '@arcward/sim';
import { createWater, heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { photoNoteSeed, templateNote } from './note.ts';

type Loose<T> = { -readonly [K in keyof T]: T[K] extends string ? string : T[K] };

const FEATURE_KINDS = ['peak', 'ridge', 'canyon', 'basin', 'vista', 'shore', 'waterfall'] as const;
const HEADINGS = ['spinward', 'antispinward', 'plus-rim', 'minus-rim'] as const;
const FEATURE_NAMES = ['the Kogosho Heights', 'Mount Ubis', 'Avel Gorge'];
const LINEAGE_NAMES = ['Niholsa', 'Ormitun', 'Boke Lassu', 'Gigunli'];

function feature(i: number): FieldNoteFeature {
  return {
    kind: FEATURE_KINDS[i % FEATURE_KINDS.length],
    name: FEATURE_NAMES[i % FEATURE_NAMES.length],
    nameSeed: i,
    bearingDeg: (i * 37) % 360,
    heading: HEADINGS[i % HEADINGS.length],
    offsetDeg: i * 3 - 10,
    distanceM: [8, 205, 940, 1415, 2480, 12_000][i % 6],
  } as Loose<FieldNoteFeature> as FieldNoteFeature;
}

function lineage(i: number, animal: boolean): FieldNoteLineage {
  return {
    name: LINEAGE_NAMES[i % LINEAGE_NAMES.length],
    nameSeed: 100 + i,
    kingdom: (['flora', 'fauna', 'drifters'] as const)[animal ? 1 + (i % 2) : i % 3 === 2 ? 2 : 0],
    habitat: (['land', 'air', 'sea', 'wall'] as const)[i % 4],
    surface: (['bark', 'scale', 'fur', 'chitin', 'glassy'] as const)[i % 5],
    gait: (['sessile', 'drift', 'walk', 'crawl', 'swim', 'wing'] as const)[i % 6],
    role: i % 2 === 0 ? 'producer' : null,
    body: animal
      ? (['grazer', 'glider', 'shoaler', 'burrower', 'construct'] as const)[i % 5]
      : null,
    share: (['dominant', 'common', 'scattered'] as const)[i % 3],
  } as Loose<FieldNoteLineage> as FieldNoteLineage;
}

const TERRAINS: (FieldNoteTerrain | null)[] = [null];
for (const form of [
  'open-water',
  'shore',
  'flat',
  'rolling',
  'steep',
  'cliff',
  'foundation',
] as const) {
  for (const water of [null, 'sea', 'lake', 'river', 'stream'] as const) {
    for (const aboveGroundM of [1.7, 300]) {
      for (const material of [null, 'grass', 'rock', 'sand', 'snow', 'water', 'ash']) {
        TERRAINS.push({ form, groundM: 40, aboveGroundM, slopeDeg: 5, material, water } as never);
      }
    }
  }
}

const SUBJECTS: FieldNoteFacts['subject'][] = [
  null,
  { kind: 'ground', distanceM: 157, water: null },
  { kind: 'ground', distanceM: null, water: null },
  { kind: 'water', distanceM: 60, water: 'river' },
  { kind: 'water', distanceM: 4000, water: 'sea' },
  { kind: 'water', distanceM: null, water: null },
  { kind: 'arch', distanceM: 108_641_004, water: null },
  { kind: 'sky', distanceM: null, water: null },
];

const WEATHERS: (FieldNoteWeather | null)[] = [null];
{
  let i = 0;
  for (const sky of ['clear', 'broken', 'overcast'] as const) {
    for (const precip of ['none', 'rain', 'snow', 'dust'] as const) {
      for (const precipLevel of ['none', 'light', 'heavy'] as const) {
        for (const wind of ['calm', 'breeze', 'strong', 'gale'] as const) {
          i++;
          WEATHERS.push({
            sky,
            precip,
            precipLevel,
            wind,
            windMps: 5,
            windHeading: HEADINGS[i % 4],
            tempC: [-12, 0, 5, 31][i % 4],
            air: (['clear', 'hazy', 'thick'] as const)[i % 3],
            storm: (['none', 'near', 'overhead'] as const)[i % 3],
          } as FieldNoteWeather);
        }
      }
    }
  }
}

const STARS: { star: FieldNoteFacts['star']; eclipse: FieldNoteFacts['eclipse'] }[] = [];
for (const scheme of ['squares', 'orbital', 'artificial'] as const) {
  for (const phase of ['day', 'dawn', 'dusk', 'night'] as const) {
    for (const elevationDeg of [-4, 6, 42, 90]) {
      for (const inFrame of [false, true]) {
        for (const eclipse of ['none', 'partial', 'total'] as const) {
          STARS.push({
            star: { scheme, phase, visible: 0.5, elevationDeg, azimuthDeg: 10, inFrame },
            eclipse,
          });
        }
      }
    }
  }
}

const SEASONS = [null, 'spring-bloom', 'summer-peak', 'autumn-drift', 'winter-refuge'] as const;

const FEATURE_SETS: FieldNoteFeature[][] = [[]];
for (let n = 1; n <= 3; n++) {
  for (let k = 0; k < 7; k++) {
    FEATURE_SETS.push(Array.from({ length: n }, (_, i) => feature(k + i)));
  }
}
const LINEAGE_SETS: FieldNoteLineage[][] = [[]];
for (let n = 1; n <= 4; n++) {
  for (let k = 0; k < 6; k++) {
    LINEAGE_SETS.push(Array.from({ length: n }, (_, i) => lineage(k + i, false)));
    LINEAGE_SETS.push(Array.from({ length: n }, (_, i) => lineage(k + i, true)));
    LINEAGE_SETS.push(Array.from({ length: n }, (_, i) => lineage(k + i, i === n - 1)));
  }
}

const DIMS = {
  place: [null, { sector: 'basne-gen' }],
  province: [null, { styleId: 'bloom-downs', name: 'Bloom downs' }],
  terrain: TERRAINS,
  subject: SUBJECTS,
  features: FEATURE_SETS,
  lineages: LINEAGE_SETS,
  weather: WEATHERS,
  season: SEASONS,
  star: STARS,
} as const;
type Dim = keyof typeof DIMS;
const DIM_NAMES = Object.keys(DIMS) as Dim[];

function build(index: Record<Dim, number>): FieldNoteFacts {
  const at = <K extends Dim>(k: K) => DIMS[k][index[k] % DIMS[k].length];
  const s = at('star') as (typeof STARS)[number];
  return {
    v: 1,
    place: at('place'),
    province: at('province'),
    terrain: at('terrain'),
    subject: at('subject'),
    features: at('features'),
    lineages: at('lineages'),
    weather: at('weather'),
    season: at('season'),
    star: s.star,
    eclipse: s.eclipse,
  } as unknown as FieldNoteFacts;
}

const BAD = [
  / {2}/, // doubled space
  /\s[,.;:)]/, // space before punctuation
  /[,;:]{2}|\.\./, // doubled punctuation
  /\(\s*\)|\(\s*,/, // empty brackets
  /undefined|\bnull\b|NaN|\[object/,
  /\band and\b|\bwith and\b|, and\./,
  /\ba [aeiou]/i,
  /\ban [bcdfgjklmnpqrstvwxyz]/i,
  /\b(\w+) \1\b/i, // a word said twice
  /[,;:] *$/,
];

/** The sentences of a note. A full stop inside "1.2 km" does not end one. */
function sentencesOf(note: string): string[] {
  return note.split(/(?<=\.)\s+(?=[A-Z])/);
}

function expectWellFormed(note: string, label: string): void {
  for (const bad of BAD) expect(bad.test(note), `${label}: ${bad} in "${note}"`).toBe(false);
  const sentences = sentencesOf(note);
  expect(sentences.length, `${label}: "${note}"`).toBeGreaterThanOrEqual(2);
  expect(sentences.length, `${label}: "${note}"`).toBeLessThanOrEqual(3);
  for (const s of sentences) {
    expect(/^[A-Z]/.test(s), `${label}: "${s}"`).toBe(true);
    expect(s.endsWith('.'), `${label}: "${s}"`).toBe(true);
    expect(s.split(' ').length, `${label}: "${s}"`).toBeGreaterThanOrEqual(3);
  }
  expect(note.length, label).toBeLessThanOrEqual(480);
  expect(/^[A-Za-z0-9 ,.;:()'°-]+$/.test(note), `${label}: "${note}"`).toBe(true);
}

describe('templateNote', () => {
  it('gives complete sentences for every value of every fact, one fact at a time', () => {
    let count = 0;
    for (const base of [0, 1, 2, 3, 5, 8]) {
      for (const dim of DIM_NAMES) {
        for (let i = 0; i < DIMS[dim].length; i++) {
          const index = Object.fromEntries(DIM_NAMES.map((d) => [d, base + 1])) as Record<
            Dim,
            number
          >;
          index[dim] = i;
          const facts = build(index);
          for (let seed = 0; seed < 6; seed++) {
            expectWellFormed(templateNote(facts, seed * 7919 + i), `${dim}[${i}] base ${base}`);
            count++;
          }
        }
      }
    }
    expect(count).toBeGreaterThan(20_000);
  });

  it('gives complete sentences for combinations of present and absent facts', () => {
    // Every on/off pattern of the nine facts (512), each with several values behind it.
    let count = 0;
    for (let mask = 0; mask < 1 << DIM_NAMES.length; mask++) {
      for (let round = 0; round < 12; round++) {
        const index = {} as Record<Dim, number>;
        DIM_NAMES.forEach((d, bit) => {
          const present = (mask >> bit) & 1;
          // Index 0 is the absent value of every fact but the star, which is never absent.
          index[d] =
            present || d === 'star'
              ? 1 + ((mask * 31 + round * 17 + bit * 7) % (DIMS[d].length - 1))
              : 0;
        });
        expectWellFormed(templateNote(build(index), mask * 13 + round), `mask ${mask}/${round}`);
        count++;
      }
    }
    expect(count).toBe(6144);
  });

  it('uses the names in the facts and no others', () => {
    const index = Object.fromEntries(DIM_NAMES.map((d) => [d, 3])) as Record<Dim, number>;
    const facts = build(index);
    const known = new Set(
      [...FEATURE_NAMES, ...LINEAGE_NAMES, 'Bloom downs', 'basne-gen'].flatMap((n) => n.split(' ')),
    );
    for (let seed = 0; seed < 200; seed++) {
      const note = templateNote(facts, seed);
      // A capital inside a sentence is a name: it must come from the facts.
      for (const s of sentencesOf(note)) {
        for (const word of s
          .replace(/[^A-Za-z -]/g, '')
          .split(' ')
          .slice(1)) {
          if (/^[A-Z]/.test(word) && word !== 'C')
            expect(known.has(word), `${word} in "${note}"`).toBe(true);
        }
      }
    }
  });

  it('gives the same note for the same facts and seed, and varies its shape with the seed', () => {
    const index = Object.fromEntries(DIM_NAMES.map((d) => [d, 4])) as Record<Dim, number>;
    const facts = build(index);
    const notes = new Set<string>();
    for (let seed = 0; seed < 64; seed++) {
      const note = templateNote(facts, seed);
      expect(templateNote(structuredClone(facts), seed)).toBe(note);
      notes.add(note);
    }
    expect(notes.size).toBeGreaterThanOrEqual(8);
    // A bad seed still writes a note.
    expectWellFormed(templateNote(facts, Number.NaN), 'NaN seed');
  });
});

describe('a note for a real photo', () => {
  const ALL = { ...presets, ...cylinderPresets } as Record<string, object>;

  it('is the same every time for the same photo, on every kind of ring', () => {
    let count = 0;
    for (const preset of Object.keys(ALL)) {
      const { spec } = ringSpecFromName('amber-hollow', ALL[preset] as never) as { spec: RingSpec };
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      for (let i = 0; i < 4; i++) {
        const ts0 = (5000 + i * 977) % (spec.circumferenceM / 4096);
        const u = (i - 1.5) * spec.widthM * 0.1;
        const pose: FieldNotePose = {
          pos: { ts0, s: 0, u, h: Math.max(0, heightAt(ctx, ts0, 0, u)) + 1.7 },
          look: { yaw: i * 1.3, pitch: 0.05 },
        };
        const timeS = (i / 4) * dayLengthS(spec);
        const seed = photoNoteSeed(spec.seed, pose, timeS);
        const note = templateNote(fieldNoteFacts(ctx, pose, 69, timeS, { water }), seed);
        expectWellFormed(note, `${preset}/${i}`);
        // Again, from scratch: another context, a copy of the pose.
        const again = ringContext(spec);
        const pose2 = structuredClone(pose);
        expect(photoNoteSeed(spec.seed, pose2, timeS)).toBe(seed);
        expect(
          templateNote(
            fieldNoteFacts(again, pose2, 69, timeS, { water: createWater(again) }),
            seed,
          ),
        ).toBe(note);
        count++;
      }
    }
    expect(count).toBeGreaterThanOrEqual(24);
  });

  it('seeds differ between photos a few steps, a turn or ten minutes apart, and hold for a held camera', () => {
    const pose: FieldNotePose = {
      pos: { ts0: 5000, s: 10, u: 20, h: 30 },
      look: { yaw: 1, pitch: 0 },
    };
    const seed = photoNoteSeed(123n, pose, 1000);
    expect(photoNoteSeed(123n, { ...pose, pos: { ...pose.pos, s: 30 } }, 1000)).not.toBe(seed);
    expect(photoNoteSeed(123n, { ...pose, look: { yaw: 1.2, pitch: 0 } }, 1000)).not.toBe(seed);
    expect(photoNoteSeed(123n, pose, 1600)).not.toBe(seed);
    expect(photoNoteSeed(123n, pose, 1001)).toBe(seed);
    expect(photoNoteSeed(123n, { ...pose, pos: { ...pose.pos, s: 10.4 } }, 1000)).toBe(seed);
    expect(photoNoteSeed(124n, pose, 1000)).not.toBe(seed);
    expect(photoNoteSeed(123n, null as never, Number.NaN)).toBeGreaterThanOrEqual(0);
  });
});
