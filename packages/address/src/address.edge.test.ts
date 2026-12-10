import type { WorldAddress } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  formatAddress,
  isSharedAddress,
  parseAddress,
  toggleSharedAddress,
  toSharedAddress,
  toUntouchedAddress,
} from './address.ts';
import { featureName } from './feature-names.ts';
import { normaliseRingName, randomRingName } from './names.ts';
import { decodeSector } from './sector.ts';
import { splitSyllables, syllable, wordToNumber } from './syllables.ts';

// Cases from the review of PR 49.
function ok(s: string): WorldAddress {
  const a = parseAddress(s);
  if ('error' in a) throw new Error(`${s}: ${a.error}`);
  return a;
}

describe('review edge cases', () => {
  it('drops a day length too large to be finite', () => {
    expect(ok(`/r/x?day=${'9'.repeat(400)}h`).overrides).toEqual({});
  });

  it('drops numbers too large to print without an exponent', () => {
    expect(parseAddress(`/r/x/tavu-mirel/${'9'.repeat(30)},0`)).toHaveProperty('error');
    expect(ok(`/r/x?radius=${'9'.repeat(30)}`).overrides).toEqual({});
  });

  it('rejects an empty segment inside the path', () => {
    expect(parseAddress('/r//tavu-mirel')).toEqual({ error: 'empty path segment' });
    expect(parseAddress('/r/x//tavu-mirel')).toEqual({ error: 'empty path segment' });
    expect(ok('/r/x/tavu-mirel/').sector).toBe('tavu-mirel');
  });

  it('drops overrides that round to zero', () => {
    expect(ok('/r/x?radius=0.0001&width=0.0004&g=0.0001').overrides).toEqual({});
  });

  it('wraps cyclic values when formatting', () => {
    const link = formatAddress({
      ring: 'x',
      t: 0.9999,
      look: [359.99, 0],
      overrides: {},
      flags: [],
    });
    expect(link).toBe('/r/x?t=0&look=0,0');
    expect(formatAddress(ok(link))).toBe(link);
    expect(formatAddress({ ring: 'x', look: [-90, 0], overrides: {}, flags: [] })).toBe(
      '/r/x?look=270,0',
    );
  });

  it('omits non-finite or invalid numeric fields when formatting instead of emitting NaN URLs (#730)', () => {
    const link = formatAddress({
      ring: 'x',
      sector: 'tavu-mirel',
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
      t: Number.NaN,
      look: [Number.NaN, 120],
      alt: Number.NEGATIVE_INFINITY,
      overrides: {
        radiusM: Number.NaN,
        widthM: -100,
        dayLengthS: 0,
        gravityG: Number.POSITIVE_INFINITY,
        oceanFraction: 2,
      },
      flags: ['hud'],
    });
    expect(link).toBe('/r/x/tavu-mirel?flags=hud');
    expect(formatAddress(ok(link))).toBe(link);

    // Out-of-range pitch is clamped cleanly when finite.
    expect(formatAddress({ ring: 'x', look: [10, 135], overrides: {}, flags: [] })).toBe(
      '/r/x?look=10,90',
    );
  });

  it('omits overrides exceeding MAX_ABS or rounding to zero so formatAddress output always round-trips (#827)', () => {
    const oversized = formatAddress({
      ring: 'x',
      t: 1e25,
      look: [1e25, 0],
      overrides: {
        radiusM: 1e25,
        widthM: 1e25,
        dayLengthS: 1e21,
        gravityG: 1e15,
      },
      flags: [],
    });
    expect(oversized).toBe('/r/x');
    expect(formatAddress(ok(oversized))).toBe(oversized);

    const subUnit = formatAddress({
      ring: 'x',
      overrides: {
        radiusM: 0.1,
        widthM: 0.4,
        dayLengthS: 0.4,
        gravityG: 0.0001,
      },
      flags: [],
    });
    expect(subUnit).toBe('/r/x');
    expect(formatAddress(ok(subUnit))).toBe(subUnit);
  });

  it('omits empty or invalid gen/class/star/sector and normalises flags identically to parseAddress (#850)', () => {
    const emptyGenAndDirtyFlags = formatAddress({
      ring: 'x',
      sector: '   ',
      x: 1,
      y: 2,
      gen: '',
      overrides: {},
      flags: ['', ' BAD FLAG ', 'taa', 'TAA', 'perf,debug'],
    });
    expect(emptyGenAndDirtyFlags).toBe('/r/x?flags=taa');
    expect(formatAddress(ok(emptyGenAndDirtyFlags))).toBe(emptyGenAndDirtyFlags);

    const upperAndInvalid = formatAddress({
      ring: 'x',
      sector: ' TAVU-MIREL ',
      gen: ' 2-DEV ',
      overrides: {
        ringClass: 'Bad_Class',
        starClass: '',
      },
      flags: ['  '],
    });
    expect(upperAndInvalid).toBe('/r/x/tavu-mirel?gen=2-dev');
    expect(formatAddress(ok(upperAndInvalid))).toBe(upperAndInvalid);
  });

  it('omits malformed sector path segments (and their x,y) in formatAddress while preserving single-token display sectors (#1018)', () => {
    for (const badSector of [
      'tavu--mirel',
      'tavu-mirel/evil',
      'bad?t=0.5',
      'bad#frag',
      'has space',
      '-leading',
    ]) {
      const link = formatAddress({
        ring: 'x',
        sector: badSector,
        x: 10,
        y: 20,
        overrides: {},
        flags: ['hud'],
      });
      expect(link).toBe('/r/x?flags=hud');
      expect(formatAddress(ok(link))).toBe(link);
    }
    expect(
      formatAddress({
        ring: 'brightwater',
        sector: 'kalo',
        x: 1.5,
        y: -2,
        overrides: {},
        flags: [],
      }),
    ).toBe('/r/brightwater/kalo/1.5,-2');
  });

  it('guards non-string and malformed inputs across parseAddress, formatAddress, decodeSector, normaliseRingName & syllables (#1992)', () => {
    expect(parseAddress(null as unknown as string)).toHaveProperty('error');
    expect(parseAddress(123 as unknown as string)).toHaveProperty('error');

    expect(() => formatAddress(null as unknown as WorldAddress)).toThrow(RangeError);
    expect(
      formatAddress({
        ring: 'amber-hollow',
        sector: 42 as unknown as string,
        gen: 99 as unknown as string,
        overrides: null as unknown as WorldAddress['overrides'],
        flags: ['hud', null as unknown as string, 123 as unknown as string],
      }),
    ).toBe('/r/amber-hollow?flags=hud');
    expect(
      formatAddress({
        ring: 'amber-hollow',
        overrides: {
          ringClass: 123 as unknown as string,
          starClass: {} as unknown as string,
          light: 7 as unknown as WorldAddress['overrides']['light'],
        },
        flags: null as unknown as string[],
      }),
    ).toBe('/r/amber-hollow');

    expect(decodeSector(null as unknown as string)).toBeNull();
    expect(decodeSector(42 as unknown as string)).toBeNull();
    expect(normaliseRingName(null as unknown as string)).toBe('');
    expect(normaliseRingName(undefined as unknown as string)).toBe('');

    expect(() => syllable(-1)).toThrow(RangeError);
    expect(() => syllable(375)).toThrow(RangeError);
    expect(() => syllable(Number.NaN)).toThrow(RangeError);
    expect(() => syllable(1.5)).toThrow(RangeError);
    expect(splitSyllables(null as unknown as string)).toBeNull();
    expect(wordToNumber('tavu', Number.NaN)).toBeNull();
    expect(wordToNumber('tavu', 0)).toBeNull();
  });

  it('rejects control characters, oversized addresses, empty formatAddress ring, and bounds flags/tokens', () => {
    expect(parseAddress('/r/amber\x00hollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber\r\nhollow')).toHaveProperty('error');
    expect(parseAddress(`/r/amber?utm=${'a'.repeat(9000)}`)).toHaveProperty('error');

    const manyFlags = Array.from({ length: 200 }, (_, i) => `f${i}`).join(',');
    const parsedMany = ok(`/r/x?flags=${manyFlags}`);
    expect(parsedMany.flags.length).toBeLessThanOrEqual(128);
    expect(parsedMany.flags[0]).toBe('f0');

    const parsedLongToken = ok(
      `/r/x?class=${'a'.repeat(80)}&gen=${'1'.repeat(80)}&flags=${'b'.repeat(80)},ok`,
    );
    expect(parsedLongToken.overrides.ringClass).toBeUndefined();
    expect(parsedLongToken.gen).toBeUndefined();
    expect(parsedLongToken.flags).toEqual(['ok']);

    expect(() => formatAddress({ ring: '!!!', overrides: {}, flags: [] })).toThrow(RangeError);
    expect(() => formatAddress({ ring: '   ', overrides: {}, flags: [] })).toThrow(RangeError);

    expect(randomRingName(null as unknown as () => number)).toBe('baba-baba');
    expect(typeof featureName(123 as unknown as string, 7)).toBe('string');
  });

  it('guards /w/ empty segments, control chars, non-boolean shared values, and invalid helper inputs', () => {
    expect(parseAddress('/w//tavu-mirel')).toEqual({ error: 'empty path segment' });
    expect(parseAddress('/w/x//tavu-mirel')).toEqual({ error: 'empty path segment' });
    expect(parseAddress('/w/amber\x00hollow')).toHaveProperty('error');
    expect(ok('/w/x/tavu-mirel/')).toEqual({
      ring: 'x',
      shared: true,
      sector: 'tavu-mirel',
      overrides: {},
      flags: [],
    });

    // Non-boolean truthy shared values do not accidentally emit /w/ links.
    expect(
      formatAddress({
        ring: 'amber-hollow',
        shared: 'yes' as unknown as boolean,
        overrides: {},
        flags: [],
      }),
    ).toBe('/r/amber-hollow');
    expect(isSharedAddress(null)).toBe(false);
    expect(isSharedAddress(undefined)).toBe(false);
    expect(
      isSharedAddress({
        ring: 'amber-hollow',
        shared: 1 as unknown as boolean,
        overrides: {},
        flags: [],
      }),
    ).toBe(false);
    expect(() => toSharedAddress(null as unknown as WorldAddress)).toThrow(RangeError);
    expect(() => toUntouchedAddress(null as unknown as WorldAddress)).toThrow(RangeError);
    expect(() => toggleSharedAddress(null as unknown as WorldAddress)).toThrow(RangeError);
  });

  it('drops invalid or out-of-range ends and bands values on parseAddress and formatAddress (#2219)', () => {
    for (const bad of ['CAPS', 'dome', 'open', 'rim ', 'caps!']) {
      expect(ok(`/r/x?ends=${bad}`).overrides).toEqual({});
    }
    for (const badBands of ['0', '-2', '3', '5', '11', '14', '2.5', 'abc', '1e30']) {
      expect(ok(`/r/x?bands=${badBands}`).overrides).toEqual({});
    }

    expect(
      formatAddress({
        ring: 'x',
        overrides: {
          ends: 'dome' as unknown as WorldAddress['overrides']['ends'],
          bands: 3,
        },
        flags: [],
      }),
    ).toBe('/r/x');
    expect(
      formatAddress({
        ring: 'x',
        overrides: {
          ends: 123 as unknown as WorldAddress['overrides']['ends'],
          bands: 14,
        },
        flags: [],
      }),
    ).toBe('/r/x');
    expect(
      formatAddress({
        ring: 'x',
        overrides: {
          bands: Number.NaN,
        },
        flags: [],
      }),
    ).toBe('/r/x');
    expect(
      formatAddress({
        ring: 'x',
        overrides: {
          ends: 'caps',
          bands: 2.5,
        },
        flags: [],
      }),
    ).toBe('/r/x?ends=caps');
  });

  it('parses protocol-relative /r/ and /w/ origins, bounds formatAddress sector/look/arrays, and fast-rejects huge sectors', () => {
    const protoRel = ok(
      '//arcward.app/r/island-three/tavu-mirel/12.5,-4?ends=caps&bands=6&gen=oneill-banded-v1#spot',
    );
    expect(formatAddress(protoRel)).toBe(
      '/r/island-three/tavu-mirel/12.5,-4?gen=oneill-banded-v1&ends=caps&bands=6',
    );
    expect(formatAddress(ok('//arcward.app/w/island-three?ends=caps&bands=12'))).toBe(
      '/w/island-three?ends=caps&bands=12',
    );
    // Double-slash inside path still fails as empty segment.
    expect(parseAddress('/r//tavu-mirel')).toEqual({ error: 'empty path segment' });

    expect(
      formatAddress({
        ring: 'x',
        sector: 'a'.repeat(80),
        x: 1,
        y: 2,
        look: [10, 20, 30] as unknown as [number, number],
        overrides: [] as unknown as WorldAddress['overrides'],
        flags: [],
      }),
    ).toBe('/r/x');

    const arr = Object.assign([], { ring: 'x', shared: true }) as unknown as WorldAddress;
    expect(isSharedAddress(arr)).toBe(false);
    expect(() => formatAddress(arr)).toThrow(RangeError);
    expect(() => toSharedAddress(arr)).toThrow(RangeError);
    expect(() => toUntouchedAddress(arr)).toThrow(RangeError);
    expect(() => toggleSharedAddress(arr)).toThrow(RangeError);

    expect(decodeSector(`${'ba'.repeat(1000)}-${'ba'.repeat(1000)}`)).toBeNull();
    expect(wordToNumber('ba'.repeat(1000), 4)).toBeNull();
  });

  it('rejects non-http(s) URL schemes, C1/percent-encoded control chars, prototype-inherited fields, and throwing RNG', () => {
    // Non-http(s) schemes must NOT be stripped as valid origins
    for (const badScheme of [
      'javascript://arcward.app/r/amber-hollow',
      'file:///r/amber-hollow',
      'file://localhost/r/amber-hollow',
      'data://text/r/amber-hollow',
      'ftp://arcward.app/r/amber-hollow',
      'http:///r/amber-hollow',
    ]) {
      expect(parseAddress(badScheme)).toHaveProperty('error');
    }
    expect(ok('http://arcward.app/r/amber-hollow').ring).toBe('amber-hollow');
    expect(ok('https://arcward.app/w/amber-hollow').shared).toBe(true);

    // C1 control chars and percent-encoded C0/DEL/C1 control chars in path segments
    expect(parseAddress('/r/amber\u0085hollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber\u009bhollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber%00hollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber%0ahollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber%7fhollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber%c2%85hollow')).toHaveProperty('error');
    expect(parseAddress('/r/amber/tavu-mirel%00')).toHaveProperty('error');
    expect(parseAddress('/r/amber/tavu-mirel/1,2%0a')).toHaveProperty('error');

    // Prototype-inherited address & override properties must never leak into canonical links
    const inheritedOverrides = Object.create({
      ringClass: 'great',
      radiusM: 500_000,
      ends: 'caps',
      bands: 6,
    }) as WorldAddress['overrides'];
    const inheritedAddr = Object.assign(
      Object.create({
        shared: true,
        sector: 'tavu-mirel',
        x: 1,
        y: 2,
        t: 0.5,
        look: [90, 10],
        alt: 50,
        gen: '2',
        flags: ['hud'],
      }),
      {
        ring: 'amber-hollow',
        overrides: inheritedOverrides,
      },
    ) as WorldAddress;
    expect(formatAddress(inheritedAddr)).toBe('/r/amber-hollow');
    expect(isSharedAddress(inheritedAddr)).toBe(false);
    expect(toggleSharedAddress(inheritedAddr).shared).toBe(true);
    expect(() => formatAddress(Object.create({ ring: 'amber-hollow' }) as WorldAddress)).toThrow(
      RangeError,
    );

    // Throwing RNG falls back cleanly in randomRingName
    expect(
      randomRingName(() => {
        throw new Error('rng failed');
      }),
    ).toBe('baba-baba');
  });
});
