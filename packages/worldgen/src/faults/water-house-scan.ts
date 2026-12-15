// Bounded offline seed scanner and pinned fixture builder for the M4 water-house repair site (#6497).
import { sectorOffsetAt } from '@arcward/ringspec';
import { ringContext } from '../context/ring-context.ts';
import { createWater } from '../water/water-at.ts';
import { describeRingFaults } from './faults.ts';
import { evaluateWaterHouseFault } from './water-house.ts';
import {
  buildWaterHouseSpec,
  WATER_HOUSE_DAY_FRACTION_T,
  WATER_HOUSE_FIXED_SEED_SET,
  WATER_HOUSE_PRIMARY_REPLAY_PATH,
  WATER_HOUSE_PRIMARY_SECTOR_NAME,
  type WaterHouseCandidateEvaluation,
  type WaterHouseFixtureEntry,
  type WaterHouseRejectReason,
  type WaterHouseRingScan,
  type WaterHouseScanResult,
  type WaterHouseSeedInput,
} from './water-house-types.ts';

/**
 * Scans a bounded fixed seed set offline and returns every evaluated ring/fault and the
 * highest-scoring deterministic primary solo candidate (keeping pristine/unsupported rings empty).
 */
export function scanWaterHouseCandidates(
  seedSet: readonly WaterHouseSeedInput[] = WATER_HOUSE_FIXED_SEED_SET,
): WaterHouseScanResult {
  const rings: WaterHouseRingScan[] = [];
  const accepted: WaterHouseCandidateEvaluation[] = [];

  for (let i = 0; i < seedSet.length; i++) {
    const input = seedSet[i];
    if (!input) continue;
    const spec = buildWaterHouseSpec(input);
    const ctx = ringContext(spec);
    const ringRejectReasons: WaterHouseRejectReason[] = [];

    if (spec.condition === 'pristine') {
      ringRejectReasons.push('pristine-ring');
      rings.push({ input, spec, acceptedCount: 0, ringRejectReasons, evaluations: [] });
      continue;
    }

    const details = describeRingFaults(ctx);
    if (details.every((d) => d.fault.kind !== 'light-segment')) {
      ringRejectReasons.push('unsupported-kind');
      rings.push({ input, spec, acceptedCount: 0, ringRejectReasons, evaluations: [] });
      continue;
    }

    const water = createWater(ctx);
    const evaluations: WaterHouseCandidateEvaluation[] = [];
    let acceptedCount = 0;

    for (let j = 0; j < details.length; j++) {
      const detail = details[j];
      if (detail?.scale !== 'solo') continue;
      const ev = evaluateWaterHouseFault(ctx, detail, water, 'light-segment');
      evaluations.push(ev);
      if (ev.accepted) {
        acceptedCount += 1;
        accepted.push(ev);
      }
    }

    rings.push({ input, spec, acceptedCount, ringRejectReasons, evaluations });
  }

  let selected: WaterHouseCandidateEvaluation | null = null;
  let bestRank = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < accepted.length; i++) {
    const cand = accepted[i];
    if (!cand) continue;
    const matchingInput = rings.find(
      (r) => r.spec.name === cand.ring && r.acceptedCount > 0,
    )?.input;
    const rank = cand.score + (matchingInput?.light === undefined ? 500 : 0);
    if (rank > bestRank) {
      bestRank = rank;
      selected = cand;
    }
  }

  return { rings, accepted, selected };
}

/**
 * Generates the complete published fixture entry for the primary water-house site
 * (`sill-weir`, `class: 'small'`, `terrainVersion: 2`, fault `ls-8`) directly from worldgen.
 */
export function buildPrimaryWaterHouseFixture(): WaterHouseFixtureEntry {
  const spec = buildWaterHouseSpec({
    label: 'primary-water-house',
    ring: 'sill-weir',
    ringClass: 'small',
    terrainVersion: 2,
  });
  const ctx = ringContext(spec);
  const water = createWater(ctx);
  const target = describeRingFaults(ctx).find((d) => d.fault.id === 'ls-8');
  if (!target) throw new Error('Expected fault ls-8 on sill-weir small terrainVersion=2');
  const ev = evaluateWaterHouseFault(ctx, target, water, 'light-segment');
  const alt1 = ev.alternateApproaches[0];
  const alt2 = ev.alternateApproaches[1];
  if (!ev.accepted || !ev.footprint || !ev.primaryApproach || !alt1 || !alt2) {
    throw new Error(`Primary water-house candidate ls-8 rejected: ${ev.reasons.join(', ')}`);
  }
  const sec = sectorOffsetAt(spec, ev.primaryApproach.startPos);

  return {
    ring: spec.name,
    ringClass: spec.ringClass,
    terrainVersion: 2,
    condition: spec.condition,
    lightKind: spec.light.kind,
    faultId: target.fault.id,
    faultKind: target.fault.kind,
    scale: target.scale,
    workNeeded: target.fault.workNeeded,
    segmentIndex: target.fault.span.segmentIndex ?? null,
    sitePos: target.fault.site.pos,
    sectorI: sec.i,
    sectorJ: sec.j,
    sectorName: WATER_HOUSE_PRIMARY_SECTOR_NAME,
    sectorXKm: sec.x,
    sectorYKm: sec.y,
    footprint: ev.footprint,
    primaryApproach: ev.primaryApproach,
    alternateApproaches: [alt1, alt2],
    dayFractionT: WATER_HOUSE_DAY_FRACTION_T,
    replayPath: WATER_HOUSE_PRIMARY_REPLAY_PATH,
  };
}
