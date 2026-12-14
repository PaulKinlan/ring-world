// Canonical shared-world ringKey derivation & validation helpers for Remote Headless MCP (#5937).
// Ensures MCP tools (`place_cairn`, `place_echo_stone`, `submit_shared_edit`, D1 hydration, and
// activity/presence queries) resolve the exact same `ringKey(spec)` (`classAtmosphere: true`) as
// `/w/` web clients while accepting both ring names and canonical `gen:seed16:hash16` keys.
import type { RingOverrides, RingSpec } from '@arcward/core';
import {
  presets,
  type RingSpecOptions,
  ringKey as ringKeyForSpec,
  ringSpecFromName,
  ringSpecFromSeed,
} from '@arcward/ringspec';
import { isCanonicalRingKey } from '../lib/ring-circumference.ts';
import { parseRingKey } from '../routes/world-validate.ts';

/**
 * Default RingSpec options matching `/w/` web players (`class-atmosphere` core flag is on by default),
 * so MCP agents and web players resolve the exact same canonical `ringKey(spec)` (#5937).
 */
export const SHARED_WORLD_RING_OPTIONS: Readonly<RingSpecOptions> = Object.freeze({
  classAtmosphere: true,
});

interface CuratedPresetSpecSource {
  readonly name: string;
  readonly overrides: RingOverrides | undefined;
  readonly options: RingSpecOptions | undefined;
}

let curatedCanonicalMap: Map<string, CuratedPresetSpecSource> | null = null;

function getCuratedCanonicalMap(
  cylinderKeyPresets: Readonly<Record<string, RingOverrides>>,
): Map<string, CuratedPresetSpecSource> {
  if (curatedCanonicalMap) return curatedCanonicalMap;
  const map = new Map<string, CuratedPresetSpecSource>();
  const sources: Array<[string, RingOverrides | undefined]> = [
    ['amber-hollow', undefined],
    ...Object.entries(cylinderKeyPresets),
    ...Object.entries(presets),
  ];
  for (const [name, overrides] of sources) {
    for (const options of [SHARED_WORLD_RING_OPTIONS, undefined] as const) {
      const { spec } = ringSpecFromName(name, overrides, options);
      const ck = ringKeyForSpec(spec);
      if (!map.has(ck)) map.set(ck, { name, overrides, options });
    }
  }
  curatedCanonicalMap = map;
  return map;
}

/**
 * Validates a ring name slug or canonical `gen:seed16:hash16` ring key for MCP tools.
 * Rejects malformed strings containing `:` that do not match the canonical key grammar.
 */
export function parseMcpRingKey(raw: unknown): string | null {
  const key = parseRingKey(raw);
  if (!key) return null;
  if (key.includes(':') && !isCanonicalRingKey(key)) return null;
  return key;
}

/**
 * Strict ring-key validation accepting ring name slugs or canonical `gen:seed16:hash16` keys,
 * while rejecting raw `..` traversal segments and malformed colons.
 */
export function parseStrictMcpRingKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..')) return null;
  return parseMcpRingKey(trimmed);
}

const CANONICAL_SEED_OPTIONS_CANDIDATES: readonly (RingSpecOptions | undefined)[] = [
  SHARED_WORLD_RING_OPTIONS,
  undefined,
  { classAtmosphere: true, terrainVersion: 2 },
  { terrainVersion: 2 },
];

/**
 * Reconstructs the `RingSpec` for a canonical `gen:seed16:hash16` key by matching curated
 * presets first, then probing standard seed option combinations until `ringKey(spec) === key`.
 */
export function resolveSpecForCanonicalKey(
  canonicalKey: string,
  overrides: RingOverrides | undefined,
  cylinderKeyPresets: Readonly<Record<string, RingOverrides>>,
): RingSpec | null {
  if (!overrides) {
    const curated = getCuratedCanonicalMap(cylinderKeyPresets).get(canonicalKey);
    if (curated) {
      return ringSpecFromName(curated.name, curated.overrides, curated.options).spec;
    }
  }
  const seedHex = canonicalKey.split(':')[1] ?? '';
  const seed = BigInt(`0x${seedHex}`);
  for (const candidateOpts of CANONICAL_SEED_OPTIONS_CANDIDATES) {
    const { spec } = ringSpecFromSeed(seed, canonicalKey, overrides, candidateOpts);
    if (ringKeyForSpec(spec) === canonicalKey) return spec;
  }
  // A hash identifies overrides but cannot recover them. Never pair guessed terrain with a live key.
  return null;
}

/**
 * Builds the D1 `ring_key` filter clause + binds for queries that read canonical writes
 * while remaining backwards-compatible with legacy name-keyed fixtures.
 */
export function ringKeySqlFilter(
  canonicalKey: string,
  inputKey: string,
): { readonly clause: string; readonly binds: string[] } {
  return canonicalKey !== inputKey
    ? { clause: 'ring_key IN (?1, ?2)', binds: [canonicalKey, inputKey] }
    : { clause: 'ring_key = ?1', binds: [canonicalKey] };
}
