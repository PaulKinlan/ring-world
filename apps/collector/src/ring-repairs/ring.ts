// Authoritative ring resolution and LRU-cached `ringFaults(ctx)` lookup for shared repairs (#4937).
import { parseAddress } from '@arcward/address';
import type { RingFault, RingFaultId, RingKey, RingSpec } from '@arcward/core';
import {
  parseTerrainVersionParam,
  ringKey,
  ringSpecFromName,
  ringSpecFromSeed,
} from '@arcward/ringspec';
import { registerAllWorldGenerators, ringContext, ringFaults } from '@arcward/worldgen';

import {
  isCanonicalRingKey,
  RING_SPEC_HEADER,
  verifyRingSpecHeader,
} from '../lib/ring-circumference.ts';

// A matching hash proves address consistency, not that attacker-supplied dimensions,
// light counts etc. are safe inputs to worldgen. Only generate from bounded overrides.
function verifiedWorld(key: string, header: string | null): RingSpec | null {
  if (!isCanonicalRingKey(key)) return null;
  const spec = verifyRingSpecHeader(key, header);
  if (!spec) return null;
  const known = catalogCache.get(key);
  if (known) return known.name === key ? known.spec : { ...known.spec, name: key };
  try {
    const {
      seed,
      ringClass,
      terrainVersion,
      light,
      radiusM,
      widthM,
      gravityG,
      oceanFraction,
      ends,
      bands,
      generator,
    } = spec;
    const dayLengthS =
      light.kind === 'squares'
        ? light.plates.periodS / light.plates.count
        : light.kind === 'artificial'
          ? light.artificial.dayLengthS
          : light.orbit.dayLengthS;
    const overrides = {
      ringClass,
      radiusM,
      widthM,
      gravityG,
      oceanFraction,
      ends,
      bands,
      generator,
      light: light.kind,
      dayLengthS,
    };
    for (const classAtmosphere of [true, false]) {
      for (const input of [
        { ringClass },
        overrides,
        { ...overrides, starClass: spec.star.starClass },
      ]) {
        const built = ringSpecFromSeed(seed, key, input, { terrainVersion, classAtmosphere }).spec;
        if (ringKey(built) === key) return built;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function requestCatalog(
  rawRing: string,
  url: URL,
  request: Request,
): ResolvedRingFaultCatalog | null {
  const header = request.headers.get(RING_SPEC_HEADER);
  if (url.pathname.startsWith('/_/w/')) {
    const spec = verifiedWorld(rawRing, header);
    return spec ? catalogForSpec(spec) : null;
  }
  if (
    request.method === 'POST' &&
    parseTerrainVersionParam(url.searchParams.get('terrainVersion')) === 2 &&
    !header
  )
    return null;
  return resolveRingFaultCatalog(rawRing, url.search, header);
}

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
  header: string | null = null,
): ResolvedRingFaultCatalog | null {
  // Strip route-only query params (`sinceSeq`, `once`) before passing to `parseAddress`.
  const cleanSearch = stripRepairOnlyQueryParams(search);
  const parsed = parseAddress(`/r/${encodeURIComponent(rawRing)}${cleanSearch}`);
  if ('error' in parsed) return null;

  const params = new URLSearchParams(search);
  const terrainVersion = parseTerrainVersionParam(params.get('terrainVersion'));
  if (params.has('terrainVersion') && !terrainVersion) return null;
  const { spec } = ringSpecFromName(parsed.ring, parsed.overrides, {
    terrainVersion,
    classAtmosphere: terrainVersion === 2,
  });
  if (header !== null && !verifyRingSpecHeader(ringKey(spec), header)) return null;
  return catalogForSpec(spec);
}

function catalogForSpec(spec: RingSpec): ResolvedRingFaultCatalog {
  ensureGenerators();
  const key = ringKey(spec);

  const hit = catalogCache.get(key);
  if (hit) {
    // Refresh LRU order.
    catalogCache.delete(key);
    catalogCache.set(key, hit);
    // A canonical header omits display name. Never let the first caller determine
    // the name returned to subsequent named-route readers.
    return hit.name === spec.name ? hit : { ...hit, name: spec.name, spec };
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
  params.delete('terrainVersion');
  const next = params.toString();
  return next.length > 0 ? `?${next}` : '';
}
