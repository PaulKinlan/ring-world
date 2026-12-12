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

// Absolute limits also apply to open properties (notably use_tool.args). Charge
// every visit, including repeated references, against one budget for the call.
const maxWidth = 1024;
type Budget = { nodes: number; units: number };
function clean(
  schema: Schema | undefined,
  value: unknown,
  path: string,
  depth: number,
  budget: Budget,
): unknown {
  budget.nodes--;
  if (depth > 64 || budget.nodes < 0) invalid(path);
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
    budget.units -= value.length;
    if (budget.units < 0) invalid(path);
    if (schema?.minLength !== undefined || schema?.maxLength !== undefined) {
      let length = 0;
      for (const _point of value) {
        length++;
        if (length > (schema.maxLength ?? Infinity)) invalid(path);
      }
      if (length < (schema.minLength ?? 0)) invalid(path);
    }
  } else if (Array.isArray(value)) {
    if (
      schema?.enum ||
      value.length > maxWidth ||
      value.length > budget.nodes ||
      value.length < (schema?.minItems ?? 0) ||
      value.length > (schema?.maxItems ?? Infinity)
    )
      invalid(path);
    const result: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const child = `${path}[${i}]`;
      result.push(
        clean(schema?.items, ownValue(value, String(i), child), child, depth + 1, budget),
      );
    }
    return result;
  } else if (value !== null && typeof value === 'object') {
    if (schema?.enum) invalid(path);
    const result: Args = Object.create(null);
    const fields = schema?.properties;
    const keys = Object.keys(value);
    if (keys.length > maxWidth || keys.length > budget.nodes) invalid(path);
    for (const key of keys) {
      budget.units -= key.length;
      if (key.length > 256 || budget.units < 0) invalid(path);
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
      const child = `${path}.${key}`;
      const field = fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
      if (!field && schema?.additionalProperties === false) invalid(child);
      result[key] = clean(field, ownValue(value, key, child), child, depth + 1, budget);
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
    return {
      ok: true,
      args: clean(cap.input, raw, 'args', 0, { nodes: 10_000, units: 65_536 }) as Args,
    };
  } catch (error) {
    return { ok: false, error: error instanceof TypeError ? error.message : 'Invalid arguments' };
  }
}
