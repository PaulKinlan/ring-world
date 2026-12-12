import { afterEach, describe, expect, it, vi } from 'vitest';
import { META_TOOLS, validateArgs, validateSerializedArgs } from './index.ts';

const openCap = { input: META_TOOLS[1].inputSchema };

describe('bounded wide-object enumeration (#5345)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never calls Object.keys, Object.getOwnPropertyNames, or Reflect.ownKeys during validation', () => {
    const keysSpy = vi.spyOn(Object, 'keys');
    const namesSpy = vi.spyOn(Object, 'getOwnPropertyNames');
    const ownKeysSpy = vi.spyOn(Reflect, 'ownKeys');
    const wide: Record<string, boolean> = {};
    for (let i = 0; i < 10_000; i++) wide[`k${i}`] = true;
    const sample = JSON.parse('{"a":1,"b":"ok","constructor":2,"__proto__":3}') as unknown;

    keysSpy.mockClear();
    namesSpy.mockClear();
    ownKeysSpy.mockClear();

    expect(
      validateArgs(openCap, {
        name: 'test',
        args: sample,
      }),
    ).toEqual({
      ok: true,
      args: { name: 'test', args: { a: 1, b: 'ok' } },
    });

    expect(validateArgs(openCap, { name: 'test', args: wide }).ok).toBe(false);

    expect(keysSpy).not.toHaveBeenCalled();
    expect(namesSpy).not.toHaveBeenCalled();
    expect(ownKeysSpy).not.toHaveBeenCalled();
  });

  it('stops Proxy descriptor enumeration within maxWidth on a wide Proxy', () => {
    const wideKeys = Array.from({ length: 100_000 }, (_, i) => `k${i}`);
    let descriptorTraps = 0;
    let getTraps = 0;

    const wideProxy = new Proxy<Record<string, boolean>>(
      {},
      {
        ownKeys() {
          return wideKeys;
        },
        getOwnPropertyDescriptor(_target, prop) {
          descriptorTraps++;
          return {
            configurable: true,
            enumerable: true,
            value: typeof prop === 'string',
            writable: true,
          };
        },
        get() {
          getTraps++;
          return true;
        },
      },
    );

    const res = validateArgs(openCap, { name: 'test', args: wideProxy });
    expect(res.ok).toBe(false);
    expect(getTraps).toBe(0);
    // ES `for..in` calls [[GetOwnProperty]] once per yielded key plus our single
    // descriptor lookup: stopping at key 1025 bounds work at <= 2050 traps vs 100,000.
    expect(descriptorTraps).toBeLessThanOrEqual(2050);
  });

  it('bounds inherited enumerable prototype traversal while ignoring small prototypes', () => {
    const inheritedSmall = Object.create({ ignored: 123 }) as Record<string, unknown>;
    expect(validateArgs(openCap, { name: 'test', args: inheritedSmall })).toEqual({
      ok: true,
      args: { name: 'test', args: {} },
    });

    const largeProtoKeys = Array.from({ length: 50_000 }, (_, i) => `p${i}`);
    let protoDescriptorTraps = 0;
    const wideProto = new Proxy<Record<string, number>>(
      {},
      {
        ownKeys() {
          return largeProtoKeys;
        },
        getOwnPropertyDescriptor() {
          protoDescriptorTraps++;
          return { configurable: true, enumerable: true, value: 1, writable: true };
        },
      },
    );
    const derived = Object.create(wideProto) as Record<string, unknown>;

    expect(validateArgs(openCap, { name: 'test', args: derived }).ok).toBe(false);
    expect(protoDescriptorTraps).toBeLessThanOrEqual(4097);
  });

  it('bounds typed arrays, skips non-enumerable getters, and respects the 1024-key boundary', () => {
    expect(validateArgs(openCap, { name: 'test', args: new Uint8Array(100_000) }).ok).toBe(false);

    let touched = false;
    const hiddenGetter: Record<string, unknown> = { ok: 1 };
    Object.defineProperty(hiddenGetter, 'secret', {
      enumerable: false,
      get() {
        touched = true;
        return 42;
      },
    });
    expect(validateArgs(openCap, { name: 'test', args: hiddenGetter })).toEqual({
      ok: true,
      args: { name: 'test', args: { ok: 1 } },
    });
    expect(touched).toBe(false);

    const exact = Object.fromEntries(Array.from({ length: 1024 }, (_, i) => [`k${i}`, i]));
    expect(validateArgs(openCap, { name: 'test', args: exact }).ok).toBe(true);
    exact.extra = 1024;
    expect(validateArgs(openCap, { name: 'test', args: exact }).ok).toBe(false);
  });
});

describe('validateSerializedArgs pre-parse boundary (#5345)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects 1,000,000-key and 1,025-key serialized JSON without calling JSON.parse', () => {
    const parseSpy = vi.spyOn(JSON, 'parse');

    const oneMillionEntries = Array.from({ length: 1_000_000 }, (_, i) => `"k${i}":1`).join(',');
    const hugeJson = `{"name":"test","args":{${oneMillionEntries}}}`;
    expect(validateSerializedArgs(openCap, hugeJson).ok).toBe(false);

    const overWidthEntries = Array.from({ length: 1025 }, (_, i) => `"k${i}":1`).join(',');
    const wideJson = `{"name":"test","args":{${overWidthEntries}}}`;
    expect(validateSerializedArgs(openCap, wideJson).ok).toBe(false);

    expect(parseSpy).not.toHaveBeenCalled();
  });

  it('rejects oversized keys, strings, arrays, node budgets, deep stacks, and malformed JSON before JSON.parse', () => {
    const parseSpy = vi.spyOn(JSON, 'parse');

    const longKeyJson = `{"name":"test","args":{"${'k'.repeat(257)}":1}}`;
    const longStringJson = `{"name":"test","args":{"text":"${'a'.repeat(65_537)}"}}`;
    const overWideArrayJson = `{"name":"test","args":[${new Array(1025).fill('0').join(',')}]}`;
    const nestedArrayOverBudget = `{"name":"test","args":[${Array.from(
      { length: 100 },
      () => `[${new Array(101).fill('1').join(',')}]`,
    ).join(',')}]}`;
    const deepJson = `${'['.repeat(65)}1${']'.repeat(65)}`;

    for (const bad of [
      longKeyJson,
      longStringJson,
      overWideArrayJson,
      nestedArrayOverBudget,
      deepJson,
      '',
      '{} garbage',
      '[1,]',
      '{"a":1,}',
      '{"a":01}',
      '{"a":.5}',
      '{"a":"\\x20"}',
      '{"a":"\n"}',
    ]) {
      expect(validateSerializedArgs(openCap, bad).ok).toBe(false);
    }
    expect(validateSerializedArgs(openCap, 123 as unknown as string).ok).toBe(false);
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it('parses valid serialized arguments with escapes, surrogate pairs, numbers, and empty containers', () => {
    const validJson =
      '{"name":"test","args":{"emptyObj":{},"emptyArr":[],"flag":false,"nil":null,"neg":-0,"exp":1.25e-3,"text":"\\uD83E\\uDE90\\n\\"ok\\""}}';
    const res = validateSerializedArgs(openCap, validJson);
    expect(res).toEqual({
      ok: true,
      args: {
        name: 'test',
        args: {
          emptyObj: {},
          emptyArr: [],
          flag: false,
          nil: null,
          neg: -0,
          exp: 1.25e-3,
          text: '🪐\n"ok"',
        },
      },
    });
  });
});
