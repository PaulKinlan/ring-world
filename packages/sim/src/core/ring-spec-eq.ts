// Structural equality helper for `setRing` re-anchor checks (#6336):
// preserves `world.ring` identity across structured-cloned identical `RingSpec` messages so
// all active sim systems skip redundant resets while any changed spec field still triggers a reset.
import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { isSameRingForClock } from '../clock/clock.ts';

const MAX_SPEC_COMPARE_DEPTH = 8;

function safeCanonicalRingKey(spec: RingSpec): string | null {
  try {
    return ringKey(spec);
  } catch {
    return null;
  }
}

function ownDefinedKeys(obj: Record<string, unknown>): string[] {
  const keys = Object.keys(obj);
  const out: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key !== undefined && obj[key] !== undefined) out.push(key);
  }
  return out;
}

function deepSpecValueEqual(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true;
  if (depth >= MAX_SPEC_COMPARE_DEPTH) return false;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr && bArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepSpecValueEqual(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = ownDefinedKeys(recA);
  const keysB = ownDefinedKeys(recB);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (key === undefined || !Object.hasOwn(recB, key)) return false;
    if (!deepSpecValueEqual(recA[key], recB[key], depth + 1)) return false;
  }
  return true;
}

/**
 * True when `prev` and `next` define the exact same simulation ring (clock/light identity,
 * canonical `ringKey` when valid, and deep own-property equality across all spec fields).
 * Safely handles partial/non-standard test specs.
 */
export function isSameRingSpec(
  prev: RingSpec | null | undefined,
  next: RingSpec | null | undefined,
): boolean {
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return false;
  if (Array.isArray(prev) || Array.isArray(next)) return false;
  if (prev === next) return true;
  if (!isSameRingForClock(prev, next)) return false;
  if (safeCanonicalRingKey(prev) !== safeCanonicalRingKey(next)) return false;
  return deepSpecValueEqual(prev, next, 0);
}
