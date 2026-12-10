// Ring keys and the canonical form of a spec.

import { ringClass } from '@arcward/content';
import type { RingKey, RingSpec } from '@arcward/core';
import { fingerprint64 } from '@arcward/rng';

const hex16 = (s: bigint) => BigInt.asUintN(64, s).toString(16).padStart(16, '0');
const utf8 = new TextEncoder();

function canonicalValue(v: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof v === 'bigint') return hex16(v);
  if (typeof v === 'object' && v !== null) {
    if (seen.has(v)) {
      throw new RangeError('canonicalSpec: cyclic reference in spec');
    }
    seen.add(v);
    try {
      if (Array.isArray(v)) return v.map((item) => canonicalValue(item, seen));
      const out: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(v).sort()) {
        out[k] = canonicalValue((v as Record<string, unknown>)[k], seen);
      }
      return out;
    } finally {
      seen.delete(v);
    }
  }
  return v;
}

/**
 * The spec as one canonical string: keys sorted at every level, the seed as 16 hex digits,
 * numbers in ECMAScript's shortest round-trip form (the same in every engine).
 */
export function canonicalSpec(spec: RingSpec): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('canonicalSpec: spec must be an object');
  }
  return JSON.stringify(canonicalValue(spec));
}

/** fingerprint64 of the canonical spec, name included: what the golden tests store. */
export function specFingerprint(spec: RingSpec): string {
  return fingerprint64(utf8.encode(canonicalSpec(spec)));
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/**
 * `${gen}:${seed as 16 hex digits}:${hash}`. The hash covers everything the overrides can
 * change. A spec does not record which of its values were overrides, so the hash is taken
 * over the whole built spec except its display name: two specs share a key exactly when
 * they describe the same ring.
 */
export function ringKey(spec: RingSpec): RingKey {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('ringKey: spec must be an object');
  }
  const ownSeed = ownProp(spec, 'seed');
  if (typeof ownSeed !== 'bigint') {
    throw new RangeError(`ringKey: spec.seed must be a bigint, got ${typeof ownSeed}`);
  }
  const ownGen = ownProp(spec, 'gen');
  if (
    ownGen !== undefined &&
    (typeof ownGen !== 'string' ||
      ownGen.trim() === '' ||
      ownGen.includes(':') ||
      hasControlChar(ownGen))
  ) {
    throw new RangeError(
      'ringKey: spec.gen must be a non-empty string without ":" or control characters',
    );
  }
  const { name: _name, ...built } = spec;
  const h = fingerprint64(utf8.encode(JSON.stringify(canonicalValue(built))));
  return `${ownGen}:${hex16(ownSeed)}:${h}`;
}

/** Edge of a named sector (07), from the spec's ring class. Throws for a class with no content file. */
export function sectorSizeM(spec: RingSpec): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('sectorSizeM: spec must be an object');
  }
  const ownRingClass = ownProp(spec, 'ringClass');
  if (typeof ownRingClass !== 'string' || ownRingClass.length === 0) {
    throw new RangeError('sectorSizeM: spec.ringClass must be a non-empty string');
  }
  return ringClass(ownRingClass).sectorSizeM;
}
