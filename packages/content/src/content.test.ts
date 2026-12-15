import type { KnownRingClass, KnownStarClass } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  formatIssues,
  loadContent,
  material,
  materials,
  plantSpeciesFor,
  provinceStyles,
  ringClass,
  ringClasses,
  starClass,
  starClasses,
  validate,
  validateContent,
  waterLooks,
} from './index.ts';
import { validatePlantSpecies } from './life/load.ts';
import { AU_M, areaM2, EARTH_AREA_M2, rotationS, spinMps } from './physics.ts';
import { assertSupported, checkSchema, type Schema } from './schema-check.ts';
import { loadWaterLooks, resolveWaterLook, validateWaterLooks } from './water/load.ts';

// Lazy glob: lists the files without loading them.
const STILLS = Object.keys(import.meta.glob('../../../assets/concepts/**/*.jpg'));
const RING_CLASSES: KnownRingClass[] = ['bishop', 'great', 'orbital', 'small', 'tuned'];
const STAR_CLASSES: KnownStarClass[] = ['binary', 'orange', 'red', 'white', 'yellow'];

const real = {
  ringClasses: import.meta.glob('./ring-classes/*.json', { eager: true }),
  starClasses: import.meta.glob('./star-classes/*.json', { eager: true }),
  materials: import.meta.glob('./materials/*.json', { eager: true }),
  provinceStyles: import.meta.glob('./province-styles/*.json', { eager: true }),
};

describe('content files', () => {
  it('are all valid', () => {
    const issues = validate();
    expect(formatIssues(issues)).toBe('');
  });

  it('include every shipped ring class and star class (more may be added as files)', () => {
    expect(ringClasses.map((r) => r.id)).toEqual(expect.arrayContaining(RING_CLASSES));
    expect(starClasses.map((s) => s.id)).toEqual(expect.arrayContaining(STAR_CLASSES));
    for (const id of RING_CLASSES) expect(ringClass(id).id).toBe(id);
    for (const id of STAR_CLASSES) expect(starClass(id).id).toBe(id);
  });

  it('are sorted by id', () => {
    const sorted = (xs: readonly (string | number)[]) => [...xs].sort((a, b) => (a < b ? -1 : 1));
    expect(provinceStyles.map((p) => p.id)).toEqual(sorted(provinceStyles.map((p) => p.id)));
    expect(materials.map((m) => m.id)).toEqual(sorted(materials.map((m) => m.id)));
  });

  it('keep the M1 material ids stable (they are stored in tiles); new materials may be added', () => {
    const ids = Object.fromEntries(materials.map((m) => [m.key, m.id]));
    expect(ids).toMatchObject({ water: 0, sand: 1, grass: 2, rock: 3, snow: 4, foundation: 5 });
  });

  it('have four to six M1 province styles, each named after a concept still that exists', () => {
    expect(provinceStyles.length).toBeGreaterThanOrEqual(4);
    expect(provinceStyles.length).toBeLessThanOrEqual(6);
    for (const p of provinceStyles) expect(STILLS, p.id).toContain(`../../../${p.concept}`);
  });

  it('keep base terrain materials and province-shifted albedos within grounded linear PBR ranges (#1081)', () => {
    const byKey = new Map(materials.map((m) => [m.key, m]));
    const grass = byKey.get('grass');
    const rock = byKey.get('rock');
    const sand = byKey.get('sand');
    const snow = byKey.get('snow');
    if (!grass || !rock || !sand || !snow) throw new Error('missing core terrain materials');

    // Physically plausible linear PBR base albedos (not sRGB-encoded values or neon/clipped peaks).
    expect(grass.baseColorRGB[1]).toBeLessThanOrEqual(0.2);
    expect(Math.max(...rock.baseColorRGB)).toBeLessThanOrEqual(0.2);
    expect(Math.max(...sand.baseColorRGB)).toBeLessThanOrEqual(0.45);
    expect(Math.max(...snow.baseColorRGB)).toBeLessThanOrEqual(0.8);

    // Effective province-shifted albedos remain physically bounded without washing out under daylight.
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    for (const p of provinceStyles) {
      for (const [key, offset] of Object.entries(p.paletteOffsets)) {
        const base = byKey.get(key);
        if (!base) continue;
        const effective = [
          clamp01(base.baseColorRGB[0] + offset[0]),
          clamp01(base.baseColorRGB[1] + offset[1]),
          clamp01(base.baseColorRGB[2] + offset[2]),
        ] as const;
        if (key === 'grass') {
          expect(effective[1], `${p.id} grass G`).toBeLessThanOrEqual(0.25);
        } else if (key === 'rock') {
          expect(Math.max(...effective), `${p.id} rock max`).toBeLessThanOrEqual(0.35);
        } else if (key === 'sand') {
          expect(Math.max(...effective), `${p.id} sand max`).toBeLessThanOrEqual(0.65);
        } else if (key === 'snow') {
          expect(Math.max(...effective), `${p.id} snow max`).toBeLessThanOrEqual(0.85);
        }
      }
    }
  });
});

describe('ring classes follow design section 01', () => {
  // The table in 01 (and its worked tuned example), as printed. Tolerance: 1%, or half
  // the last printed digit where the table rounds more coarsely than that.
  const table: Record<
    KnownRingClass,
    { spinKmS: [number, number]; period: [number, number]; earths?: [number, number] }
  > = {
    great: { spinKmS: [1225, 1], period: [9.1 * 86400, 0.05 * 86400], earths: [3e6, 0.5e6] },
    orbital: { spinKmS: [135, 1], period: [24 * 3600, 0.5 * 3600], earths: [137, 1] },
    small: { spinKmS: [7, 0.5], period: [75 * 60, 0.5 * 60], earths: [0.02, 0.005] },
    // 01 prints 34 minutes; the formula gives 33.4 (issue #50).
    bishop: { spinKmS: [3.1, 0.05], period: [33.4 * 60, 0.05 * 60], earths: [0.006, 0.0005] },
    tuned: { spinKmS: [31.3, 0.05], period: [5.6 * 3600, 0.05 * 3600], earths: [25, 0.5] },
  };
  const near = (got: number, [want, half]: [number, number]) =>
    Math.abs(got - want) <= Math.max(0.01 * want, half);

  for (const rc of RING_CLASSES) {
    it(`${rc}: reference spin, period and area match the 01 table`, () => {
      const { radiusM, widthM, gravityG } = ringClass(rc).reference;
      const row = table[rc];
      const v = spinMps(radiusM, gravityG) / 1000;
      const t = rotationS(radiusM, gravityG);
      expect(near(v, row.spinKmS), `spin ${v} km/s`).toBe(true);
      expect(near(t, row.period), `period ${t} s`).toBe(true);
      if (row.earths) {
        const e = areaM2(radiusM, widthM) / EARTH_AREA_M2;
        expect(near(e, row.earths), `area ${e} Earths`).toBe(true);
      }
    });
  }

  it('spin and period satisfy v = sqrt(g r) and T = 2 pi r / v at every corner of each class', () => {
    for (const rc of ringClasses) {
      for (const r of rc.radiusM) {
        for (const g of rc.gravityG) {
          const v = spinMps(r, g);
          expect(v * v).toBeCloseTo(g * 9.80665 * r, -2);
          expect(rotationS(r, g) * v).toBeCloseTo(2 * Math.PI * r, -2);
        }
      }
    }
  });

  it('keep gravity within the 0.3 g to 1.5 g of 03', () => {
    for (const rc of ringClasses) {
      expect(rc.gravityG[0]).toBeGreaterThanOrEqual(0.3);
      expect(rc.gravityG[1]).toBeLessThanOrEqual(1.5);
    }
  });

  it('place every star class at a distance a great ring can have (03: the radius follows the star)', () => {
    const great = ringClass('great');
    for (const s of starClasses) {
      const [lo, hi] = s.luminositySun.map((l) => Math.sqrt(l) * AU_M);
      expect(lo, s.id).toBeGreaterThanOrEqual(great.radiusM[0] * 0.99);
      expect(hi, s.id).toBeLessThanOrEqual(great.radiusM[1] * 1.01);
    }
  });
});

describe('light schemes follow design section 02', () => {
  const share = (id: string, kind: string) => {
    const opts = ringClass(id).light;
    const total = opts.reduce((a, o) => a + o.weight, 0);
    return (opts.find((o) => o.kind === kind)?.weight ?? 0) / total;
  };

  it('rings with their star inside use shadow squares only; no other ring can', () => {
    expect(ringClass('great').starInside).toBe(true);
    expect(ringClass('great').light.map((l) => l.kind)).toEqual(['squares']);
    for (const rc of ringClasses.filter((r) => !r.starInside)) {
      expect(rc.light.some((l) => l.kind === 'squares')).toBe(false);
      expect(rc.light.some((l) => l.kind === 'orbital')).toBe(true);
    }
  });

  it('make artificial light more likely the smaller the ring', () => {
    const bySize = [...ringClasses].sort((a, b) => b.radiusM[0] - a.radiusM[0]).map((r) => r.id);
    const shares = bySize.map((id) => share(id, 'artificial'));
    for (let i = 1; i < shares.length; i++)
      expect(shares[i]).toBeGreaterThanOrEqual(shares[i - 1] ?? 0);
  });
});

describe('loading by folder scan', () => {
  it('picks up a new file with no code change', () => {
    const c = loadContent({
      ringClasses: {},
      starClasses: {},
      materials: import.meta.glob('./fixtures/discovery/materials/*.json', { eager: true }),
      provinceStyles: {},
    });
    expect(c.materials.map((m) => m.key)).toEqual(['moss', 'lichen']);
    expect(validateContent(c)).toEqual([]);
  });

  it('picks up a new ring class and star class with no code change (the sets are open)', () => {
    const c = loadContent({
      ...real,
      ringClasses: {
        ...real.ringClasses,
        ...import.meta.glob('./fixtures/discovery/ring-classes/*.json', { eager: true }),
      },
      starClasses: {
        ...real.starClasses,
        ...import.meta.glob('./fixtures/discovery/star-classes/*.json', { eager: true }),
      },
    });
    expect(c.ringClasses.map((r) => r.id)).toContain('spindle');
    expect(c.starClasses.map((s) => s.id)).toContain('blue');
    expect(formatIssues(validateContent(c))).toBe('');
  });

  it('requires starInside on every ring class', () => {
    const { starInside: _omitted, ...orbital } = ringClass('orbital');
    const c = loadContent({ ...real, ringClasses: { './ring-classes/orbital.json': orbital } });
    expect(formatIssues(validateContent(c))).toContain(
      'orbital.json: /: missing required property "starInside"',
    );
  });

  it('reports a file whose root is not an object by name, instead of throwing', () => {
    const c = loadContent({
      ...real,
      materials: import.meta.glob('./fixtures/null-root/materials/*.json', { eager: true }),
    });
    expect(formatIssues(validateContent(c))).toContain('empty.json: /: expected an object');
  });

  it('ignores inherited names: an undeclared "constructor" key is still unknown', () => {
    const water = { ...materials[0], constructor: 123 };
    const c = loadContent({ ...real, materials: { './materials/water.json': water } });
    expect(formatIssues(validateContent(c))).toContain('unknown property "constructor"');
  });

  it('rejects a file that breaks the schema, with the file and the property named', () => {
    const c = loadContent({
      ...real,
      ringClasses: import.meta.glob('./fixtures/bad/ring-classes/huge.json', { eager: true }),
    });
    const text = formatIssues(validateContent(c));
    expect(text).toContain('huge.json: /id: "Huge!" does not match');
    expect(text).toContain('huge.json: /: unknown property "colour"');
    expect(text).toContain('huge.json: /: missing required property "gravityG"');
    expect(text).toContain('huge.json: /radiusM/0: -1 is below the minimum 0');
  });

  it('rejects rule breaks: squares on a small ring, walls that leak air, duplicate ids, wrong names', () => {
    const c = loadContent({
      ...real,
      ringClasses: import.meta.glob('./fixtures/bad/ring-classes/small.json', { eager: true }),
      materials: import.meta.glob('./fixtures/bad/materials/*.json', { eager: true }),
    });
    const text = formatIssues(validateContent(c));
    expect(text).toContain(
      'small.json: light/0 (squares): shadow squares need the star inside the ring',
    );
    expect(text).toContain('small.json: rimWallHeightM min 50000 m cannot hold air at 0.5 g');
    expect(text).toMatch(
      /water\.json: id 0 is already used by .*mud\.json|mud\.json: id 0 is already used/,
    );
    expect(text).toContain('mud.json: file name must be "dirt.json"');
  });
});

describe('schema-check and loader hardening (#1977)', () => {
  it('detects cyclic $ref chains and rejects non-#/$defs/ refs without overflowing the stack', () => {
    const cyclic: Schema = {
      $ref: '#/$defs/a',
      $defs: {
        a: { $ref: '#/$defs/b' },
        b: { $ref: '#/$defs/a' },
      },
    };
    const cycleErrors = checkSchema(42, cyclic);
    expect(cycleErrors.length).toBeGreaterThan(0);
    expect(cycleErrors[0]).toMatch(/cyclic schema \$ref/i);

    // Valid recursive data schemas (where $ref descends into a child property) must still pass.
    const treeSchema: Schema = {
      $ref: '#/$defs/node',
      $defs: {
        node: {
          type: 'object',
          required: ['v'],
          properties: {
            v: { type: 'number' },
            child: { $ref: '#/$defs/node' },
          },
          additionalProperties: false,
        },
      },
    };
    expect(checkSchema({ v: 1, child: { v: 2 } }, treeSchema)).toEqual([]);

    const badPrefix: Schema = {
      $ref: 'a',
      $defs: { a: { type: 'number' } },
    };
    const prefixErrors = checkSchema(42, badPrefix);
    expect(prefixErrors.length).toBeGreaterThan(0);
    expect(prefixErrors[0]).toMatch(/not supported/i);
  });

  it('handles additionalProperties: null, sparse arrays, non-JSON enum values, and malformed assertSupported schemas', () => {
    const nullAdditional: Schema = {
      type: 'object',
      properties: { ok: { type: 'number' } },
      additionalProperties: null as unknown as boolean,
    };
    expect(() => checkSchema({ ok: 1, extra: 2 }, nullAdditional)).not.toThrow();

    const sparse: unknown[] = new Array(3);
    sparse[0] = 1;
    sparse[2] = 3;
    const arraySchema: Schema = { type: 'array', minItems: 3, items: { type: 'number' } };
    const sparseErrors = checkSchema(sparse, arraySchema);
    expect(sparseErrors).toContain('/1: expected a finite number');

    const enumSchema: Schema = { enum: ['a', 'b'] };
    expect(() => checkSchema(1n, enumSchema)).not.toThrow();
    expect(checkSchema(1n, enumSchema)[0]).toContain('is not one of');

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => checkSchema(circular, enumSchema)).not.toThrow();
    expect(checkSchema(circular, enumSchema)[0]).toContain('is not one of');

    expect(() => assertSupported({ properties: null })).toThrow(/must be an object/i);
    expect(() => assertSupported({ $defs: [] })).toThrow(/must be an object/i);
  });

  it('keeps loadContent sorting deterministic on non-finite or mixed-type ids and detects duplicate ids with empty file keys', () => {
    const mA = loadContent({
      ringClasses: {},
      starClasses: {},
      materials: {
        'b.json': { ...materials[0], id: '1' as unknown as number },
        'a.json': { ...materials[0], id: 1 },
        'c.json': { ...materials[0], id: Number.NaN },
      },
      provinceStyles: {},
    });
    const mB = loadContent({
      ringClasses: {},
      starClasses: {},
      materials: {
        'c.json': { ...materials[0], id: Number.NaN },
        'a.json': { ...materials[0], id: 1 },
        'b.json': { ...materials[0], id: '1' as unknown as number },
      },
      provinceStyles: {},
    });
    expect(mA.files.materials.map((f) => f.file)).toEqual(mB.files.materials.map((f) => f.file));

    const emptyKeyDup = loadContent({
      ...real,
      materials: {
        '': { ...materials[0] },
        './materials/water.json': { ...materials[0] },
      },
    });
    expect(formatIssues(validateContent(emptyKeyDup))).toMatch(/id 0 is already used/);
  });

  it('does not treat inherited prototype default/id/key properties as own module fields', () => {
    const proto = { default: { ...materials[0] }, id: 'inherited', key: 'inherited' };
    const bare = Object.create(proto) as Record<string, unknown>;
    const loaded = loadContent({
      ringClasses: {},
      starClasses: {},
      materials: { './materials/bad.json': bare },
      provinceStyles: {},
    });
    expect(formatIssues(validateContent(loaded))).toContain('missing required property "id"');
  });

  it('rejects zero-reference star math (b === 0) instead of bypassing relative tolerance via NaN', () => {
    const zeroStar = {
      ...starClass('yellow'),
      typicalLuminositySun: 0,
      typicalDistanceM: 0,
    };
    const loaded = loadContent({
      ...real,
      starClasses: { ...real.starClasses, './star-classes/yellow.json': zeroStar },
    });
    const issues = validateContent(loaded);
    expect(issues.length).toBeGreaterThan(0);

    // Cyclic schema object, null/array modules, and missing loaded content do not throw.
    const cyclicSchema: Record<string, unknown> = { type: 'object' };
    cyclicSchema.additionalProperties = cyclicSchema;
    expect(() => assertSupported(cyclicSchema)).not.toThrow();
    expect(checkSchema({ a: 1 }, null as unknown as Schema)).toEqual([]);
    expect(loadContent(null as never).ringClasses).toEqual([]);
    expect(validateContent(null as never).length).toBeGreaterThan(0);
  });

  it('guards invalid regex patterns, non-serialisable enums, cyclic values, Windows paths, and malformed entries', () => {
    // Invalid pattern reports an issue instead of throwing SyntaxError.
    const badPat = checkSchema('abc', { type: 'string', pattern: '[' });
    expect(badPat).toHaveLength(1);
    expect(badPat[0]).toContain('invalid schema pattern');

    // Non-JSON-serialisable enum (BigInt) formats safely instead of throwing TypeError.
    const bigEnum = checkSchema('x', { enum: [1n as unknown] });
    expect(bigEnum).toHaveLength(1);
    expect(bigEnum[0]).toContain('is not one of');

    // Cyclic object & array values report a cycle issue instead of stack overflow; DAG-shared refs pass.
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj.self = cyclicObj;
    const recObjSchema: Schema = { type: 'object', additionalProperties: { $ref: '#/$defs/node' } };
    recObjSchema.$defs = { node: recObjSchema };
    expect(checkSchema(cyclicObj, recObjSchema).some((e) => e.includes('cyclic value'))).toBe(true);

    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const recArrSchema: Schema = { type: 'array', items: { $ref: '#/$defs/arr' } };
    recArrSchema.$defs = { arr: recArrSchema };
    expect(checkSchema(cyclicArr, recArrSchema).some((e) => e.includes('cyclic value'))).toBe(true);

    const sharedLeaf = { leaf: 1 };
    const dagSchema: Schema = {
      type: 'object',
      properties: {
        a: { type: 'object', properties: { leaf: { type: 'number' } } },
        b: { type: 'object', properties: { leaf: { type: 'number' } } },
      },
    };
    expect(checkSchema({ a: sharedLeaf, b: sharedLeaf }, dagSchema)).toEqual([]);

    // Windows backslash paths match file names cleanly and malformed entries/issues do not crash.
    const winLoaded = loadContent({
      ringClasses: Object.fromEntries(
        Object.entries(real.ringClasses).map(([k, v]) => [k.replace(/\//g, '\\'), v]),
      ),
      starClasses: real.starClasses,
      materials: real.materials,
      provinceStyles: real.provinceStyles,
    });
    expect(validateContent(winLoaded)).toEqual([]);

    const malformed = {
      ...winLoaded,
      materials: undefined as unknown as typeof winLoaded.materials,
      files: { ...winLoaded.files, materials: [null as never] },
    };
    expect(formatIssues(validateContent(malformed))).toContain('malformed loaded entry');
    expect(formatIssues(null as never)).toBe('');
  });

  it('guards non-string $ref, null-proto unprintable values, array loaders, prototype waterLook, physics NaN, and Symbol keys', () => {
    // Non-string $ref & unprintable null-prototype enum/value never throw TypeError.
    const badRefErrors = checkSchema(42, { $ref: 123 as unknown as string });
    expect(badRefErrors).toHaveLength(1);
    expect(badRefErrors[0]).toContain('is not supported');

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.self = nullProto;
    const unprintableErrs = checkSchema(nullProto, { enum: ['ok'] });
    expect(unprintableErrs).toHaveLength(1);
    expect(unprintableErrs[0]).toContain('[unprintable]');

    // Array modules, array LoadedContent, array entries, and malformed formatIssues items do not crash.
    expect(loadContent([] as never).ringClasses).toEqual([]);
    expect(validateContent([] as never).length).toBeGreaterThan(0);
    expect(validatePlantSpecies([] as never, [] as never).length).toBeGreaterThan(0);
    expect(validateWaterLooks([] as never, [] as never).length).toBeGreaterThan(0);
    expect(formatIssues([[] as never, { file: 1 as never, message: 'x' }])).toBe('');

    // resolveWaterLook rejects array refs & prototype-inherited waterLook while returning default.
    const defaultLook = waterLooks().find((w) => w.key === 'default');
    expect(defaultLook).toBeDefined();
    const loadedWater = loadWaterLooks({ './default.json': defaultLook });
    const protoStyle = Object.create({ waterLook: 'missing-proto' }) as { id: string };
    protoStyle.id = 'test-style';
    expect(resolveWaterLook(loadedWater, { provinceStyles: [protoStyle] }, 'test-style').key).toBe(
      'default',
    );
    expect(resolveWaterLook(loadedWater, [] as never, 'test-style').key).toBe('default');
    expect(resolveWaterLook(loadedWater, { provinceStyles: [protoStyle] }, 123 as never).key).toBe(
      'default',
    );
    expect(validateWaterLooks(loadedWater, { provinceStyles: [protoStyle] })).toEqual([]);

    // Physics helpers stay finite (>= 0) on non-positive or non-finite inputs.
    expect(spinMps(-100, 1)).toBe(0);
    expect(spinMps(Number.NaN, 1)).toBe(0);
    expect(rotationS(0, 1)).toBe(0);
    expect(rotationS(1000, 0)).toBe(0);
    expect(areaM2(-10, 50)).toBe(0);
    expect(areaM2(1e308, 1e308)).toBe(0);

    // Non-string / Symbol keys on lookup helpers never throw Symbol-to-string TypeError.
    expect(() => ringClass(Symbol('x') as never)).toThrow(/no ring class "symbol"/);
    expect(() => starClass(Symbol('x') as never)).toThrow(/no star class "symbol"/);
    expect(() => material(Symbol('x') as never)).toThrow(/no material "symbol"/);
    expect(plantSpeciesFor(Symbol('x') as never)).toEqual([]);
  });

  it('defers assertSupported schema checks until explicit validation runs (#6295)', async () => {
    vi.resetModules();
    const schemaMod = await import('./schema-check.ts');
    const spy = vi.spyOn(schemaMod, 'assertSupported');
    try {
      const ringsMod = await import('./rings.ts');
      expect(ringsMod.ringClasses.length).toBeGreaterThanOrEqual(5);
      expect(ringsMod.starClasses.length).toBeGreaterThanOrEqual(5);
      expect(spy).not.toHaveBeenCalled();

      const freshIndex = await import('./index.ts');
      expect(freshIndex.ringClasses.length).toBeGreaterThanOrEqual(5);
      expect(spy).not.toHaveBeenCalled();

      expect(freshIndex.validate()).toEqual([]);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      vi.resetModules();
    }
  });
});
