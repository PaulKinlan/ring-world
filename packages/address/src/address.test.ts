import type { RingOverrides, WorldAddress } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  formatAddress,
  isSharedAddress,
  parseAddress,
  toggleSharedAddress,
  toSharedAddress,
  toUntouchedAddress,
} from './address.ts';
import { encodeSector } from './sector.ts';
import { seeded } from './test-rand.ts';

function ok(s: string): WorldAddress {
  const a = parseAddress(s);
  if ('error' in a) throw new Error(`${s}: ${a.error}`);
  return a;
}

describe('examples from 07', () => {
  it('parses a ring', () => {
    expect(ok('/r/amber-hollow')).toEqual({ ring: 'amber-hollow', overrides: {}, flags: [] });
  });

  it('parses a region', () => {
    expect(ok('/r/amber-hollow/tavu-mirel')).toEqual({
      ring: 'amber-hollow',
      sector: 'tavu-mirel',
      overrides: {},
      flags: [],
    });
  });

  it('parses an exact spot', () => {
    expect(ok('/r/amber-hollow/tavu-mirel/4821.3,-112.8')).toMatchObject({
      sector: 'tavu-mirel',
      x: 4821.3,
      y: -112.8,
    });
  });

  it('parses names typed by hand', () => {
    expect(ok('/r/pauls-first-ring').ring).toBe('pauls-first-ring');
    expect(ok('/r/42').ring).toBe('42');
    expect(ok('/r/Amber%20Hollow').ring).toBe('amber-hollow');
  });

  it('parses the extras', () => {
    const a = ok('/r/amber-hollow/tavu-mirel/1,2?t=0.82&look=270,15&alt=1200&gen=2');
    expect(a).toMatchObject({ t: 0.82, look: [270, 15], alt: 1200, gen: '2' });
  });

  it('parses a configured world', () => {
    const a = ok('/r/amber-hollow?class=great&light=squares&day=30h&ocean=0.6&star=orange');
    expect(a.overrides).toEqual({
      ringClass: 'great',
      light: 'squares',
      dayLengthS: 30 * 3600,
      oceanFraction: 0.6,
      starClass: 'orange',
    });
    expect(formatAddress(a)).toBe(
      '/r/amber-hollow?class=great&light=squares&day=30h&ocean=0.6&star=orange',
    );
  });
});

describe('shared world addresses (/w/)', () => {
  it('parses /w/<ring>, /w/<ring>/<sector>, and /w/<ring>/<sector>/<x>,<y>', () => {
    expect(ok('/w/amber-hollow')).toEqual({
      ring: 'amber-hollow',
      shared: true,
      overrides: {},
      flags: [],
    });
    expect(ok('/w/amber-hollow/tavu-mirel')).toEqual({
      ring: 'amber-hollow',
      shared: true,
      sector: 'tavu-mirel',
      overrides: {},
      flags: [],
    });
    expect(
      ok('/w/Amber%20Hollow/TAVU-MIREL/4821.3,-112.8?t=0.82&look=270,15&alt=1200&gen=2'),
    ).toEqual({
      ring: 'amber-hollow',
      shared: true,
      sector: 'tavu-mirel',
      x: 4821.3,
      y: -112.8,
      t: 0.82,
      look: [270, 15],
      alt: 1200,
      gen: '2',
      overrides: {},
      flags: [],
    });
  });

  it('formats /w/ links canonically and preserves /r/ default when shared is omitted or false', () => {
    const sharedLink = '/w/amber-hollow/tavu-mirel/10.5,-2?t=0.5&class=great&flags=hud';
    const parsed = ok(sharedLink);
    expect(parsed.shared).toBe(true);
    expect(formatAddress(parsed)).toBe(sharedLink);
    expect(formatAddress({ ring: 'amber-hollow', shared: false, overrides: {}, flags: [] })).toBe(
      '/r/amber-hollow',
    );
    expect(formatAddress({ ring: 'amber-hollow', overrides: {}, flags: [] })).toBe(
      '/r/amber-hollow',
    );
    expect(formatAddress(ok('https://arcward.app/w/amber-hollow/tavu-mirel/?t=0.5#spot'))).toBe(
      '/w/amber-hollow/tavu-mirel?t=0.5',
    );
    const nonAscii = formatAddress({ ring: '東京', shared: true, overrides: {}, flags: [] });
    expect(nonAscii).toBe(`/w/${encodeURIComponent('東京')}`);
    expect(ok(nonAscii)).toEqual({ ring: '東京', shared: true, overrides: {}, flags: [] });
  });

  it('switches cleanly between /r/ and /w/ at the same spot without mutating the original', () => {
    const untouched = ok('/r/amber-hollow/tavu-mirel/1.5,-2?t=0.25&flags=hud');
    expect(isSharedAddress(untouched)).toBe(false);

    const shared = toSharedAddress(untouched);
    expect(isSharedAddress(shared)).toBe(true);
    expect(isSharedAddress(untouched)).toBe(false);
    expect(formatAddress(shared)).toBe('/w/amber-hollow/tavu-mirel/1.5,-2?t=0.25&flags=hud');
    expect(ok(formatAddress(shared))).toEqual(shared);

    const back = toUntouchedAddress(shared);
    expect(isSharedAddress(back)).toBe(false);
    expect('shared' in back).toBe(false);
    expect(back).toEqual(untouched);
    expect(formatAddress(back)).toBe('/r/amber-hollow/tavu-mirel/1.5,-2?t=0.25&flags=hud');

    expect(toggleSharedAddress(untouched)).toEqual(shared);
    expect(toggleSharedAddress(shared)).toEqual(untouched);
  });
});

describe('overrides', () => {
  it.each([
    ['day=30h', 108_000, 'day=30h'],
    ['day=3d', 259_200, 'day=3d'],
    ['day=6h', 21_600, 'day=6h'],
    ['day=48h', 172_800, 'day=2d'],
    ['day=1.5h', 5400, 'day=90m'],
    ['day=24', 86_400, 'day=1d'],
    ['day=45s', 45, 'day=45s'],
  ])('%s', (param, seconds, canonical) => {
    const a = ok(`/r/x?${param}`);
    expect(a.overrides.dayLengthS).toBe(seconds);
    expect(formatAddress(a)).toBe(`/r/x?${canonical}`);
  });

  it('class=great, other known classes, and open well-formed class/star names', () => {
    for (const c of ['great', 'orbital', 'small', 'bishop', 'tuned', 'mega-ring-2', 'huge']) {
      expect(ok(`/r/x?class=${c}`).overrides.ringClass).toBe(c);
      expect(formatAddress(ok(`/r/x?class=${c}`))).toBe(`/r/x?class=${c}`);
    }
    for (const s of ['yellow', 'orange', 'red', 'white', 'binary', 'blue-giant', 'green']) {
      expect(ok(`/r/x?star=${s}`).overrides.starClass).toBe(s);
      expect(formatAddress(ok(`/r/x?star=${s}`))).toBe(`/r/x?star=${s}`);
    }
  });

  it('drops malformed class and star names', () => {
    for (const bad of ['', '1ring', '-ring', 'Great', 'my_ring', 'my%20ring', 'ring!']) {
      expect(ok(`/r/x?class=${bad}&star=${bad}`).overrides).toEqual({});
    }
  });

  it('radius and width are km in the link and metres in the address', () => {
    const a = ok('/r/x?radius=1000.5&width=12&g=0.8');
    expect(a.overrides).toEqual({ radiusM: 1_000_500, widthM: 12_000, gravityG: 0.8 });
    expect(formatAddress(a)).toBe('/r/x?radius=1000.5&width=12&g=0.8');
  });

  it('drops bad or out-of-range extras but keeps the place', () => {
    const a = ok(
      '/r/x/tavu-mirel?t=2&look=10,95&alt=-5&gen=%20&class=1huge&light=lamp&day=-3h&g=0&ocean=1.5&star=Bad_Star&radius=-1',
    );
    expect(a).toEqual({ ring: 'x', sector: 'tavu-mirel', overrides: {}, flags: [] });
  });

  it('ignores unknown parameters', () => {
    expect(formatAddress(ok('/r/x?utm_source=chat&t=0.5'))).toBe('/r/x?t=0.5');
  });

  it('parses and canonically formats ?ends=rim|caps and ?bands=<1 | even 2..12>, omitting defaults (#2219)', () => {
    const banded = ok('/r/island-three?ends=caps&bands=6');
    expect(banded.overrides).toEqual({ ends: 'caps', bands: 6 });
    expect(formatAddress(banded)).toBe('/r/island-three?ends=caps&bands=6');

    const capped = ok('/w/island-three/tavu-mirel/1.5,-0.5?ends=caps&bands=1');
    expect(capped.overrides).toEqual({ ends: 'caps' });
    expect(formatAddress(capped)).toBe('/w/island-three/tavu-mirel/1.5,-0.5?ends=caps');

    // Explicit defaults match untouched open rings cleanly with no overrides emitted.
    expect(ok('/r/amber-hollow?ends=rim&bands=1')).toEqual(ok('/r/amber-hollow'));
    expect(formatAddress(ok('/r/amber-hollow?ends=rim&bands=1'))).toBe('/r/amber-hollow');
    expect(
      formatAddress({
        ring: 'amber-hollow',
        overrides: { ends: 'rim', bands: 1 },
        flags: [],
      }),
    ).toBe('/r/amber-hollow');

    for (const b of [2, 4, 6, 8, 10, 12] as const) {
      const a = ok(`/r/cyl?ends=caps&bands=${b}`);
      expect(a.overrides).toEqual({ ends: 'caps', bands: b });
      expect(formatAddress(a)).toBe(`/r/cyl?ends=caps&bands=${b}`);
    }
  });

  it('parses and canonically formats ?generator=<id>, omitting default ring-v1 and dropping invalid values (#5925)', () => {
    const habitat = ok('/r/island-three?class=bishop&ends=caps&generator=oneill-habitat-v1');
    expect(habitat.overrides).toEqual({
      ringClass: 'bishop',
      ends: 'caps',
      generator: 'oneill-habitat-v1',
    });
    expect(formatAddress(habitat)).toBe(
      '/r/island-three?class=bishop&ends=caps&generator=oneill-habitat-v1',
    );

    const banded = ok(
      '/w/island-three/tavu-mirel/1.5,-0.5?ends=caps&bands=6&generator=oneill-banded-v1',
    );
    expect(banded.overrides).toEqual({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    expect(formatAddress(banded)).toBe(
      '/w/island-three/tavu-mirel/1.5,-0.5?ends=caps&bands=6&generator=oneill-banded-v1',
    );

    for (const g of [
      'oneill-habitat-v1',
      'oneill-banded-v1',
      'topopolis-v1',
      'cloud-forest-v1',
      'custom-gen-2',
    ]) {
      expect(ok(`/r/cyl?generator=${g}`).overrides).toEqual({ generator: g });
      expect(formatAddress(ok(`/r/cyl?generator=${g}`))).toBe(`/r/cyl?generator=${g}`);
    }

    // Default generator 'ring-v1' is omitted so legacy links remain unchanged.
    expect(ok('/r/amber-hollow?generator=ring-v1')).toEqual(ok('/r/amber-hollow'));
    expect(formatAddress(ok('/r/amber-hollow?generator=ring-v1'))).toBe('/r/amber-hollow');
    expect(
      formatAddress({
        ring: 'amber-hollow',
        overrides: { generator: 'ring-v1' },
        flags: [],
      }),
    ).toBe('/r/amber-hollow');

    // Explicit default generator 'ring-v1' on a capped cylinder stays explicit so reload does not flip to O'Neill (#5944).
    const cappedRingV1 = ok('/r/glasshouse?ends=caps&generator=ring-v1');
    expect(cappedRingV1.overrides).toEqual({ ends: 'caps', generator: 'ring-v1' });
    expect(formatAddress(cappedRingV1)).toBe('/r/glasshouse?ends=caps&generator=ring-v1');
    const cappedBandedRingV1 = ok(
      '/w/glasshouse/tavu-mirel/1,-2?ends=caps&bands=6&generator=ring-v1',
    );
    expect(cappedBandedRingV1.overrides).toEqual({
      ends: 'caps',
      bands: 6,
      generator: 'ring-v1',
    });
    expect(formatAddress(cappedBandedRingV1)).toBe(
      '/w/glasshouse/tavu-mirel/1,-2?ends=caps&bands=6&generator=ring-v1',
    );

    for (const bad of [
      '',
      '1gen',
      '-gen',
      'Oneill-habitat-v1',
      'my_gen',
      'my%20gen',
      'gen!',
      'a'.repeat(65),
    ]) {
      expect(ok(`/r/x?generator=${bad}`).overrides).toEqual({});
    }
    expect(
      formatAddress({
        ring: 'x',
        overrides: { generator: 'Bad_Gen' },
        flags: [],
      }),
    ).toBe('/r/x');
    expect(
      formatAddress({
        ring: 'x',
        overrides: { generator: 123 as unknown as string },
        flags: [],
      }),
    ).toBe('/r/x');
  });
});

describe('canonical form', () => {
  it('orders parameters t, look, alt, gen, overrides, flags', () => {
    const a = ok(
      '/r/x?flags=b,a&generator=oneill-banded-v1&bands=6&ends=caps&star=red&g=1&gen=2&alt=10&look=90,0&t=0.25&class=small',
    );
    expect(formatAddress(a)).toBe(
      '/r/x?t=0.25&look=90,0&alt=10&gen=2&class=small&g=1&star=red&ends=caps&bands=6&generator=oneill-banded-v1&flags=a,b',
    );
  });

  it('normalises numbers', () => {
    expect(formatAddress(ok('/r/x/tavu-mirel/0010.5000,-0.0001?t=1&look=-90,0'))).toBe(
      '/r/x/tavu-mirel/10.5,0?t=0&look=270,0',
    );
    expect(formatAddress(ok('/r/x/tavu-mirel/1.23456,2'))).toBe('/r/x/tavu-mirel/1.235,2');
  });

  it('normalises the ring name and sector case', () => {
    expect(formatAddress(ok("/r/Paul's%20Ring/TAVU-MIREL/"))).toBe('/r/pauls-ring/tavu-mirel');
  });

  it('dedupes and sorts flags across comma-separated and repeated params', () => {
    expect(ok('/r/x?flags=perf,Debug,perf,bad%20flag').flags).toEqual(['debug', 'perf']);
    expect(ok('/r/x?flags=b&flags=a').flags).toEqual(['a', 'b']);
    expect(ok('/r/x?flags=perf,a&flags=b,perf&flags=').flags).toEqual(['a', 'b', 'perf']);
    expect(formatAddress(ok('/r/x?flags=b&flags=a'))).toBe('/r/x?flags=a,b');
  });

  it('wraps negative day fractions cleanly into [0, 1) without -0', () => {
    expect(formatAddress({ ring: 'x', t: -0.25, overrides: {}, flags: [] })).toBe('/r/x?t=0.75');
    expect(ok(formatAddress({ ring: 'x', t: -0.25, overrides: {}, flags: [] })).t).toBe(0.75);
    expect(formatAddress({ ring: 'x', t: -1.25, overrides: {}, flags: [] })).toBe('/r/x?t=0.75');
    expect(formatAddress({ ring: 'x', t: -0.0001, overrides: {}, flags: [] })).toBe('/r/x?t=0');
    expect(formatAddress({ ring: 'x', t: -1, overrides: {}, flags: [] })).toBe('/r/x?t=0');
    expect(
      Object.is(ok(formatAddress({ ring: 'x', t: -0.0001, overrides: {}, flags: [] })).t, 0),
    ).toBe(true);
  });

  it('accepts a full URL and ignores the fragment', () => {
    expect(formatAddress(ok('https://arcward.example/r/x/tavu-mirel?t=0.5#here'))).toBe(
      '/r/x/tavu-mirel?t=0.5',
    );
  });

  it('percent-encodes non-ASCII ring names', () => {
    const link = formatAddress({ ring: '東京', overrides: {}, flags: [] });
    expect(link).toBe(`/r/${encodeURIComponent('東京')}`);
    expect(ok(link).ring).toBe('東京');
  });
});

describe('errors', () => {
  it.each([
    ['', 'not a ring address'],
    ['/', 'not a ring address'],
    ['/x/amber', 'not a ring address'],
    ['/r/', 'missing ring name'],
    ['/r/!!!', 'missing ring name'],
    ['/r/x/not-asector', 'unknown sector'],
    ['/r/x/tavu-mirek', 'unknown sector'],
    ['/r/x/tavu-mirel/1', 'bad position'],
    ['/r/x/tavu-mirel/a,b', 'bad position'],
    ['/r/x/tavu-mirel/1,2,3', 'bad position'],
    ['/r/x/tavu-mirel/1,2/more', 'too many'],
    ['/w/', 'missing ring name'],
    ['/w', 'missing ring name'],
    ['/w/!!!', 'missing ring name'],
    ['/w/x/not-asector', 'unknown sector'],
    ['/w/x/tavu-mirek', 'unknown sector'],
    ['/w/x/tavu-mirel/1', 'bad position'],
    ['/w/x/tavu-mirel/a,b', 'bad position'],
    ['/w/x/tavu-mirel/1,2/more', 'too many'],
    ['/W/x', 'not a ring address'],
  ])('%s', (s, message) => {
    const a = parseAddress(s);
    expect('error' in a && a.error).toContain(message);
  });
});

describe('round trip', () => {
  function pick<T>(rand: () => number, list: readonly T[]): T {
    return list[Math.floor(rand() * list.length)] as T;
  }
  function maybe(rand: () => number): boolean {
    return rand() < 0.5;
  }
  /** A number in [min, min + span] with `places` decimals, built from an integer so it is exact. */
  function dp(rand: () => number, span: number, places: number, min = 0): number {
    const f = 10 ** places;
    return (Math.round(rand() * span * f) + min * f) / f;
  }

  function randomAddress(rand: () => number): WorldAddress {
    const words = ['amber', 'hollow', 'pauls', 'first', 'ring', '42', 'tavu', 'x'];
    const ring = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(rand, words)).join(
      '-',
    );
    const a: WorldAddress = { ring, overrides: {}, flags: [] };
    if (maybe(rand)) a.shared = true;
    if (maybe(rand)) {
      a.sector = encodeSector(Math.floor(rand() * 2 ** 32), Math.floor(rand() * 2 ** 16) - 2 ** 15);
      if (maybe(rand)) {
        a.x = dp(rand, 10_000, 3, -5000);
        a.y = dp(rand, 2_000, 3, -1000);
      }
    }
    if (maybe(rand)) a.t = dp(rand, 0.999, 3);
    if (maybe(rand)) a.look = [dp(rand, 359.9, 1), dp(rand, 180, 1, -90)];
    if (maybe(rand)) a.alt = dp(rand, 50_000, 1);
    if (maybe(rand)) a.gen = pick(rand, ['1', '2', '1-dev', '3.1']);
    const o: RingOverrides = a.overrides;
    if (maybe(rand)) {
      o.ringClass = pick(rand, ['great', 'orbital', 'small', 'bishop', 'tuned', 'custom-ring-2']);
    }
    if (maybe(rand)) o.radiusM = Math.round(rand() * 1e12);
    if (maybe(rand)) o.widthM = 1 + Math.round(rand() * 1e9);
    if (maybe(rand)) o.light = pick(rand, ['squares', 'orbital', 'artificial']);
    if (maybe(rand)) o.dayLengthS = 1 + Math.floor(rand() * 1e7);
    if (maybe(rand)) o.gravityG = dp(rand, 3, 3, 0.001);
    if (maybe(rand)) o.oceanFraction = dp(rand, 1, 3);
    if (maybe(rand)) {
      o.starClass = pick(rand, ['yellow', 'orange', 'red', 'white', 'binary', 'blue-giant']);
    }
    if (maybe(rand)) o.ends = 'caps';
    if (maybe(rand)) o.bands = pick(rand, [2, 4, 6, 8, 10, 12]);
    if (maybe(rand)) {
      o.generator = pick(rand, [
        'oneill-habitat-v1',
        'oneill-banded-v1',
        'topopolis-v1',
        'custom-gen-2',
      ]);
    }
    if (maybe(rand)) a.flags = ['debug', 'perf', 'no-squares'].filter(() => maybe(rand)).sort();
    return a;
  }

  it('parse(format(a)) == a over 20k random addresses', () => {
    const rand = seeded(2026);
    for (let n = 0; n < 20_000; n++) {
      const a = randomAddress(rand);
      const link = formatAddress(a);
      const back = parseAddress(link);
      expect(back, link).toEqual(a);
      expect(formatAddress(back as WorldAddress)).toBe(link);
    }
    // 20k deep comparisons take about 1 s alone but passed 5 s when every package's tests
    // ran at once on CI, which made the main workflow fail.
  }, 60_000);
});
