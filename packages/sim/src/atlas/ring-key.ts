// Canonical ring-key derivation shared across systems without pulling `@arcward/worldgen`.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';

/** Derives canonical `RingKey` for full specs, falling back deterministically for partial fixtures. */
export function ringKeyForSpec(spec: RingSpec): RingKey {
  if (!spec) return 'fixture:unknown:0:0';
  if (typeof spec.seed === 'bigint' && typeof spec.gen === 'string') {
    try {
      return ringKey(spec);
    } catch {
      // Fall through to deterministic fixture key on malformed spec.
    }
  }
  return `fixture:${spec.name}:${spec.circumferenceM}:${spec.widthM}`;
}
