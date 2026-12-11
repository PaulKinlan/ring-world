// Turns a value as IndexedDB holds it (structured clone: binary arrays, dates, maps) into
// plain JSON and back. Decoding trusts nothing: unknown tags, bad base64, deep nesting and
// `__proto__` keys are refused.
import { WorldFileError } from './errors.ts';
import { MAX_VALUE_DEPTH } from './limits.ts';

const TAG = '$arc';

const TYPED = {
  u8: Uint8Array,
  u8c: Uint8ClampedArray,
  i8: Int8Array,
  u16: Uint16Array,
  i16: Int16Array,
  u32: Uint32Array,
  i32: Int32Array,
  f32: Float32Array,
  f64: Float64Array,
  u64: BigUint64Array,
  i64: BigInt64Array,
} as const;
type TypedName = keyof typeof TYPED;

function toBase64(bytes: Uint8Array): string {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(s);
}

function fromBase64(text: unknown): Uint8Array {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
    throw new WorldFileError('damaged', 'A stored value has unreadable binary data.');
  }
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const cannot = (what: string): never => {
  throw new WorldFileError(
    'cannot-export',
    `A stored value holds ${what}, which cannot go in a file.`,
  );
};

/** Structured-clone value to JSON-safe value. Throws `cannot-export` on what it cannot carry. */
export function encodeValue(value: unknown, depth = 0, seen = new Set<object>()): unknown {
  if (depth > MAX_VALUE_DEPTH) cannot('nesting that is too deep');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) && !Object.is(value, -0)
      ? value
      : { [TAG]: 'num', v: String(value) };
  }
  if (value === undefined) return { [TAG]: 'undef' };
  if (typeof value === 'bigint') return { [TAG]: 'big', v: value.toString() };
  if (typeof value !== 'object') return cannot(`a ${typeof value}`);
  if (seen.has(value)) cannot('a value that contains itself');
  seen.add(value);
  try {
    if (value instanceof Date) return { [TAG]: 'date', v: value.getTime() };
    if (value instanceof ArrayBuffer) return { [TAG]: 'buf', v: toBase64(new Uint8Array(value)) };
    if (ArrayBuffer.isView(value)) {
      const view: ArrayBufferView = value;
      for (const name of Object.keys(TYPED) as TypedName[]) {
        if ((view.constructor as unknown) === TYPED[name]) {
          const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
          return { [TAG]: name, v: toBase64(bytes) };
        }
      }
      return cannot('an unsupported binary view');
    }
    if (Array.isArray(value)) return value.map((x) => encodeValue(x, depth + 1, seen));
    if (value instanceof Map) {
      return {
        [TAG]: 'map',
        v: [...value].map(([k, x]) => [
          encodeValue(k, depth + 1, seen),
          encodeValue(x, depth + 1, seen),
        ]),
      };
    }
    if (value instanceof Set) {
      return { [TAG]: 'set', v: [...value].map((x) => encodeValue(x, depth + 1, seen)) };
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      return cannot('an object that is not plain data');
    const out: Record<string, unknown> = {};
    let tagged = false;
    for (const key of Object.keys(value)) {
      if (key === '__proto__') cannot('a "__proto__" key');
      if (key === TAG) tagged = true;
      out[key] = encodeValue((value as Record<string, unknown>)[key], depth + 1, seen);
    }
    // A plain object that happens to use our tag key is wrapped so it reads back as itself.
    return tagged ? { [TAG]: 'obj', v: out } : out;
  } finally {
    seen.delete(value);
  }
}

const bad = (why: string): never => {
  throw new WorldFileError('damaged', `A stored value is not laid out correctly (${why}).`);
};

function decodeObject(src: Record<string, unknown>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    if (key === '__proto__') bad('forbidden key');
    out[key] = decodeValue(src[key], depth + 1);
  }
  return out;
}

/** JSON-safe value (from a file) back to the structured-clone value. */
export function decodeValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_VALUE_DEPTH) bad('nested too deep');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : bad('number');
  if (typeof value !== 'object') return bad('type');
  if (Array.isArray(value)) return value.map((x) => decodeValue(x, depth + 1));
  const obj = value as Record<string, unknown>;
  if (!Object.hasOwn(obj, TAG)) return decodeObject(obj, depth);
  const tag = obj[TAG];
  const v = obj.v;
  switch (tag) {
    case 'undef':
      return undefined;
    case 'num':
      if (v === 'NaN') return Number.NaN;
      if (v === 'Infinity') return Number.POSITIVE_INFINITY;
      if (v === '-Infinity') return Number.NEGATIVE_INFINITY;
      if (v === '-0' || v === '0') return -0;
      return bad('number tag');
    case 'big':
      if (typeof v !== 'string' || !/^-?\d{1,4096}$/.test(v)) return bad('big number');
      return BigInt(v);
    case 'date':
      if (typeof v !== 'number' && v !== null) return bad('date');
      return new Date(v === null ? Number.NaN : v);
    case 'buf':
      return fromBase64(v).buffer;
    case 'map': {
      if (!Array.isArray(v)) return bad('map');
      const map = new Map<unknown, unknown>();
      for (const pair of v) {
        if (!Array.isArray(pair) || pair.length !== 2) return bad('map entry');
        map.set(decodeValue(pair[0], depth + 1), decodeValue(pair[1], depth + 1));
      }
      return map;
    }
    case 'set':
      if (!Array.isArray(v)) return bad('set');
      return new Set(v.map((x) => decodeValue(x, depth + 1)));
    case 'obj':
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return bad('object');
      return decodeObject(v as Record<string, unknown>, depth);
    default: {
      if (typeof tag !== 'string' || !Object.hasOwn(TYPED, tag)) return bad('unknown tag');
      const ctor = TYPED[tag as TypedName];
      const bytes = fromBase64(v);
      if (bytes.byteLength % ctor.BYTES_PER_ELEMENT !== 0) return bad('binary length');
      return new ctor(bytes.buffer as ArrayBuffer, 0, bytes.byteLength / ctor.BYTES_PER_ELEMENT);
    }
  }
}
