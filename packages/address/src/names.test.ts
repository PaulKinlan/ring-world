import { describe, expect, it } from 'vitest';
import { normaliseRingName, randomRingName } from './names.ts';
import { seeded } from './test-rand.ts';

describe('normaliseRingName', () => {
  it.each([
    ['amber-hollow', 'amber-hollow'],
    ['Amber Hollow', 'amber-hollow'],
    ["Paul's First Ring", 'pauls-first-ring'],
    ['  amber   hollow  ', 'amber-hollow'],
    ['amber--hollow', 'amber-hollow'],
    ['amber_hollow!', 'amber-hollow'],
    ['-amber-', 'amber'],
    ['42', '42'],
    ['Éclair Ñandú', 'eclair-nandu'],
    ['東京 リング', '東京-リング'],
    ['!!!', ''],
    ['कि', 'कि'],
    ['क', 'क'],
    ['a!\u0301', 'a'],
    ['क!ि', 'क'],
    ['Ring❤️', 'ring'],
    ['❤️', ''],
    ['İstanbul', 'istanbul'],
  ])('%s -> %s', (input, out) => {
    expect(normaliseRingName(input)).toBe(out);
  });

  it('is idempotent over random mixed-script strings', () => {
    const pool = [
      'a',
      'B',
      'é',
      '\u0301',
      'क',
      '\u093f',
      'ガ',
      '\u3099',
      '!',
      ' ',
      '-',
      '_',
      '❤',
      '\ufe0f',
      '7',
      'İ',
      'ß',
      'Å',
    ];
    const rand = seeded(5);
    for (let n = 0; n < 20_000; n++) {
      const len = 1 + Math.floor(rand() * 8);
      let s = '';
      for (let k = 0; k < len; k++) s += pool[Math.floor(rand() * pool.length)];
      const once = normaliseRingName(s);
      expect(normaliseRingName(once), JSON.stringify(s)).toBe(once);
      expect(once).not.toMatch(/^\p{M}|-\p{M}/u);
    }
    // 40k Unicode normalisations take ~140 ms alone but passed 5 s when every package's tests
    // ran at once on CI (#225); matches address.test.ts and testkit's 60 s limit.
  }, 60_000);

  it('is idempotent', () => {
    for (const s of ["Paul's  First__Ring", 'Éclair', 'a - b - c']) {
      const n = normaliseRingName(s);
      expect(normaliseRingName(n)).toBe(n);
    }
  });
});

describe('randomRingName', () => {
  it('gives two or three normalised pronounceable words', () => {
    const rand = seeded(1);
    const seen = new Set<string>();
    for (let n = 0; n < 2000; n++) {
      const name = randomRingName(rand);
      expect(name).toMatch(/^[a-z]+(-[a-z]+){1,2}$/);
      expect(normaliseRingName(name)).toBe(name);
      seen.add(name);
    }
    expect(seen.size).toBe(2000);
  });

  it('is deterministic for a given random source', () => {
    expect(randomRingName(seeded(9))).toBe(randomRingName(seeded(9)));
  });

  it('guards non-finite or out-of-range random values without producing undefined words (#827)', () => {
    for (const bad of [
      () => Number.NaN,
      () => Number.POSITIVE_INFINITY,
      () => Number.NEGATIVE_INFINITY,
      () => -0.5,
      () => 1,
      () => 2,
    ]) {
      const name = randomRingName(bad);
      expect(name).toMatch(/^[a-z]+(-[a-z]+){1,2}$/);
      expect(normaliseRingName(name)).toBe(name);
    }
  });
});
