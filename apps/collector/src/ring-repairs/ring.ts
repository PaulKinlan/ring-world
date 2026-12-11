// Authoritative ring resolution and LRU-cached `ringFaults(ctx)` lookup for shared repairs (#4937).
import { parseAddress } from '@arcward/address';
import type { RingFault, RingFaultId, RingKey, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { registerAllWorldGenerators, ringContext, ringFaults } from '@arcward/worldgen';

const MAX_CACHED_RINGS = 16;

let generatorsRegistered = false;

export interface ResolvedRingFaultCatalog {
  readonly name: string;
  readonly ringKey: RingKey;
  readonly spec: RingSpec;
  readonly faults: readonly RingFault[];
  readonly faultById: ReadonlyMap<RingFaultId, RingFault>;
}

const catalogCache = new Map<string, ResolvedRingFaultCatalog>();

function ensureGenerators(): void {
  if (!generatorsRegistered) {
    registerAllWorldGenerators();
    generatorsRegistered = true;
  }
}

/**
 * Resolves a ring URL segment + optional query overrides (e.g. `?class=great&light=squares`)
 * into its canonical `ringKey` and authoritative deterministic `ringFaults(ctx)` list.
 * Returns `null` when the ring name or overrides are malformed.
 */
export function resolveRingFaultCatalog(
  rawRing: string,
  search: string,
): ResolvedRingFaultCatalog | null {
  // Strip route-only query params (`sinceSeq`, `once`) before passing to `parseAddress`.
  const cleanSearch = stripRepairOnlyQueryParams(search);
  const parsed = parseAddress(`/r/${encodeURIComponent(rawRing)}${cleanSearch}`);
  if ('error' in parsed) return null;

  ensureGenerators();
  const { spec } = ringSpecFromName(parsed.ring, parsed.overrides);
  const key = ringKey(spec);

  const hit = catalogCache.get(key);
  if (hit) {
    // Refresh LRU order.
    catalogCache.delete(key);
    catalogCache.set(key, hit);
    return hit;
  }

  const ctx = ringContext(spec);
  const faults = Object.freeze(ringFaults(ctx));
  const faultById = new Map<RingFaultId, RingFault>();
  for (let i = 0; i < faults.length; i++) {
    const f = faults[i];
    if (f) faultById.set(f.id, f);
  }

  const entry: ResolvedRingFaultCatalog = {
    name: spec.name,
    ringKey: key,
    spec,
    faults,
    faultById,
  };
  if (catalogCache.size >= MAX_CACHED_RINGS) {
    const oldest = catalogCache.keys().next().value;
    if (oldest !== undefined) catalogCache.delete(oldest);
  }
  catalogCache.set(key, entry);
  return entry;
}

function stripRepairOnlyQueryParams(search: string): string {
  if (!search || search === '?') return '';
  const params = new URLSearchParams(search);
  params.delete('sinceSeq');
  params.delete('once');
  const next = params.toString();
  return next.length > 0 ? `?${next}` : '';
}
