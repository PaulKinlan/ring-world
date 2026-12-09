// Deterministic per-ring builder history generator (`RingHistory`), strictly coherent with
// `spec.condition`, `spec.light.kind`, and `spec.oceanFraction` (`12-living-world.md`, `28-lore-and-discovery.md`).
// Pure arithmetic + `@arcward/detmath` + `@arcward/rng` only (zero banned `Math.*`, zero `ringClass` checks).
import type { Condition, RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { deriveSeed, Pcg32, seed32, toUnit } from '@arcward/rng';
import { generateCultureGlyphs } from './glyphs.ts';
import { BUILDER_STYLE_FAMILIES, type HistoryEvent, type RingHistory } from './types.ts';

function sanitizeCondition(raw: Condition | undefined): Condition {
  switch (raw) {
    case 'pristine':
    case 'weathered':
    case 'failing':
    case 'wrecked':
      return raw;
    default:
      return 'weathered';
  }
}

function roundAgeB(age: number): number {
  return Math.round(age * 1000) / 1000;
}

function ageRangeForCondition(condition: Condition): readonly [number, number] {
  switch (condition) {
    case 'pristine':
      return [0.35, 1.65];
    case 'weathered':
      return [1.7, 3.9];
    case 'failing':
      return [3.8, 6.6];
    case 'wrecked':
      return [5.9, 9.4];
  }
}

function lightFailureEvent(
  lightKind: RingSpec['light']['kind'] | undefined,
  yearsAgoB: number,
): HistoryEvent {
  switch (lightKind) {
    case 'squares':
      return {
        id: 'ev-plate-stall',
        kind: 'plate-stall',
        yearsAgoB,
        affectedSystem: 'shadow-plates',
        headline:
          'Inner shadow-plate ring decelerated; uneven twilight intervals set across sectors.',
        concept: 'plates',
      };
    case 'orbital':
      return {
        id: 'ev-orbital-precession',
        kind: 'orbital-precession',
        yearsAgoB,
        affectedSystem: 'orbital-tilt',
        headline:
          'Stationkeeping thrusters went dark; orbital inclination drifted beyond nominal trim.',
        concept: 'sun',
      };
    default:
      return {
        id: 'ev-rail-quench',
        kind: 'rail-quench',
        yearsAgoB,
        affectedSystem: 'axis-luminaire',
        headline: 'Central axis luminaire bus lost containment across sequential segments.',
        concept: 'signal',
      };
  }
}

/**
 * Generates a coherent, deterministic builder history and 24-glyph alphabet for `spec`.
 */
export function generateRingHistory(spec: RingSpec): RingHistory {
  const safeSpec = spec && typeof spec === 'object' ? spec : null;
  const safeSeed = typeof safeSpec?.seed === 'bigint' ? safeSpec.seed : 0x51a7_992bn;
  const cultureSeed = seed32(deriveSeed(safeSeed, 'lore', 'culture'));
  const rng = new Pcg32(deriveSeed(safeSeed, 'lore', 'history'));
  const condition = sanitizeCondition(safeSpec?.condition);

  const styleFamily = rng.pick(BUILDER_STYLE_FAMILIES);
  const [minAgeB, maxAgeB] = ageRangeForCondition(condition);
  const ageBillionsY = roundAgeB(minAgeB + rng.nextFloat() * (maxAgeB - minAgeB));
  const rawOcean = safeSpec?.oceanFraction;
  const oceanFraction =
    typeof rawOcean === 'number' && Number.isFinite(rawOcean) ? clamp(rawOcean, 0, 1) : 0.4;

  const events: HistoryEvent[] = [];

  events.push({
    id: 'ev-construction',
    kind: 'construction',
    yearsAgoB: ageBillionsY,
    affectedSystem: 'foundation',
    headline: 'Foundation plating fused and rim walls locked at full operational spin.',
    concept: 'origin',
  });

  const zenithAgeB = roundAgeB(ageBillionsY * (0.64 + 0.14 * rng.nextFloat()));
  events.push({
    id: 'ev-garden-zenith',
    kind: 'garden-zenith',
    yearsAgoB: zenithAgeB,
    affectedSystem: 'biosphere',
    headline: 'Watershed return channels balanced; surface biome corridors reached steady cover.',
    concept: 'garden',
  });

  if (condition === 'weathered') {
    const maintAgeB = roundAgeB(zenithAgeB * (0.35 + 0.25 * rng.nextFloat()));
    events.push({
      id: 'ev-weathered-maintenance',
      kind: 'last-maintenance',
      yearsAgoB: maintAgeB,
      affectedSystem: 'return-works',
      headline: 'Automated hull patrols entered low-duty hibernation; manual locks remain intact.',
      concept: 'repair',
    });
  } else if (condition === 'failing' || condition === 'wrecked') {
    const failAgeB = roundAgeB(zenithAgeB * (0.48 + 0.2 * rng.nextFloat()));
    events.push(lightFailureEvent(safeSpec?.light?.kind, failAgeB));

    const pumpAgeB = roundAgeB(failAgeB * (0.58 + 0.2 * rng.nextFloat()));
    if (oceanFraction > 0 && (rng.nextU32() & 1) === 0) {
      events.push({
        id: 'ev-sea-drainage',
        kind: 'sea-drainage',
        yearsAgoB: pumpAgeB,
        affectedSystem: 'hydrosphere',
        headline: 'Sub-crust silt valves jammed, draining shallow shelf basins into lower sumps.',
        concept: 'sea',
      });
    } else {
      events.push({
        id: 'ev-pump-failure',
        kind: 'pump-failure',
        yearsAgoB: pumpAgeB,
        affectedSystem: 'return-works',
        headline: 'Rim return conduits lost lift pressure along multiple transfer spans.',
        concept: 'water',
      });
    }

    if (condition === 'wrecked' || toUnit(rng.nextU32()) > 0.35) {
      const breachAgeB = roundAgeB(pumpAgeB * (0.45 + 0.25 * rng.nextFloat()));
      events.push({
        id: 'ev-breach',
        kind: 'breach',
        yearsAgoB: breachAgeB,
        affectedSystem: 'hull-plating',
        headline: 'Deep-crust impact fractured local foundation ribs and vented upper containment.',
        concept: 'breach',
      });
    }
  }

  const prevYearsAgoB = events[events.length - 1]?.yearsAgoB ?? zenithAgeB;
  const lastMaintAgeB =
    condition === 'pristine'
      ? roundAgeB(0.01 + 0.05 * rng.nextFloat())
      : roundAgeB(Math.max(0.004, prevYearsAgoB * (0.25 + 0.3 * rng.nextFloat())));

  events.push({
    id: 'ev-last-cycle',
    kind: 'last-maintenance',
    yearsAgoB: lastMaintAgeB,
    affectedSystem: 'foundation',
    headline:
      condition === 'pristine'
        ? 'Routine autonomous survey sweep completed with full structural integrity.'
        : 'Final unattended station beacon logged quiescence before long silence.',
    concept: 'quiet',
  });

  const glyphs = generateCultureGlyphs(cultureSeed, styleFamily);

  return {
    cultureSeed,
    styleFamily,
    ageBillionsY,
    events,
    glyphs,
  };
}
