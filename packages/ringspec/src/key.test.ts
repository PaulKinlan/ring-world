import type { RingSpec } from '@arcward/core';
import { fingerprint64 } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { cylinderPresets, presets, ringSpecFromName } from './index.ts';
import { canonicalSpec, ringKey, specFingerprint } from './key.ts';

const hex16Ref = (s: bigint) => BigInt.asUintN(64, s).toString(16).padStart(16, '0');
const utf8 = new TextEncoder();

function canonicalValueRef(v: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof v === 'bigint') return hex16Ref(v);
  if (typeof v === 'object' && v !== null) {
    if (seen.has(v)) throw new RangeError('canonicalSpec: cyclic reference in spec');
    seen.add(v);
    try {
      if (Array.isArray(v)) return v.map((item) => canonicalValueRef(item, seen));
      const out: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(v).sort()) {
        out[k] = canonicalValueRef((v as Record<string, unknown>)[k], seen);
      }
      return out;
    } finally {
      seen.delete(v);
    }
  }
  return v;
}

const canonicalSpecRef = (spec: RingSpec): string => JSON.stringify(canonicalValueRef(spec));
const ringKeyRef = (spec: RingSpec): string => {
  const { name: _name, ...built } = spec;
  const h = fingerprint64(utf8.encode(JSON.stringify(canonicalValueRef(built))));
  return `${spec.gen}:${hex16Ref(spec.seed)}:${h}`;
};

describe('canonicalSpec / specFingerprint / ringKey direct serializer parity (#6588)', () => {
  it('matches the reference serializer byte-for-byte across all presets and cylinder presets', () => {
    const allSpecs: RingSpec[] = [];
    for (const preset of Object.values(presets)) {
      allSpecs.push(ringSpecFromName('amber-hollow', preset).spec);
      allSpecs.push(ringSpecFromName('tavu-mirel', preset, { classAtmosphere: true }).spec);
    }
    for (const preset of Object.values(cylinderPresets)) {
      allSpecs.push(ringSpecFromName('rama-glass', preset).spec);
    }
    allSpecs.push({ ...ringSpecFromName('amber-hollow').spec, gen: '2' });
    for (const spec of allSpecs) {
      expect(canonicalSpec(spec)).toBe(canonicalSpecRef(spec));
      expect(specFingerprint(spec)).toBe(fingerprint64(utf8.encode(canonicalSpecRef(spec))));
      expect(ringKey(spec)).toBe(ringKeyRef(spec));
    }
  });

  it('matches reference on primitives, arrays, sparse arrays, escapes, surrogates, and >24 keys', () => {
    const sparse = [1, 2, 3];
    delete sparse[1];
    const arrWithToJson = Object.assign([1, 2], { toJSON: () => 'ignored' });
    const shared = { z: 1, a: 2 };
    const manyKeys: Record<string, number> = {};
    for (let i = 30; i >= 0; i--) manyKeys[`k${i}`] = i;
    const base = {
      seed: 0x0123_4567_89ab_cdefn,
      gen: '1-dev',
      name: 'root-name-ignored-by-ringKey',
      nested: { name: 'nested-name-kept', negZero: -0, posZero: 0 },
      specialNums: [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -0,
        1e-21,
        1e21,
      ],
      bigs: [0n, -1n, 1n << 63n, (1n << 80n) + 7n],
      omitted: undefined,
      fn: () => 42,
      sym: Symbol('skip'),
      arrSpecial: [undefined, () => 1, Symbol('x'), null, true, false],
      sparse,
      arrWithToJson,
      emptyObj: {},
      emptyArr: [],
      dagA: shared,
      dagB: shared,
      '-1': 'neg',
      '0': 'zero',
      '00': 'double-zero',
      '2': 'two',
      '10': 'ten',
      '1': 'one',
      '4294967294': 'max-idx',
      '4294967295': 'not-idx',
      escapes:
        'quote"backslash\\ctrl\x00\x08\x0c\n\r\t\x1futf8:café日本語🌍pair:\ud800\udfff:lone:\ud800-\udfff',
      'key"with\\slash\n': 'val',
      manyKeys,
    };
    const asSpec = base as unknown as RingSpec;
    expect(canonicalSpec(asSpec)).toBe(canonicalSpecRef(asSpec));
    expect(ringKey(asSpec)).toBe(ringKeyRef(asSpec));
    // Root name omitted, nested name retained.
    const renamed = { ...base, name: 'other-root' } as unknown as RingSpec;
    expect(ringKey(renamed)).toBe(ringKey(asSpec));
    const nestedRenamed = {
      ...base,
      nested: { ...base.nested, name: 'different-nested' },
    } as unknown as RingSpec;
    expect(ringKey(nestedRenamed)).not.toBe(ringKey(asSpec));
  });

  it('matches reference on non-plain prototypes, built-ins, __proto__, and own vs inherited toJSON', () => {
    const proto = {
      inherited: 'must-ignore',
      get toJSON() {
        throw new Error('prototype toJSON getter must not be invoked');
      },
    };
    const withProto = Object.assign(Object.create(proto) as Record<string, unknown>, {
      seed: 7n,
      gen: '1-dev',
      own: 1,
      date: new Date('2026-01-01T00:00:00Z'),
      re: /abc/gi,
      boxedNum: Object(5),
      boxedStr: Object('hi'),
      boxedBool: Object(true),
      bytes: new Uint8Array([1, 2, 3]),
      ownToJsonObj: {
        a: 2n,
        toJSON(this: Record<string, unknown>, k: string) {
          return { key: k, a: this.a, z: 1, b: 2 };
        },
      },
      ownToJsonArr: [
        {
          toJSON(k: string) {
            return `idx:${k}`;
          },
        },
        {
          toJSON() {
            return undefined;
          },
        },
      ],
      ownToJsonUndef: {
        toJSON() {
          return undefined;
        },
      },
    });
    const nonEnumToJson = { a: 1 };
    Object.defineProperty(nonEnumToJson, 'toJSON', { value: () => 'ignored', enumerable: false });
    withProto.nonEnumToJson = nonEnumToJson;
    Object.defineProperty(withProto, '__proto__', { value: { polluted: true }, enumerable: true });

    const asSpec = withProto as unknown as RingSpec;
    expect(canonicalSpec(asSpec)).toBe(canonicalSpecRef(asSpec));
    expect(ringKey(asSpec)).toBe(ringKeyRef(asSpec));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Own enumerable toJSON must still throw RangeError on a cyclic sibling before running.
    const cyclicToJson: Record<string, unknown> = {
      toJSON() {
        return 'should-not-run';
      },
    };
    cyclicToJson.self = cyclicToJson;
    expect(() => canonicalSpec(cyclicToJson as unknown as RingSpec)).toThrow(RangeError);
  });

  it('handles deep nesting (>16 Set upgrade), cycles, tracker recovery, and re-entrant getters', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 25; i++) deep = { child: deep };
    const deepSpec = { seed: 1n, gen: '1-dev', deep } as unknown as RingSpec;
    expect(canonicalSpec(deepSpec)).toBe(canonicalSpecRef(deepSpec));

    // Deep cycle (>16).
    const root: Record<string, unknown> = {};
    let cur = root;
    for (let i = 0; i < 20; i++) {
      const next: Record<string, unknown> = {};
      cur.next = next;
      cur = next;
    }
    cur.back = root;
    expect(() => canonicalSpec(root as unknown as RingSpec)).toThrow(RangeError);

    // Array cycle.
    const cycArr: unknown[] = [];
    cycArr.push(cycArr);
    expect(() => canonicalSpec({ a: cycArr } as unknown as RingSpec)).toThrow(RangeError);

    // Tracker stays clean after throws.
    expect(canonicalSpec(deepSpec)).toBe(canonicalSpecRef(deepSpec));

    // Re-entrant canonicalSpec inside a getter referencing the outer spec must not collide.
    let innerSeen = '';
    const outer: Record<string, unknown> = {
      a: 1,
      get b() {
        innerSeen = canonicalSpec({ seed: 2n, x: 3 } as unknown as RingSpec);
        return 2;
      },
    };
    expect(canonicalSpec(outer as unknown as RingSpec)).toBe('{"a":1,"b":2}');
    expect(innerSeen).toBe('{"seed":"0000000000000002","x":3}');
  });

  it('reflects in-place mutations immediately (no stale cache) and handles UTF-8 > 4096 B fallback', () => {
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const k0 = ringKey(spec);
    spec.oceanFraction = (spec.oceanFraction + 0.05) % 0.9;
    const k1 = ringKey(spec);
    expect(k1).not.toBe(k0);
    expect(k1).toBe(ringKeyRef(spec));
    spec.star.colorRGB = [0.25, 0.5, 0.75];
    expect(ringKey(spec)).toBe(ringKeyRef(spec));

    // Exceed 4096 B utf8Scratch (both ASCII > 4096 and multi-byte 3-byte UTF-8 > 1365 chars).
    for (const payload of ['x'.repeat(5000), '環'.repeat(1400), '🌍'.repeat(1200)]) {
      const big = { ...spec, note: payload } as unknown as RingSpec;
      expect(canonicalSpec(big)).toBe(canonicalSpecRef(big));
      expect(specFingerprint(big)).toBe(fingerprint64(utf8.encode(canonicalSpecRef(big))));
      expect(ringKey(big)).toBe(ringKeyRef(big));
    }
  });
});
