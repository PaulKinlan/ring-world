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
const maxProtoEnumSteps = maxWidth * 4;
const maxSerializedChars = 1_048_576;
const maxSerializedDepth = 64;
const maxSerializedNodes = 10_000;
const maxSerializedUnits = 65_536;
const maxKeyUnits = 256;
type Budget = { nodes: number; units: number };

// Incrementally gather up to `limit` enumerable own descriptors without
// materializing `Object.keys(value)` or invoking caller getters.
function collectOwnProperties(
  value: object,
  limit: number,
  path: string,
): Array<[string, PropertyDescriptor]> {
  const entries: Array<[string, PropertyDescriptor]> = [];
  let steps = 0;
  for (const key in value) {
    if (++steps > maxProtoEnumSteps) invalid(path);
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc?.enumerable) continue;
    if (entries.length >= limit) invalid(path);
    entries.push([key, desc]);
  }
  return entries;
}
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
    const limit = Math.min(maxWidth, Math.max(0, budget.nodes));
    const entries = collectOwnProperties(value, limit, path);
    for (const [key, desc] of entries) {
      budget.units -= key.length;
      if (key.length > maxKeyUnits || budget.units < 0) invalid(path);
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
      const child = `${path}.${key}`;
      const field = fields && Object.hasOwn(fields, key) ? fields[key] : undefined;
      if (!field && schema?.additionalProperties === false) invalid(child);
      if (!Object.hasOwn(desc, 'value')) invalid(child);
      result[key] = clean(field, desc.value, child, depth + 1, budget);
    }
    for (const key of schema?.required ?? [])
      if (!Object.hasOwn(result, key)) invalid(`${path}.${key}`);
    return result;
  } else if (value !== null && typeof value !== 'boolean') invalid(path);
  if (schema?.enum && !schema.enum.some((item) => item === value)) invalid(path);
  return value;
}

function isJsonWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function skipJsonWhitespace(raw: string, pos: number): number {
  let next = pos;
  while (next < raw.length && isJsonWhitespace(raw.charCodeAt(next))) next++;
  return next;
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function scanJsonString(
  raw: string,
  start: number,
  maxUnits: number,
  path: string,
): { next: number; units: number } {
  let pos = start + 1;
  let units = 0;
  while (pos < raw.length) {
    const code = raw.charCodeAt(pos);
    if (code === 0x22) return { next: pos + 1, units };
    if (code < 0x20) invalid(path);
    if (++units > maxUnits) invalid(path);
    if (code === 0x5c) {
      pos++;
      if (pos >= raw.length) invalid(path);
      const esc = raw.charCodeAt(pos);
      if (esc === 0x75) {
        if (
          pos + 4 >= raw.length ||
          !isHexDigit(raw.charCodeAt(pos + 1)) ||
          !isHexDigit(raw.charCodeAt(pos + 2)) ||
          !isHexDigit(raw.charCodeAt(pos + 3)) ||
          !isHexDigit(raw.charCodeAt(pos + 4))
        ) {
          invalid(path);
        }
        pos += 5;
      } else if (
        esc === 0x22 ||
        esc === 0x5c ||
        esc === 0x2f ||
        esc === 0x62 ||
        esc === 0x66 ||
        esc === 0x6e ||
        esc === 0x72 ||
        esc === 0x74
      ) {
        pos++;
      } else {
        invalid(path);
      }
    } else {
      pos++;
    }
  }
  invalid(path);
}

function scanJsonNumber(raw: string, start: number, path: string): number {
  let pos = start;
  if (raw.charCodeAt(pos) === 0x2d) pos++;
  if (pos >= raw.length) invalid(path);
  const first = raw.charCodeAt(pos);
  if (first === 0x30) {
    pos++;
    if (pos < raw.length && isDigit(raw.charCodeAt(pos))) invalid(path);
  } else if (first >= 0x31 && first <= 0x39) {
    pos++;
    while (pos < raw.length && isDigit(raw.charCodeAt(pos))) pos++;
  } else {
    invalid(path);
  }
  if (pos < raw.length && raw.charCodeAt(pos) === 0x2e) {
    pos++;
    if (pos >= raw.length || !isDigit(raw.charCodeAt(pos))) invalid(path);
    while (pos < raw.length && isDigit(raw.charCodeAt(pos))) pos++;
  }
  if (pos < raw.length && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
    pos++;
    if (pos < raw.length && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos++;
    if (pos >= raw.length || !isDigit(raw.charCodeAt(pos))) invalid(path);
    while (pos < raw.length && isDigit(raw.charCodeAt(pos))) pos++;
  }
  return pos;
}

// Single-pass structural JSON scanner enforcing serialized size, depth, width,
// key length, node budget, and decoded UTF-16 string units before JSON.parse.
function scanJsonWithinBudget(raw: string): void {
  const path = 'args';
  if (raw.length > maxSerializedChars) invalid(path);

  const stackKind: Array<0x7b | 0x5b> = [];
  const stackWidth: number[] = [];
  let nodes = maxSerializedNodes;
  let units = maxSerializedUnits;
  let pos = skipJsonWhitespace(raw, 0);
  let mode: 'value' | 'key' = 'value';

  while (true) {
    pos = skipJsonWhitespace(raw, pos);
    if (mode === 'key') {
      const top = stackWidth.length - 1;
      const width = (stackWidth[top] ?? 0) + 1;
      if (width > maxWidth) invalid(path);
      stackWidth[top] = width;
      if (pos >= raw.length || raw.charCodeAt(pos) !== 0x22) invalid(path);
      const key = scanJsonString(raw, pos, Math.min(maxKeyUnits, units), path);
      units -= key.units;
      pos = skipJsonWhitespace(raw, key.next);
      if (pos >= raw.length || raw.charCodeAt(pos) !== 0x3a) invalid(path);
      pos++;
      mode = 'value';
      continue;
    }

    if (--nodes < 0) invalid(path);
    if (pos >= raw.length) invalid(path);
    const ch = raw.charCodeAt(pos);

    if (ch === 0x7b || ch === 0x5b) {
      if (stackKind.length >= maxSerializedDepth) invalid(path);
      pos = skipJsonWhitespace(raw, pos + 1);
      const close = ch === 0x7b ? 0x7d : 0x5d;
      if (pos < raw.length && raw.charCodeAt(pos) === close) {
        pos++;
      } else {
        stackKind.push(ch);
        if (ch === 0x7b) {
          stackWidth.push(0);
          mode = 'key';
        } else {
          stackWidth.push(1);
          mode = 'value';
        }
        continue;
      }
    } else if (ch === 0x22) {
      const str = scanJsonString(raw, pos, units, path);
      units -= str.units;
      pos = str.next;
    } else if (ch === 0x2d || isDigit(ch)) {
      pos = scanJsonNumber(raw, pos, path);
    } else if (ch === 0x74 && raw.startsWith('true', pos)) {
      pos += 4;
    } else if (ch === 0x66 && raw.startsWith('false', pos)) {
      pos += 5;
    } else if (ch === 0x6e && raw.startsWith('null', pos)) {
      pos += 4;
    } else {
      invalid(path);
    }

    let finished = false;
    while (stackKind.length > 0) {
      pos = skipJsonWhitespace(raw, pos);
      if (pos >= raw.length) invalid(path);
      const top = stackKind.length - 1;
      const close = stackKind[top] === 0x7b ? 0x7d : 0x5d;
      const sep = raw.charCodeAt(pos);
      if (sep === close) {
        pos++;
        stackKind.pop();
        stackWidth.pop();
        continue;
      }
      if (sep !== 0x2c) invalid(path);
      pos++;
      if (stackKind[top] === 0x7b) {
        mode = 'key';
      } else {
        const width = (stackWidth[top] ?? 0) + 1;
        if (width > maxWidth) invalid(path);
        stackWidth[top] = width;
        mode = 'value';
      }
      finished = true;
      break;
    }
    if (!finished && stackKind.length === 0) break;
  }

  pos = skipJsonWhitespace(raw, pos);
  if (pos !== raw.length) invalid(path);
}

function formatValidationError(error: unknown): Validation {
  return { ok: false, error: error instanceof TypeError ? error.message : 'Invalid arguments' };
}

export function validateArgs(cap: { readonly input: InputSchema }, raw: unknown): Validation {
  try {
    return {
      ok: true,
      args: clean(cap.input, raw, 'args', 0, {
        nodes: maxSerializedNodes,
        units: maxSerializedUnits,
      }) as Args,
    };
  } catch (error) {
    return formatValidationError(error);
  }
}

export function validateSerializedArgs(
  cap: { readonly input: InputSchema },
  rawJson: string,
): Validation {
  try {
    if (typeof rawJson !== 'string') invalid('args');
    scanJsonWithinBudget(rawJson);
    return validateArgs(cap, JSON.parse(rawJson));
  } catch (error) {
    return formatValidationError(error);
  }
}
