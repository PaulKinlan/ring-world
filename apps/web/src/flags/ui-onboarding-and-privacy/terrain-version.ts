import { formatAddress } from '@arcward/address';
import type { RingOverrides, RingSpec, WorldAddress } from '@arcward/core';
import type { QualityPreset } from '../../quality.ts';
import { appendKeptQueryExtras } from '../../skeleton/query-extras.ts';
import type { RingSpecOptions } from '../../world.ts';

/** Parses `?terrainVersion=1|2` query values; returns `undefined` for omitted or invalid inputs. */
export function parseTerrainVersionParam(raw: unknown): 1 | 2 | undefined {
  if (raw === 1 || raw === 2) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '1') return 1;
    if (trimmed === '2') return 2;
  }
  return undefined;
}

function resolveTerrainVersionForBoot(opts: {
  readonly explicitTerrainVersion: 1 | 2 | undefined;
  readonly shared: boolean;
  readonly isFreshRoll: boolean;
}): 1 | 2 | undefined {
  if (opts.explicitTerrainVersion !== undefined) return opts.explicitTerrainVersion;
  if (opts.shared) return undefined;
  return opts.isFreshRoll ? 2 : undefined;
}

/** Computes boot overrides, terrainVersion, and `buildRing` options while preserving `/w/` and `ref-*` `v1`. */
export function resolveBootRingConfig(opts: {
  readonly pathname: string | undefined;
  readonly hadError: boolean;
  readonly address: WorldAddress;
  readonly explicitTerrainVersion: 1 | 2 | undefined;
  readonly classAtmosphere: boolean;
}): {
  readonly terrainVersion: 1 | 2 | undefined;
  readonly ringOverrides: RingOverrides;
  readonly ringOptions: RingSpecOptions | undefined;
} {
  // Pluggable world generator IDs (`archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`,
  // `terraced-garden-v1`, `oneill-*-v1`, `ring-v1`) begin with a letter, whereas numeric
  // schema versions (`1`, `1-dev`, `2`) begin with a digit. Forward pluggable IDs from
  // `?gen=` into `RingOverrides.generator` so URL & World Lab launches render them live.
  const urlGenerator =
    opts.address.overrides.generator === undefined &&
    typeof opts.address.gen === 'string' &&
    /^[a-z][a-z0-9-]*$/i.test(opts.address.gen)
      ? opts.address.gen.toLowerCase()
      : undefined;
  const ringOverrides = urlGenerator
    ? { ...opts.address.overrides, generator: urlGenerator }
    : opts.address.overrides;
  const isFreshRoll =
    typeof opts.pathname !== 'string' ||
    opts.pathname === '/' ||
    opts.pathname === '' ||
    opts.hadError;
  const terrainVersion = resolveTerrainVersionForBoot({
    explicitTerrainVersion: opts.explicitTerrainVersion,
    shared: opts.address.shared === true,
    isFreshRoll,
  });
  const ringOptions: RingSpecOptions | undefined =
    opts.classAtmosphere || terrainVersion === 2
      ? {
          ...(opts.classAtmosphere ? { classAtmosphere: true } : {}),
          ...(terrainVersion === 2 ? { terrainVersion: 2 as const } : {}),
        }
      : undefined;
  return { terrainVersion, ringOverrides, ringOptions };
}

/** Updates kept `terrainVersion` URL state across SPA ring swaps (`app.updateRing`). */
export function resolveUpdateRingTerrainVersion(
  spec: RingSpec,
  prevKept: 1 | 2 | undefined,
): 1 | 2 | undefined {
  if (spec.terrainVersion === 2) return 2;
  if (spec.terrainVersion === 1) return 1;
  const liveSearchVersion =
    typeof globalThis.location?.search === 'string'
      ? parseTerrainVersionParam(
          new URLSearchParams(globalThis.location.search).get('terrainVersion'),
        )
      : undefined;
  return liveSearchVersion ?? (prevKept === 1 ? 1 : undefined);
}

/** Appends `q=medium|ultra` and `terrainVersion=1|2` extras before any `#fragment`. */
export function formatAppLink(
  address: WorldAddress,
  opts: {
    readonly telemetry: string | null;
    readonly quality: QualityPreset | undefined;
    readonly tour: boolean;
    readonly hash: string;
    readonly terrainVersion: 1 | 2 | undefined;
  },
): string {
  const base = appendKeptQueryExtras(formatAddress(address), {
    telemetry: opts.telemetry,
    quality: opts.quality === 'low' || opts.quality === 'high' ? opts.quality : undefined,
    tour: opts.tour,
    hash: opts.hash,
  });
  const extras: string[] = [];
  if (opts.quality === 'medium' || opts.quality === 'ultra') {
    extras.push(`q=${opts.quality}`);
  }
  if (opts.terrainVersion === 1 || opts.terrainVersion === 2) {
    extras.push(`terrainVersion=${opts.terrainVersion}`);
  }
  if (extras.length === 0) return base;
  const hashIdx = base.indexOf('#');
  const pathPart = hashIdx >= 0 ? base.slice(0, hashIdx) : base;
  const hashPart = hashIdx >= 0 ? base.slice(hashIdx) : '';
  const sep = pathPart.includes('?') ? '&' : '?';
  return `${pathPart}${sep}${extras.join('&')}${hashPart}`;
}
