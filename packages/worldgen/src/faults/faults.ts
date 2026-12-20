// Deterministic ring fault generator (`ringFaults`, `describeRingFaults`) for idea G5
// (docs/tasks/worldgen-ring-faults.md, docs/design/55-repairs-you-can-see-from-anywhere.md, #4934).
// Pure arithmetic + @arcward/detmath + @arcward/rng only (no banned Math.*, no ringClass switch).
import {
  type Condition,
  floorMod,
  type RingFault,
  type RingFaultAccess,
  type RingFaultKind,
  type RingFaultPlateState,
  type RingFaultSpan,
  type RingSpec,
} from '@arcward/core';
import { clamp, dlog } from '@arcward/detmath';
import { deriveSeed, Pcg32 } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { needsWorldGeneratorLoad } from '../generators/lazy.ts';
import { generateRingHistory } from '../lore/history.ts';
import type { HistoryEvent } from '../lore/types.ts';
import { placeRepairSite, placeTransitLineFault } from './sites.ts';
import {
  classifyFaultScale,
  MAX_RING_FAULTS,
  type RingFaultDetail,
  type RingFaultScale,
} from './types.ts';

const ARTIFICIAL_SEGMENTS = 24;
const TWO_PI = 6.283185307179586;

const detailCache = new WeakMap<RingContext, readonly RingFaultDetail[]>();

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

function hasAxialLightSource(spec: RingSpec): boolean {
  if (!Array.isArray(spec.lightSources)) return false;
  for (let i = 0; i < spec.lightSources.length; i++) {
    if (spec.lightSources[i]?.kind === 'axial-line') return true;
  }
  return false;
}

/** Primary sky-fault kind supported by the ring's lighting scheme, or `null` when purely orbital. */
function primaryLightFaultKind(spec: RingSpec): 'shadow-plate' | 'light-segment' | null {
  switch (spec.light.kind) {
    case 'squares':
      return 'shadow-plate';
    case 'artificial':
      return 'light-segment';
    case 'orbital':
      return hasAxialLightSource(spec) ? 'light-segment' : null;
  }
}

/** Smooth scale factor derived solely from ring circumference (zero `ringClass` literal checks). */
function ringWorkScaleFactor(circumferenceM: number): number {
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 1_000 ? circumferenceM : 1e6;
  // ~0.9 on 20 km cylinders, ~1.0 on 10 Mm small rings, ~1.45 on 940 Gm great rings.
  return clamp(0.85 + 0.05 * dlog(safeC / 1e6), 0.85, 1.55);
}

function workNeededForScale(scale: RingFaultScale, factor: number, rng: Pcg32): number {
  let lo: number;
  let hi: number;
  switch (scale) {
    case 'solo':
      lo = 12;
      hi = 28;
      break;
    case 'party':
      lo = 65;
      hi = 145;
      break;
    case 'community':
      lo = 320;
      hi = 820;
      break;
  }
  const base = lo + rng.nextFloat() * (hi - lo);
  // Keep tier classification crisp after circumference scaling.
  const scaled = Math.round(base * factor);
  if (scale === 'solo') return clamp(scaled, 10, 44);
  if (scale === 'party') return clamp(scaled, 55, 220);
  return Math.max(280, scaled);
}

function radiusForScale(scale: RingFaultScale): number {
  switch (scale) {
    case 'solo':
      return 18;
    case 'party':
      return 24;
    case 'community':
      return 32;
  }
}

function targetFaultCount(
  condition: Condition,
  historyEvents: readonly HistoryEvent[],
  rng: Pcg32,
): number {
  const hasBreach = historyEvents.some((e) => e.kind === 'breach');
  switch (condition) {
    case 'pristine':
      return 0;
    case 'weathered':
      return 2 + (rng.nextU32() % 2); // 2..3
    case 'failing':
      return Math.min(MAX_RING_FAULTS, 6 + (rng.nextU32() % 2) + (hasBreach ? 1 : 0)); // 6..8
    case 'wrecked':
      return Math.min(MAX_RING_FAULTS, 10 + (rng.nextU32() % 3) + (hasBreach ? 1 : 0)); // 10..13
  }
}

function buildScalePlan(count: number, condition: Condition, rng: Pcg32): RingFaultScale[] {
  if (count <= 0) return [];
  const plan: RingFaultScale[] = [];
  if (count === 1) {
    plan.push('solo');
    return plan;
  }
  if (count === 2) {
    plan.push('solo', 'party');
    return plan;
  }
  // Always guarantee one-person -> party -> community spread on every ring with >= 3 faults.
  plan.push('solo', 'party', 'community');
  while (plan.length < count) {
    const r = rng.nextFloat();
    if (condition === 'wrecked') {
      plan.push(r < 0.3 ? 'solo' : r < 0.65 ? 'party' : 'community');
    } else {
      plan.push(r < 0.45 ? 'solo' : r < 0.8 ? 'party' : 'community');
    }
  }
  return plan;
}

function buildKindPlan(
  count: number,
  primaryLight: 'shadow-plate' | 'light-segment' | null,
  condition: Condition,
): RingFaultKind[] {
  const kinds: RingFaultKind[] = [];
  if (primaryLight === null) {
    for (let i = 0; i < count; i++) kinds.push('transit-line');
    return kinds;
  }
  // Allocate roughly half to the ring's sky light system and half to transit corridors,
  // ensuring at least 2 sky faults on failing/wrecked rings (so both plate states appear).
  const minLight =
    condition === 'weathered' ? 1 : Math.min(count, Math.max(2, Math.ceil(count * 0.5)));
  const maxLight = primaryLight === 'shadow-plate' ? Math.min(count, 8) : Math.min(count, 10);
  const lightCount = Math.min(maxLight, minLight);
  for (let i = 0; i < lightCount; i++) kinds.push(primaryLight);
  while (kinds.length < count) kinds.push('transit-line');
  return kinds;
}

function pickHistoryEventId(
  kind: RingFaultKind,
  events: readonly HistoryEvent[],
  occurrence: number,
): string | null {
  if (kind === 'shadow-plate') {
    const ev = events.find((e) => e.kind === 'plate-stall');
    return ev ? ev.id : null;
  }
  if (kind === 'light-segment') {
    const ev = events.find((e) => e.kind === 'rail-quench');
    return ev ? ev.id : null;
  }
  // Transit faults link to breach / pump / drainage / orbital events when present in lore.
  const candidates = events.filter(
    (e) =>
      e.kind === 'breach' ||
      e.kind === 'pump-failure' ||
      e.kind === 'sea-drainage' ||
      e.kind === 'orbital-precession' ||
      e.kind === 'last-maintenance',
  );
  if (candidates.length === 0) return null;
  return candidates[occurrence % candidates.length]?.id ?? null;
}

function preferredAccessForLightFault(
  kind: 'shadow-plate' | 'light-segment',
  scale: RingFaultScale,
  idx: number,
  openRim: boolean,
): RingFaultAccess {
  if (kind === 'shadow-plate') {
    if (openRim && (idx === 0 || scale === 'community')) return 'rim';
    return idx % 2 === 0 ? 'foundation' : 'cave';
  }
  // Built light segments are controlled from foundation power buses, deep caves, or rim stations.
  if (idx % 3 === 0) return 'foundation';
  if (idx % 3 === 1) return 'cave';
  return openRim ? 'rim' : 'foundation';
}

function computeFaultDetails(ctx: RingContext): readonly RingFaultDetail[] {
  const spec = ctx.spec;
  const condition = sanitizeCondition(spec.condition);
  if (condition === 'pristine') return [];

  const history = generateRingHistory(spec);
  const rng = new Pcg32(deriveSeed(spec.seed, 'worldgen', 'ring-faults', history.cultureSeed));
  const count = targetFaultCount(condition, history.events, rng);
  if (count <= 0) return [];

  const primaryLight = primaryLightFaultKind(spec);
  const kinds = buildKindPlan(count, primaryLight, condition);
  const scales = buildScalePlan(count, condition, rng);
  // Pair largest community scale with a signature sky fault when one exists.
  if (primaryLight !== null && scales.length >= 3) {
    const commIdx = scales.indexOf('community');
    const firstScale = scales[0];
    if (commIdx > 0 && firstScale !== undefined) {
      scales[0] = 'community';
      scales[commIdx] = firstScale;
    }
  }

  const workFactor = ringWorkScaleFactor(spec.circumferenceM);
  const openRim = spec.ends !== 'caps' && spec.rimWallHeightM > 0;
  const usedAnchors = new Set<string>();
  const usedEdges = new Set<string>();
  const usedSegments = new Set<number>();
  const usedPlates = new Set<number>();

  const plateCount =
    spec.light.kind === 'squares' ? Math.max(1, Math.round(spec.light.plates.count)) : 0;
  const rawPlateArcFrac =
    spec.light.kind === 'squares' && Number.isFinite(spec.light.plates.angularLength)
      ? spec.light.plates.angularLength / TWO_PI
      : 0.05;

  const details: RingFaultDetail[] = [];
  let plateSeq = 0;
  let segSeq = 0;
  let transitSeq = 0;

  for (let i = 0; i < count; i++) {
    const kind = kinds[i];
    const scale = scales[i];
    if (!kind || !scale) continue;
    const workNeeded = workNeededForScale(scale, workFactor, rng);
    const radiusM = radiusForScale(scale);
    // Golden-ratio spacing around the ring keeps faults well distributed across the arch.
    const baseNorm = floorMod((i + 0.5) / count + (rng.nextFloat() - 0.5) * (0.4 / count), 1);

    if (kind === 'shadow-plate') {
      const idx = plateSeq++;
      // Choose an unused plate index evenly spaced around the plate ring.
      let plateIndex = floorMod(Math.floor(baseNorm * plateCount), Math.max(1, plateCount));
      for (let probe = 0; probe < plateCount; probe++) {
        const cand = (plateIndex + probe) % plateCount;
        if (!usedPlates.has(cand)) {
          plateIndex = cand;
          break;
        }
      }
      if (usedPlates.has(plateIndex)) {
        // More requested plate faults than physical plates on this ring: convert to transit fault.
        const tIdx = transitSeq++;
        const corridor = placeTransitLineFault(ctx, baseNorm, radiusM, rng, usedAnchors, usedEdges);
        const fault: RingFault = {
          id: `tl-${tIdx}`,
          kind: 'transit-line',
          span: corridor.span,
          workNeeded,
          site: corridor.site,
        };
        details.push({
          fault,
          scale: classifyFaultScale(workNeeded),
          historyEventId: pickHistoryEventId('transit-line', history.events, tIdx),
          accessNote: corridor.accessNote,
        });
        continue;
      }
      usedPlates.add(plateIndex);

      const startNorm = floorMod(plateIndex / plateCount, 1);
      const lengthNorm = clamp(rawPlateArcFrac, 0.02, Math.min(0.25, 1 / plateCount));
      // Alternate permanent-day and permanent-night so failing rings show both stalled states.
      const plateState: RingFaultPlateState = idx % 2 === 0 ? 'permanent-day' : 'permanent-night';
      const span: RingFaultSpan = {
        startNorm,
        lengthNorm,
        plateIndex,
        plateState,
      };
      const preferred = preferredAccessForLightFault('shadow-plate', scale, idx, openRim);
      const placed = placeRepairSite(
        ctx,
        floorMod(startNorm + lengthNorm * 0.5, 1),
        preferred,
        radiusM,
        rng,
        usedAnchors,
      );
      const fault: RingFault = {
        id: `sp-${plateIndex}`,
        kind: 'shadow-plate',
        span,
        workNeeded,
        site: placed.site,
      };
      details.push({
        fault,
        scale: classifyFaultScale(workNeeded),
        historyEventId: pickHistoryEventId('shadow-plate', history.events, idx),
        accessNote: placed.accessNote,
      });
    } else if (kind === 'light-segment') {
      const idx = segSeq++;
      const spanSegments = scale === 'community' ? 2 : 1;
      let segmentIndex = floorMod(Math.floor(baseNorm * ARTIFICIAL_SEGMENTS), ARTIFICIAL_SEGMENTS);
      let foundSeg = false;
      for (let probe = 0; probe < ARTIFICIAL_SEGMENTS; probe++) {
        const cand = (segmentIndex + probe) % ARTIFICIAL_SEGMENTS;
        let overlap = false;
        for (let k = 0; k < spanSegments; k++) {
          if (usedSegments.has((cand + k) % ARTIFICIAL_SEGMENTS)) {
            overlap = true;
            break;
          }
        }
        if (!overlap) {
          segmentIndex = cand;
          foundSeg = true;
          break;
        }
      }
      if (!foundSeg) continue;
      for (let k = 0; k < spanSegments; k++) {
        usedSegments.add((segmentIndex + k) % ARTIFICIAL_SEGMENTS);
      }

      const startNorm = segmentIndex / ARTIFICIAL_SEGMENTS;
      const lengthNorm = spanSegments / ARTIFICIAL_SEGMENTS;
      const span: RingFaultSpan = {
        startNorm,
        lengthNorm,
        segmentIndex,
      };
      const preferred = preferredAccessForLightFault('light-segment', scale, idx, openRim);
      const placed = placeRepairSite(
        ctx,
        floorMod(startNorm + lengthNorm * 0.5, 1),
        preferred,
        radiusM,
        rng,
        usedAnchors,
      );
      const fault: RingFault = {
        id: `ls-${segmentIndex}`,
        kind: 'light-segment',
        span,
        workNeeded,
        site: placed.site,
      };
      details.push({
        fault,
        scale: classifyFaultScale(workNeeded),
        historyEventId: pickHistoryEventId('light-segment', history.events, idx),
        accessNote: placed.accessNote,
      });
    } else {
      const tIdx = transitSeq++;
      const corridor = placeTransitLineFault(ctx, baseNorm, radiusM, rng, usedAnchors, usedEdges);
      const fault: RingFault = {
        id: `tl-${tIdx}`,
        kind: 'transit-line',
        span: corridor.span,
        workNeeded,
        site: corridor.site,
      };
      details.push({
        fault,
        scale: classifyFaultScale(workNeeded),
        historyEventId: pickHistoryEventId('transit-line', history.events, tIdx),
        accessNote: corridor.accessNote,
      });
    }
  }

  return details;
}

/**
 * Returns the deterministic list of faults and enriched metadata (scale, lore link, access note)
 * for `ctx`. Returns [] while terrain is pending; retry after ensureGeneratorForSpec(ctx.spec).
 * Cached per `RingContext`; returns a fresh array copy so callers cannot mutate cache.
 */
export function describeRingFaults(ctx: RingContext): RingFaultDetail[] {
  if (!ctx || typeof ctx !== 'object' || !ctx.spec || typeof ctx.spec !== 'object') return [];
  // Site placement probes terrain and materializes stations directly. Never publish
  // a fallback survey, even to callers that maintain their own catalogues.
  if (needsWorldGeneratorLoad(ctx.spec)) return [];
  let cached = detailCache.get(ctx);
  if (!cached) {
    cached = computeFaultDetails(ctx);
    detailCache.set(ctx, cached);
  }
  return cached.slice();
}

/**
 * Await ensureGeneratorForSpec(ctx.spec) first; pending terrain returns [] without caching.
 * Generates the deterministic list of `RingFault`s for `ctx`: empty on pristine rings,
 * several on failing rings, matched to the ring's day scheme and tone, with work costs
 * spread from solo to community scale and every repair site placed where it can be reached.
 */
export function ringFaults(ctx: RingContext): RingFault[] {
  const details = describeRingFaults(ctx);
  const out: RingFault[] = [];
  for (let i = 0; i < details.length; i++) {
    const d = details[i];
    if (d) out.push(d.fault);
  }
  return out;
}
