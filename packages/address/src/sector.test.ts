import { describe, expect, it } from 'vitest';
import { decodeSector, encodeSector, SECTOR_I_LIMIT, SECTOR_J_LIMIT } from './sector.ts';
import { SYLLABLE_COUNT, splitSyllables, syllable } from './syllables.ts';
import { seeded } from './test-rand.ts';

describe('syllable table', () => {
  it('has 375 distinct syllables that split back to themselves', () => {
    expect(SYLLABLE_COUNT).toBe(375);
    const all = new Set<string>();
    for (let d = 0; d < SYLLABLE_COUNT; d++) {
      const s = syllable(d);
      all.add(s);
      expect(splitSyllables(s)).toEqual([d]);
    }
    expect(all.size).toBe(375);
  });

  it('splits words with codas before onsets and at the end', () => {
    expect(splitSyllables('mirel')?.length).toBe(2);
    expect(splitSyllables('tanra')?.length).toBe(2);
    expect(splitSyllables('tana')?.length).toBe(2);
    expect(splitSyllables('ata')).toBeNull();
    expect(splitSyllables('tak')).toBeNull();
    expect(splitSyllables('tanr')).toBeNull();
    expect(splitSyllables('')).toBeNull();
  });
});

describe('sector words', () => {
  it('decodes the example from 07', () => {
    const ij = decodeSector('tavu-mirel');
    expect(ij).not.toBeNull();
    const [i, j] = ij as [number, number];
    expect(encodeSector(i, j)).toBe('tavu-mirel');
  });

  it('round trips edge values', () => {
    const is = [0, 1, 374, 375, 376, 140999, 141000, 2 ** 31, SECTOR_I_LIMIT - 1];
    const js = [0, 1, 15, 16, 23, 24, 8811, 8812, SECTOR_J_LIMIT - 1];
    for (const i of is) {
      for (const j of js) {
        expect(decodeSector(encodeSector(i, j))).toEqual([i, j]);
      }
    }
  });

  it('round trips 100k random values', () => {
    const rand = seeded(12);
    for (let n = 0; n < 100_000; n++) {
      const i = Math.floor(rand() * SECTOR_I_LIMIT);
      const j = Math.floor(rand() * SECTOR_J_LIMIT);
      const name = encodeSector(i, j);
      if (decodeSector(name)?.[0] !== i || decodeSector(name)?.[1] !== j) {
        expect.fail(`${i},${j} -> ${name} -> ${decodeSector(name)}`);
      }
    }
  });

  it('keeps names short for realistic grids', () => {
    // A great ring of ~1e9 km has ~1e5 sectors of 10,000 km along it and ~100 across.
    expect(encodeSector(99_999, 99)).toMatch(/^[a-z]{4,6}-[a-z]{4,6}$/);
    expect(encodeSector(SECTOR_I_LIMIT - 1, SECTOR_J_LIMIT - 1).length).toBeLessThanOrEqual(24);
  });

  it('is case and space tolerant', () => {
    expect(decodeSector(' Tavu-Mirel ')).toEqual(decodeSector('tavu-mirel'));
  });

  it('rejects out of range indices', () => {
    expect(() => encodeSector(-1, 0)).toThrow(RangeError);
    expect(() => encodeSector(SECTOR_I_LIMIT, 0)).toThrow(RangeError);
    expect(() => encodeSector(0, SECTOR_J_LIMIT)).toThrow(RangeError);
    expect(() => encodeSector(1.5, 0)).toThrow(RangeError);
  });

  it('rejects malformed names', () => {
    for (const bad of ['', 'tavu', 'tavu-mirel-ka', 'tavu--mirel', 'tavx-mirel', 'gelozudube-ba']) {
      expect(decodeSector(bad)).toBeNull();
    }
  });

  it('detects most single-letter typos with the check value', () => {
    const rand = seeded(7);
    let tried = 0;
    let caught = 0;
    for (let n = 0; n < 5000; n++) {
      const name = encodeSector(Math.floor(rand() * 200_000), Math.floor(rand() * 200));
      const k = Math.floor(rand() * name.length);
      if (name[k] === '-') continue;
      const letters = 'abdefghiklmnoprstuvz';
      const swap = letters[Math.floor(rand() * letters.length)] ?? 'a';
      if (swap === name[k]) continue;
      tried++;
      if (decodeSector(name.slice(0, k) + swap + name.slice(k + 1)) === null) caught++;
    }
    // Invalid syllables are always caught; valid-looking ones fail the check 15 times in 16.
    expect(caught / tried).toBeGreaterThan(0.93);
  });

  it('detects swapped words', () => {
    const rand = seeded(3);
    let caught = 0;
    for (let n = 0; n < 1000; n++) {
      const [a, b] = encodeSector(Math.floor(rand() * 1e5), Math.floor(rand() * 100)).split('-');
      if (decodeSector(`${b}-${a}`) === null) caught++;
    }
    expect(caught).toBeGreaterThan(900);
  });
});
