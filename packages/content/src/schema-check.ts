// A small JSON Schema checker for the subset our schemas use: type, enum, required,
// properties, additionalProperties, items, minItems, maxItems, minimum, maximum,
// exclusiveMinimum, minLength, pattern, $ref to #/$defs/*. No dependency needed.

export interface Schema {
  type?: 'object' | 'array' | 'number' | 'integer' | 'string' | 'boolean';
  enum?: readonly unknown[];
  required?: readonly string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  pattern?: string;
  $ref?: string;
  $defs?: Record<string, Schema>;
}

const KNOWN = new Set([
  'type',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'minLength',
  'pattern',
  '$ref',
  '$defs',
  '$schema',
  '$id',
  'title',
  'description',
]);

/** Throws if a schema uses a keyword this checker does not implement, so it can never silently pass. */
export function assertSupported(schema: unknown, path = '#', seen = new Set<unknown>()): void {
  if (typeof schema !== 'object' || schema === null) return;
  if (seen.has(schema)) return;
  seen.add(schema);
  try {
    for (const [k, v] of Object.entries(schema)) {
      if (!KNOWN.has(k)) throw new Error(`schema keyword "${k}" at ${path} is not supported`);
      if (k === 'properties' || k === '$defs') {
        if (typeof v !== 'object' || v === null || Array.isArray(v)) {
          throw new Error(`schema keyword "${k}" at ${path} must be an object`);
        }
        for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
          assertSupported(pv, `${path}/${k}/${pk}`, seen);
        }
      } else if (k === 'items' || k === 'additionalProperties') {
        assertSupported(v, `${path}/${k}`, seen);
      }
    }
  } finally {
    seen.delete(schema);
  }
}

const PATTERN_CACHE = new Map<string, RegExp | null>();
const MAX_PATTERN_CACHE = 256;

function compilePattern(pattern: unknown): RegExp | null {
  if (typeof pattern !== 'string') return null;
  const cached = PATTERN_CACHE.get(pattern);
  if (cached !== undefined) return cached;
  let re: RegExp | null;
  try {
    re = new RegExp(pattern);
  } catch {
    re = null;
  }
  if (PATTERN_CACHE.size >= MAX_PATTERN_CACHE) PATTERN_CACHE.clear();
  PATTERN_CACHE.set(pattern, re);
  return re;
}

function safeFormatValue(value: unknown): string {
  try {
    const out = JSON.stringify(value);
    if (out !== undefined) return out;
  } catch {
    // Fall through to safe stringification.
  }
  try {
    return String(value);
  } catch {
    return '[unprintable]';
  }
}

/** Returns one message per problem, each starting with the JSON path of the bad value. */
export function checkSchema(
  value: unknown,
  schema: Schema,
  root: Schema = schema,
  path = '',
  seenRefs?: ReadonlySet<string>,
  seenValues?: Set<object>,
): string[] {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return [];
  }
  if (Object.hasOwn(schema, '$ref') && schema.$ref !== undefined) {
    const ref = schema.$ref;
    if (typeof ref !== 'string' || !ref.startsWith('#/$defs/')) {
      return [`${path || '/'}: schema $ref ${safeFormatValue(ref)} is not supported`];
    }
    if (seenRefs?.has(ref)) {
      return [`${path || '/'}: cyclic schema $ref ${ref}`];
    }
    const name = ref.slice('#/$defs/'.length);
    const defs =
      root &&
      typeof root === 'object' &&
      !Array.isArray(root) &&
      Object.hasOwn(root, '$defs') &&
      root.$defs &&
      typeof root.$defs === 'object' &&
      !Array.isArray(root.$defs)
        ? root.$defs
        : undefined;
    const target = defs && Object.hasOwn(defs, name) ? defs[name] : undefined;
    if (!target) return [`${path || '/'}: schema $ref ${ref} not found`];
    const nextSeen = new Set(seenRefs);
    nextSeen.add(ref);
    return checkSchema(value, target, root, path, nextSeen, seenValues);
  }
  const at = path || '/';
  const errors: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${at}: ${safeFormatValue(value)} is not one of ${safeFormatValue(schema.enum)}`);
  }
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [...errors, `${at}: expected an object`];
      }
      const activeValues = seenValues ?? new Set<object>();
      if (activeValues.has(value)) {
        return [...errors, `${at}: cyclic value`];
      }
      activeValues.add(value);
      try {
        const obj = value as Record<string, unknown>;
        const props =
          Object.hasOwn(schema, 'properties') &&
          schema.properties &&
          typeof schema.properties === 'object' &&
          !Array.isArray(schema.properties)
            ? schema.properties
            : undefined;
        if (Object.hasOwn(schema, 'required') && Array.isArray(schema.required)) {
          for (const key of schema.required) {
            if (typeof key !== 'string') continue;
            if (!Object.hasOwn(obj, key)) errors.push(`${at}: missing required property "${key}"`);
          }
        }
        for (const [key, v] of Object.entries(obj)) {
          const sub = props && Object.hasOwn(props, key) ? props[key] : undefined;
          if (sub) {
            errors.push(...checkSchema(v, sub, root, `${path}/${key}`, undefined, activeValues));
          } else if (schema.additionalProperties === false) {
            errors.push(`${at}: unknown property "${key}"`);
          } else if (
            typeof schema.additionalProperties === 'object' &&
            schema.additionalProperties !== null &&
            !Array.isArray(schema.additionalProperties)
          ) {
            errors.push(
              ...checkSchema(
                v,
                schema.additionalProperties,
                root,
                `${path}/${key}`,
                undefined,
                activeValues,
              ),
            );
          }
        }
      } finally {
        activeValues.delete(value);
      }
      break;
    }
    case 'array': {
      if (!Array.isArray(value)) return [...errors, `${at}: expected an array`];
      if (
        typeof schema.minItems === 'number' &&
        Number.isFinite(schema.minItems) &&
        value.length < schema.minItems
      ) {
        errors.push(`${at}: expected at least ${schema.minItems} items, got ${value.length}`);
      }
      if (
        typeof schema.maxItems === 'number' &&
        Number.isFinite(schema.maxItems) &&
        value.length > schema.maxItems
      ) {
        errors.push(`${at}: expected at most ${schema.maxItems} items, got ${value.length}`);
      }
      if (schema.items) {
        const activeValues = seenValues ?? new Set<object>();
        if (activeValues.has(value)) {
          return [...errors, `${at}: cyclic value`];
        }
        activeValues.add(value);
        try {
          const items = schema.items;
          for (let i = 0; i < value.length; i++) {
            errors.push(
              ...checkSchema(value[i], items, root, `${path}/${i}`, undefined, activeValues),
            );
          }
        } finally {
          activeValues.delete(value);
        }
      }
      break;
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return [...errors, `${at}: expected a finite number`];
      }
      if (schema.type === 'integer' && !Number.isInteger(value)) {
        errors.push(`${at}: expected an integer, got ${value}`);
      }
      if (
        typeof schema.minimum === 'number' &&
        Number.isFinite(schema.minimum) &&
        value < schema.minimum
      ) {
        errors.push(`${at}: ${value} is below the minimum ${schema.minimum}`);
      }
      if (
        typeof schema.exclusiveMinimum === 'number' &&
        Number.isFinite(schema.exclusiveMinimum) &&
        value <= schema.exclusiveMinimum
      ) {
        errors.push(`${at}: ${value} must be greater than ${schema.exclusiveMinimum}`);
      }
      if (
        typeof schema.maximum === 'number' &&
        Number.isFinite(schema.maximum) &&
        value > schema.maximum
      ) {
        errors.push(`${at}: ${value} is above the maximum ${schema.maximum}`);
      }
      break;
    }
    case 'string': {
      if (typeof value !== 'string') return [...errors, `${at}: expected a string`];
      if (
        typeof schema.minLength === 'number' &&
        Number.isFinite(schema.minLength) &&
        value.length < schema.minLength
      ) {
        errors.push(`${at}: expected at least ${schema.minLength} characters`);
      }
      if (schema.pattern !== undefined) {
        const re = compilePattern(schema.pattern);
        if (!re) {
          errors.push(`${at}: invalid schema pattern ${safeFormatValue(schema.pattern)}`);
        } else if (!re.test(value)) {
          errors.push(`${at}: "${value}" does not match ${schema.pattern}`);
        }
      }
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${at}: expected true or false`);
      break;
    default:
      break;
  }
  return errors;
}
