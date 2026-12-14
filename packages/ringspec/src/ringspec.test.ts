import { ringClasses, starClasses } from '@arcward/content';
import {
  absS,
  CIRC_QUANTUM_M,
  type LightKind,
  type RingOverrides,
  type RingSpec,
} from '@arcward/core';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { G0 } from './constants.ts';
import { logDistance, weighted } from './draw.ts';
import { quantiseCircumference, spinFor } from './generate.ts';
import {
  isValidSectorIndex,
  parseTerrainVersionParam,
  placeFromAddress,
  presets,
  ringKey,
  ringSpecFromName,
  ringSpecFromSeed,
  sectorCounts,
  sectorOf,
  sectorOffsetAt,
  sectorSizeM,
} from './index.ts';
import { canonicalSpec } from './key.ts';
import { specProblems } from './validate.ts';

const randomName = (r: Pcg32) => {
  const len = 1 + (r.nextU32() % 20);
  let s = '';
  for (let i = 0; i < len; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789-'[r.nextU32() % 37];
  return s;
};

describe('determinism', () => {
  it('the same name gives the same spec and key', () => {
    const a = ringSpecFromName('amber-hollow');
    const b = ringSpecFromName('amber-hollow');
    expect(a).toEqual(b);
    expect(ringKey(a.spec)).toBe(ringKey(b.spec));
  });

  it('name and seed entry points agree', () => {
    const a = ringSpecFromName('amber-hollow', { gravityG: 0.9 });
    const b = ringSpecFromSeed(seedFromName('amber-hollow'), 'amber-hollow', { gravityG: 0.9 });
    expect(a).toEqual(b);
  });

  it('the display name does not change the ring or its key', () => {
    const s = seedFromName('x');
    const a = ringSpecFromSeed(s, 'one').spec;
    const b = ringSpecFromSeed(s, 'two').spec;
    expect({ ...a, name: '' }).toEqual({ ...b, name: '' });
    expect(ringKey(a)).toBe(ringKey(b));
  });

  it('keys have the gen:seed:hash shape and differ between rings', () => {
    const k = ringKey(ringSpecFromName('amber-hollow').spec);
    expect(k).toMatch(/^[^:]+:[0-9a-f]{16}:[0-9a-f]{16}$/);
    expect(ringKey(ringSpecFromName('amber-hollow', { oceanFraction: 0.123 }).spec)).not.toBe(k);
  });

  it('overriding one property leaves unrelated draws alone', () => {
    const a = ringSpecFromName('golden-3').spec;
    const b = ringSpecFromName('golden-3', { oceanFraction: 0.5 }).spec;
    expect(b.oceanFraction).toBe(0.5);
    expect(b.atmosphere).toEqual(a.atmosphere);
    expect(b.gravityG).toBe(a.gravityG);
    expect(b.condition).toBe(a.condition);
  });
});

describe('physics invariants (01)', () => {
  it('hold for 10,000 random names', () => {
    const r = new Pcg32(seedFromName('ringspec-fuzz'));
    const seenClasses = new Set<string>();
    const seenLight = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const name = randomName(r);
      const { spec, corrected } = ringSpecFromName(name);
      const p = specProblems(spec);
      if (p.length) throw new Error(`${name}: ${p.join('; ')}`);
      expect(corrected).toEqual({});
      // Checked directly as well as in specProblems.
      expect(spec.circumferenceM % CIRC_QUANTUM_M).toBe(0);
      const v = Math.sqrt(spec.gravityG * G0 * spec.radiusM);
      expect(Math.abs(spec.spinMps - v) / v).toBeLessThan(1e-9);
      const t = (2 * Math.PI * spec.radiusM) / v;
      expect(Math.abs(spec.rotationS - t) / t).toBeLessThan(1e-9);
      seenClasses.add(spec.ringClass);
      seenLight.add(spec.light.kind);
    }
    // Every class with weight is drawn at some point.
    for (const c of ringClasses) if (c.drawWeight > 0) expect(seenClasses).toContain(c.id);
    expect(seenLight.size).toBe(3);
  });

  it('class draw follows drawWeight', () => {
    const r = new Pcg32(seedFromName('ringspec-weights'));
    const counts = new Map<string, number>();
    const n = 4000;
    for (let i = 0; i < n; i++) {
      const c = ringSpecFromName(randomName(r)).spec.ringClass;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const total = ringClasses.reduce((a, c) => a + c.drawWeight, 0);
    for (const c of ringClasses) {
      const want = c.drawWeight / total;
      expect(Math.abs((counts.get(c.id) ?? 0) / n - want)).toBeLessThan(0.03);
    }
  });

  it('a ring with its star inside sits at Earth sunlight, radius = sqrt(L) AU (03)', () => {
    const inside = ringClasses.filter((c) => c.starInside);
    expect(inside.length).toBeGreaterThan(0);
    for (const rc of inside) {
      for (const sc of starClasses) {
        const { spec } = ringSpecFromName('coupling', { ringClass: rc.id, starClass: sc.id });
        const want = (spec.radiusM / 1.495978707e11) ** 2;
        // Equal unless the class's radius range could not reach the star's light.
        if (want >= sc.luminositySun[0] && want <= sc.luminositySun[1]) {
          expect(spec.star.luminositySun).toBeCloseTo(want, 12);
        }
      }
    }
  });
});

describe('shadow plates (02)', () => {
  it('hide the whole star on the smallest ring round the biggest star (review case)', () => {
    const inside = ringClasses.filter((c) => c.starInside);
    for (const rc of inside) {
      for (const sc of starClasses) {
        for (const radiusM of rc.radiusM) {
          for (const name of ['amber-hollow', 'golden-1', 'golden-2', 'golden-3']) {
            const { spec } = ringSpecFromName(name, {
              ringClass: rc.id,
              starClass: sc.id,
              radiusM,
            });
            expect(specProblems(spec)).toEqual([]);
          }
        }
      }
    }
  });
});

describe('presets', () => {
  it('one per ring class in content, keyed by class id', () => {
    expect(Object.keys(presets).sort()).toEqual(ringClasses.map((c) => c.id).sort());
  });

  it('every preset builds a valid ring with nothing to correct', () => {
    for (const [id, p] of Object.entries(presets)) {
      const { spec, corrected } = ringSpecFromName(`preset-${id}`, p);
      expect(specProblems(spec)).toEqual([]);
      expect(corrected).toEqual(p);
      expect(spec.ringClass).toBe(id);
      expect(sectorSizeM(spec)).toBe(ringClasses.find((c) => c.id === id)?.sectorSizeM);
    }
  });
});

describe('corrections (07)', () => {
  const smallLike = ringClasses.find(
    (c) => !c.starInside && c.light.some((l) => l.kind === 'orbital'),
  );

  it('squares on a ring without its star inside become its likeliest scheme, reported', () => {
    for (const rc of ringClasses.filter((c) => !c.starInside)) {
      const { spec, corrected } = ringSpecFromName('amber-hollow', {
        ringClass: rc.id,
        light: 'squares',
      });
      const best = [...rc.light].sort((a, b) => b.weight - a.weight)[0];
      expect(spec.light.kind).toBe(best?.kind);
      expect(corrected.light).toBe(best?.kind);
    }
  });

  it('squares on the small ring become orbital (task example)', () => {
    const { spec, corrected } = ringSpecFromName('amber-hollow', {
      ringClass: 'small',
      light: 'squares',
    });
    expect(spec.light.kind).toBe('orbital');
    expect(corrected).toEqual({ ringClass: 'small', light: 'orbital' });
  });

  it('an unknown class or star becomes the drawn one', () => {
    const plain = ringSpecFromName('amber-hollow').spec;
    const { spec, corrected } = ringSpecFromName('amber-hollow', {
      ringClass: 'no-such-class',
      starClass: 'no-such-star',
    });
    expect(spec.ringClass).toBe(plain.ringClass);
    expect(spec.star.starClass).toBe(plain.star.starClass);
    expect(corrected).toEqual({ ringClass: plain.ringClass, starClass: plain.star.starClass });
  });

  it('out-of-range numbers are clamped to the class and reported', () => {
    if (!smallLike) throw new Error('need a class with orbital light');
    const { spec, corrected } = ringSpecFromName('amber-hollow', {
      ringClass: smallLike.id,
      gravityG: 9,
      widthM: -5,
      oceanFraction: 2,
      radiusM: 1,
    });
    expect(spec.gravityG).toBe(smallLike.gravityG[1]);
    expect(corrected.gravityG).toBe(smallLike.gravityG[1]);
    expect(corrected.oceanFraction).toBe(1);
    expect(corrected.widthM).toBe(spec.widthM);
    expect(spec.radiusM).toBeGreaterThanOrEqual(smallLike.radiusM[0]);
    expect(corrected.radiusM).toBe(spec.radiusM);
    expect(specProblems(spec)).toEqual([]);
  });

  it('a day length on an orbital ring becomes its rotation period', () => {
    if (!smallLike) throw new Error('need a class with orbital light');
    const { spec, corrected } = ringSpecFromName('amber-hollow', {
      ringClass: smallLike.id,
      light: 'orbital',
      dayLengthS: 86400,
    });
    expect(corrected.dayLengthS).toBe(spec.rotationS);
  });

  it('a radius without a class picks a class that holds it', () => {
    for (const rc of ringClasses) {
      const r = Math.sqrt(rc.radiusM[0] * rc.radiusM[1]);
      const { spec, corrected } = ringSpecFromName('amber-hollow', { radiusM: r });
      expect(rc.radiusM[0] <= spec.radiusM && spec.radiusM <= rc.radiusM[1]).toBe(true);
      expect(corrected.ringClass).toBeUndefined();
    }
  });

  it('valid day length on a squares ring is kept', () => {
    const rc = ringClasses.find((c) => c.starInside);
    if (!rc) return;
    const { spec, corrected } = ringSpecFromName('amber-hollow', {
      ringClass: rc.id,
      dayLengthS: 108000,
    });
    expect(spec.light.kind).toBe('squares');
    expect(corrected.dayLengthS).toBe(108000);
    if (spec.light.kind === 'squares') {
      expect(spec.light.plates.periodS / spec.light.plates.count).toBeCloseTo(108000, 6);
    }
  });

  it('feeding corrected back in builds the same ring (1,000 random override sets)', () => {
    const r = new Pcg32(seedFromName('ringspec-overrides'));
    const kinds: LightKind[] = ['squares', 'orbital', 'artificial'];
    const ids = [...ringClasses.map((c) => c.id), 'nope'];
    const stars = [...starClasses.map((s) => s.id), 'nope'];
    for (let i = 0; i < 1000; i++) {
      const o: RingOverrides = {};
      const f = () => r.nextFloat() < 0.4;
      if (f()) o.ringClass = r.pick(ids);
      if (f()) o.radiusM = 10 ** r.range(4, 13);
      if (f()) o.widthM = 10 ** r.range(3, 10);
      if (f()) o.light = r.pick(kinds);
      if (f()) o.dayLengthS = 10 ** r.range(2, 7);
      if (f()) o.gravityG = r.range(-1, 3);
      if (f()) o.oceanFraction = r.range(-0.5, 1.5);
      if (f()) o.starClass = r.pick(stars);
      const name = randomName(r);
      const first = ringSpecFromName(name, o);
      const p = specProblems(first.spec);
      if (p.length) throw new Error(`${name} ${JSON.stringify(o)}: ${p.join('; ')}`);
      expect(Object.keys(first.corrected).sort()).toEqual(Object.keys(o).sort());
      const again = ringSpecFromName(name, first.corrected);
      expect(again.spec).toEqual(first.spec);
      expect(again.corrected).toEqual(first.corrected);
    }
  });

  it('NaN and Infinity are treated as absent values and reported', () => {
    const plain = ringSpecFromName('amber-hollow').spec;
    const { spec, corrected } = ringSpecFromName('amber-hollow', {
      gravityG: Number.NaN,
      widthM: Number.POSITIVE_INFINITY,
    });
    expect(spec.gravityG).toBe(plain.gravityG);
    expect(corrected.gravityG).toBe(plain.gravityG);
    expect(corrected.widthM).toBe(plain.widthM);
  });
});

describe('sectorSizeM', () => {
  it('throws for a class with no content file', () => {
    const { spec } = ringSpecFromName('amber-hollow');
    expect(() => sectorSizeM({ ...spec, ringClass: 'no-such-class' })).toThrow();
  });
});

describe('boundary and non-finite guards (#865)', () => {
  it('quantises open-upper ranges without clamping to lo and avoids huge-finite Infinity overflow', () => {
    const c = quantiseCircumference(1e7, [100, Number.POSITIVE_INFINITY]);
    expect(c).toBe(Math.round((2 * Math.PI * 1e7) / CIRC_QUANTUM_M) * CIRC_QUANTUM_M);

    const huge = quantiseCircumference(1e308, [100, Number.POSITIVE_INFINITY]);
    expect(Number.isFinite(huge)).toBe(true);
    expect(huge).toBeGreaterThan(0);

    const inverted = quantiseCircumference(1e308, [Number.POSITIVE_INFINITY, 100]);
    expect(Number.isFinite(inverted)).toBe(true);
    expect(inverted).toBeGreaterThan(0);
  });

  it('guards non-finite u and NaN weights in weighted()', () => {
    const items = [
      { id: 'first', w: 1 },
      { id: 'second', w: 2 },
    ] as const;
    expect(weighted(items, (x) => x.w, Number.NaN).id).toBe('first');
    expect(weighted(items, (x) => (x.id === 'first' ? Number.NaN : x.w), 0.5).id).toBe('second');
  });

  it('reports specProblems cleanly when star radius exceeds ring radius or denominator is zero', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'great', light: 'squares' });
    const tinyRadiusSpec = {
      ...spec,
      radiusM: 1,
      circumferenceM: CIRC_QUANTUM_M,
      spinMps: 0,
      rotationS: 1,
    };
    const problems = specProblems(tinyRadiusSpec);
    expect(problems).toContain('star wider than the ring');
    expect(problems).toContain('spin != sqrt(g r)');
  });

  it('guards negative/64-bit hex16 seeds, null specs/overrides, spinFor overflow, logDistance NaN, and malformed specProblems (#1953)', () => {
    const { spec } = ringSpecFromName('amber-hollow');

    // Negative seed must format as unsigned 64-bit hex (never '00000000000000-1').
    const negKey = ringKey({ ...spec, seed: -1n });
    expect(negKey).toMatch(/^[^:]+:ffffffffffffffff:[0-9a-f]{16}$/);
    expect(canonicalSpec({ ...spec, seed: -1n })).toContain('"seed":"ffffffffffffffff"');

    // Null/non-object spec or non-bigint seed throws descriptive RangeError.
    expect(() => ringKey(null as unknown as RingSpec)).toThrow(RangeError);
    expect(() => canonicalSpec(null as unknown as RingSpec)).toThrow(RangeError);
    expect(() => ringKey({ ...spec, seed: 42 as unknown as bigint })).toThrow(RangeError);
    expect(() => ringSpecFromSeed(42 as unknown as bigint, 'test')).toThrow(RangeError);
    expect(() => ringSpecFromSeed(1n, null as unknown as string)).toThrow(RangeError);
    expect(() => ringSpecFromName(null as unknown as string)).toThrow(RangeError);

    // Null overrides must default to {} cleanly.
    const fromNull = ringSpecFromName('amber-hollow', null as unknown as RingOverrides);
    expect(fromNull.spec).toEqual(spec);

    // spinFor handles huge finite inputs without overflowing product to Infinity.
    const midHugeSpin = spinFor(1e200, 1e200);
    expect(Number.isFinite(midHugeSpin)).toBe(true);
    expect(midHugeSpin).toBeCloseTo(Math.sqrt(G0) * 1e200, -190);
    const hugeSpin = spinFor(1e308, 1e308);
    expect(Number.isFinite(hugeSpin)).toBe(true);
    expect(hugeSpin).toBeGreaterThan(0);

    // logDistance rejects non-positive / non-finite values without NaN.
    expect(logDistance(0, [1, 10])).toBe(Number.POSITIVE_INFINITY);
    expect(logDistance(-5, [1, 10])).toBe(Number.POSITIVE_INFINITY);
    expect(logDistance(Number.NaN, [1, 10])).toBe(Number.POSITIVE_INFINITY);

    // specProblems reports missing/null spec or nested sections instead of throwing TypeError.
    expect(specProblems(null as unknown as RingSpec).length).toBeGreaterThan(0);
    expect(
      specProblems({ ...spec, star: null as unknown as RingSpec['star'] }).length,
    ).toBeGreaterThan(0);
    expect(
      specProblems({ ...spec, light: null as unknown as RingSpec['light'] }).length,
    ).toBeGreaterThan(0);
    expect(
      specProblems({ ...spec, atmosphere: null as unknown as RingSpec['atmosphere'] }).length,
    ).toBeGreaterThan(0);

    // Rejects arrays, cyclic objects, -0 oceanFraction, and missing light sub-blocks safely.
    expect(() => ringKey([] as unknown as RingSpec)).toThrow(RangeError);
    expect(() => canonicalSpec([] as unknown as RingSpec)).toThrow(RangeError);
    expect(() => sectorSizeM(null as unknown as RingSpec)).toThrow(RangeError);
    expect(() => sectorSizeM([] as unknown as RingSpec)).toThrow(RangeError);
    const cyclicSpec: Record<string, unknown> = { ...spec };
    cyclicSpec.self = cyclicSpec;
    expect(() => canonicalSpec(cyclicSpec as unknown as RingSpec)).toThrow(RangeError);
    expect(specProblems(cyclicSpec as unknown as RingSpec).some((m) => /cyclic/i.test(m))).toBe(
      true,
    );
    expect(() => weighted(null as unknown as readonly number[], (x) => x, 0.5)).toThrow(RangeError);
    expect(Number.isFinite(quantiseCircumference(1e6, null as never))).toBe(true);

    const negZeroOcean = ringSpecFromName('amber-hollow', { oceanFraction: -0 });
    expect(Object.is(negZeroOcean.spec.oceanFraction, 0)).toBe(true);
    expect(Object.is(negZeroOcean.corrected.oceanFraction, 0)).toBe(true);
    expect(ringSpecFromName('amber-hollow', [] as unknown as RingOverrides).spec).toEqual(spec);

    expect(specProblems([] as unknown as RingSpec)).toEqual(['spec must be an object']);
    const { spec: sqSpec } = ringSpecFromName('amber-hollow', {
      ringClass: 'great',
      light: 'squares',
    });
    expect(
      specProblems({
        ...sqSpec,
        light: { kind: 'squares', plates: null as never },
      }),
    ).toContain('missing plates');
    const { spec: orbSpec } = ringSpecFromName('amber-hollow', {
      ringClass: 'orbital',
      light: 'orbital',
    });
    expect(
      specProblems({
        ...orbSpec,
        light: { kind: 'orbital', orbit: null as never },
      }),
    ).toContain('missing orbit');
    const { spec: artSpec } = ringSpecFromName('amber-hollow', {
      ringClass: 'tuned',
      light: 'artificial',
    });
    expect(
      specProblems({
        ...artSpec,
        light: { kind: 'artificial', artificial: null as never },
      }),
    ).toContain('missing artificial light');
    expect(
      specProblems({
        ...spec,
        atmosphere: { ...spec.atmosphere, tintRGB: null as never },
      }),
    ).toContain('missing atmosphere tintRGB');
    expect(
      specProblems({
        ...spec,
        star: { ...spec.star, colorRGB: null as never },
      }),
    ).toContain('missing star colorRGB');
    expect(
      specProblems({
        ...spec,
        atmosphere: { ...spec.atmosphere, tintRGB: [1, 0.5] as never },
      }),
    ).toContain('missing atmosphere tintRGB');

    // Tiny positive quantumM must not overflow maxQuantumN to Infinity.
    const tinyQuantumCirc = quantiseCircumference(1e308, [1e307, 1e308], 1e-308);
    expect(Number.isFinite(tinyQuantumCirc)).toBe(true);
    expect(tinyQuantumCirc).toBeGreaterThan(0);

    // Own __proto__ property on an untrusted spec object serializes safely without prototype mutation.
    const protoSpec = { ...spec } as Record<string, unknown>;
    Object.defineProperty(protoSpec, '__proto__', {
      value: { polluted: true },
      enumerable: true,
    });
    const canon = canonicalSpec(protoSpec as unknown as RingSpec);
    expect(canon).toContain('"__proto__":{"polluted":true}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Prototype-inherited overrides & options must be ignored; control-char/oversized generator falls back cleanly.
    const inheritedOverrides = Object.create({
      ends: 'caps',
      bands: 6,
      ringClass: 'great',
      radiusM: 500_000,
      oceanFraction: 0.99,
      generator: 'oneill-banded-v1',
    }) as RingOverrides;
    const fromInherited = ringSpecFromName(
      'amber-hollow',
      inheritedOverrides,
      Object.create({ classAtmosphere: true }),
    );
    expect(fromInherited.spec).toEqual(spec);
    expect(fromInherited.corrected).toEqual({});

    const badGen = ringSpecFromName('amber-hollow', { generator: 'oneill\x00v1' });
    expect(badGen.spec.generator).toBeUndefined();
    expect(badGen.corrected.generator).toBe('ring-v1');
    const longGen = ringSpecFromName('amber-hollow', { generator: 'a'.repeat(120) });
    expect(longGen.spec.generator).toBeUndefined();
    expect(longGen.corrected.generator).toBe('ring-v1');

    // ringKey & sectorSizeM reject invalid/colon/control-char/inherited gen, seed, and ringClass,
    // while remaining backward-compatible with minimal stubs that omit gen (undefined).
    expect(() => ringKey({ ...spec, gen: '' })).toThrow(RangeError);
    expect(() => ringKey({ ...spec, gen: '1:evil' })).toThrow(RangeError);
    expect(() => ringKey({ ...spec, gen: '1\nbad' })).toThrow(RangeError);
    expect(() => ringKey(Object.create(spec) as RingSpec)).toThrow(RangeError);
    const minimalStub = { seed: 42n } as unknown as RingSpec;
    expect(ringKey(minimalStub)).toMatch(/^undefined:000000000000002a:/);
    const inheritedGenStub = Object.assign(Object.create({ gen: 'proto-gen' }), {
      seed: 42n,
    }) as unknown as RingSpec;
    expect(ringKey(inheritedGenStub)).toBe(ringKey(minimalStub));
    expect(() => sectorSizeM(Object.create(spec) as RingSpec)).toThrow(RangeError);
    expect(() => sectorSizeM({ ...spec, ringClass: '' })).toThrow(RangeError);

    // specProblems rejects array sub-blocks, non-numeric RGB elements, and control-char generators.
    expect(specProblems({ ...spec, star: [] as unknown as RingSpec['star'] })).toContain(
      'missing star',
    );
    expect(specProblems({ ...spec, light: [] as unknown as RingSpec['light'] })).toContain(
      'missing light',
    );
    expect(
      specProblems({ ...spec, atmosphere: [] as unknown as RingSpec['atmosphere'] }),
    ).toContain('missing atmosphere');
    expect(
      specProblems({
        ...spec,
        atmosphere: {
          ...spec.atmosphere,
          tintRGB: [0, '1', 0] as unknown as RingSpec['atmosphere']['tintRGB'],
        },
      }),
    ).toContain('missing atmosphere tintRGB');
    expect(
      specProblems({
        ...spec,
        star: { ...spec.star, colorRGB: [-0.1, 1, 0] as unknown as RingSpec['star']['colorRGB'] },
      }),
    ).toContain('missing star colorRGB');
    expect(specProblems({ ...spec, generator: 'bad\u0085gen' })).toContain('invalid generator');
    expect(specProblems({ ...spec, terrainVersion: 3 as unknown as 1 | 2 })).toContain(
      'invalid terrainVersion 3',
    );
  });

  it('keeps terrainVersion omitted by default and on explicit v1 while passing through v2 (#5950)', () => {
    const legacy = ringSpecFromName('amber-hollow');
    const explicitV1 = ringSpecFromName('amber-hollow', {}, { terrainVersion: 1 });
    const explicitV2 = ringSpecFromName('amber-hollow', {}, { terrainVersion: 2 });
    const inheritedV2 = ringSpecFromName(
      'amber-hollow',
      {},
      Object.create({ terrainVersion: 2 }) as { terrainVersion?: 1 | 2 },
    );

    expect(legacy.spec.terrainVersion).toBeUndefined();
    expect(explicitV1.spec.terrainVersion).toBeUndefined();
    expect(explicitV1.spec).toEqual(legacy.spec);
    expect(ringKey(explicitV1.spec)).toBe(ringKey(legacy.spec));

    expect(explicitV2.spec.terrainVersion).toBe(2);
    expect(ringKey(explicitV2.spec)).not.toBe(ringKey(legacy.spec));
    expect(specProblems(explicitV2.spec)).toEqual([]);

    expect(inheritedV2.spec.terrainVersion).toBeUndefined();
    expect(inheritedV2.spec).toEqual(legacy.spec);

    expect(parseTerrainVersionParam('1')).toBe(1);
    expect(parseTerrainVersionParam(' 2 ')).toBe(2);
    expect(parseTerrainVersionParam(1)).toBe(1);
    expect(parseTerrainVersionParam(2)).toBe(2);
    expect(parseTerrainVersionParam('3')).toBeUndefined();
    expect(parseTerrainVersionParam('')).toBeUndefined();
    expect(parseTerrainVersionParam(null)).toBeUndefined();
  });

  it('computes sectorCounts, isValidSectorIndex, sectorOf, and placeFromAddress cleanly (#5924)', () => {
    const { spec } = ringSpecFromName('amber-hollow');
    const size = sectorSizeM(spec);
    const counts = sectorCounts(spec);
    expect(counts.along).toBe(Math.ceil(spec.circumferenceM / size));
    expect(counts.maxAbsJ).toBeGreaterThanOrEqual(0);
    expect(isValidSectorIndex(spec, 0, 0)).toBe(true);
    expect(isValidSectorIndex(spec, counts.along - 1, counts.maxAbsJ)).toBe(true);
    expect(isValidSectorIndex(spec, -1, 0)).toBe(false);
    expect(isValidSectorIndex(spec, counts.along, 0)).toBe(false);
    expect(isValidSectorIndex(spec, 0, counts.maxAbsJ + 1)).toBe(false);

    const encode = (i: number, j: number) => `${i}/${j}`;
    const decode = (s: string): [number, number] | null => {
      const m = /^(\d+)\/(-?\d+)$/.exec(s);
      return m ? [Number(m[1]), Number(m[2])] : null;
    };

    const bare = placeFromAddress(spec, { ring: 'amber-hollow', overrides: {}, flags: [] });
    expect(bare?.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
    expect(bare?.look).toEqual([0, 0]);

    const atPos = { ts0: 5, s: 12.5, u: size * 1.4, h: 0 };
    const off = sectorOffsetAt(spec, atPos);
    const sec = sectorOf(spec, atPos, encode);
    expect(sec.sector).toBe(encode(off.i, off.j));
    const placed = placeFromAddress(
      spec,
      {
        ring: 'amber-hollow',
        sector: sec.sector,
        x: off.x,
        y: off.y,
        look: [90, -15],
        alt: 25,
        overrides: {},
        flags: [],
      },
      decode,
    );
    if (!placed) throw new Error('expected placed result');
    expect(Math.abs(absS(placed.pos) - absS(atPos))).toBeLessThan(1e-6);
    expect(placed.pos.u).toBeCloseTo(atPos.u, 6);
    expect(placed.altM).toBe(25);
    expect(() =>
      placeFromAddress(spec, { ring: 'amber-hollow', sector: '0/0', overrides: {}, flags: [] }),
    ).toThrow(TypeError);
    expect(
      placeFromAddress(
        spec,
        { ring: 'amber-hollow', sector: `${counts.along}/0`, overrides: {}, flags: [] },
        decode,
      ),
    ).toBeNull();
    expect(isValidSectorIndex({ ...spec, widthM: 0 }, 0, 0)).toBe(false);
    expect(
      sectorOffsetAt(spec, { ts0: 1e308, s: 12, u: Number.NaN, h: 0 }).i,
    ).toBeGreaterThanOrEqual(0);
  });
});
