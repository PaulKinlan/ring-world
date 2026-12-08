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
  ])('%s -> %s', (input, out) => {
    expect(normaliseRingName(input)).toBe(out);
  });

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
});
