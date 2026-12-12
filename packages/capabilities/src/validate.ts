// The JSON Schema subset used by Arcward tools. Schemas are trusted; arguments are not.
export type Schema = {
  readonly type: 'object' | 'array' | 'number' | 'integer' | 'string' | 'boolean' | 'null';
  readonly description?: string;
  readonly enum?: readonly (string | boolean | number | null)[];
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
};
export type InputSchema = Schema & {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, Schema>>;
};
export type Args = Record<string, unknown>;
export type Validation = { ok: true; args: Args } | { ok: false; error: string };

function invalid(path: string): never {
  throw new TypeError(`Invalid argument at ${path}`);
}

// Never read through a prototype or execute a caller-provided getter.
function ownValue(value: object, key: string, path: string): unknown {
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (!field || !Object.hasOwn(field, 'value') || !field.enumerable) invalid(path);
  return field.value;
}

function clean(schema: Schema | undefined, value: unknown, path: string, depth: number): unknown {
  if (depth > 64) invalid(path);
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (schema && (schema.type === 'integer' ? !Number.isInteger(value) : schema.type !== kind))
    invalid(path);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid(path);
    let min = schema?.minimum ?? -Infinity;
    let max = schema?.maximum ?? Infinity;
    if (schema?.type === 'integer') {
      min = Math.ceil(min);
      max = Math.floor(max);
    }
    if (min > max) invalid(path);
    value = Math.min(max, Math.max(min, value));
  } else if (typeof value === 'string') {
    if (schema?.minLength !== undefined || schema?.maxLength !== undefined) {
      const length = Array.from(value).length;
      if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? Infinity))
        invalid(path);
    }
  } else if (Array.isArray(value)) {
    if (
      schema?.enum ||
      value.length < (schema?.minItems ?? 0) ||
      value.length > (schema?.maxItems ?? Infinity)
    )
      invalid(path);
    const result: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const child = `${path}[${i}]`;
      result.push(clean(schema?.items, ownValue(value, String(i), child), child, depth + 1));
    }
    return result;
  } else if (value !== null && typeof value === 'object') {
    if (schema?.enum) invalid(path);
    const result: Args = Object.create(null);
    const fields = schema?.properties;
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
      const child = `${path}.${key}`;
      const field = fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
      if (!field && schema?.additionalProperties === false) invalid(child);
      result[key] = clean(field, ownValue(value, key, child), child, depth + 1);
    }
    for (const key of schema?.required ?? [])
      if (!Object.hasOwn(result, key)) invalid(`${path}.${key}`);
    return result;
  } else if (value !== null && typeof value !== 'boolean') invalid(path);
  if (schema?.enum && !schema.enum.some((item) => item === value)) invalid(path);
  return value;
}

export function validateArgs(cap: { readonly input: InputSchema }, raw: unknown): Validation {
  try {
    return { ok: true, args: clean(cap.input, raw, 'args', 0) as Args };
  } catch (error) {
    return { ok: false, error: error instanceof TypeError ? error.message : 'Invalid arguments' };
  }
}
