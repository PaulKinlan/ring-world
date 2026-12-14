import { fromAbsS, type ObsRecord } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  createDefaultJourneyEnvironment,
  MAX_TOTAL_PLAN_SAMPLES,
  planJourney,
} from '../ring-atlas/journey-planner.ts';

/** Match journey-planner.test.ts: one fresh weather environment, then reuse its caches. */
export function measureGreatJourney(): ObsRecord[] {
  const spec = ringSpecFromName('ring-great').spec;
  const input = {
    spec,
    originPos: fromAbsS(0, spec.circumferenceM, 0, 100),
    destination: {
      id: 'far',
      name: 'Antipode Station',
      summary: 'Antipode Station',
      category: 'structures',
      source: 'landmark' as const,
      attractionScore: 4,
      addressUrl: '',
      pos: fromAbsS(spec.circumferenceM * 0.25, spec.circumferenceM, 2_000, 120),
    },
    clock: { nowMs: 1_700_000_000_000, nowGameS: 1_000, rate: 1 },
    availability: { unlockedModes: ['ship'] as const, lockedModes: [] },
    env: createDefaultJourneyEnvironment(spec, ['weather']),
  };
  const records: ObsRecord[] = [];
  for (let i = 0; i <= 20; i++) {
    const t0 = performance.now();
    const plan = planJourney(input);
    if (
      plan.sampleCount > MAX_TOTAL_PLAN_SAMPLES ||
      plan.options[0]?.verifiedCoverage !== 'sampled-coarse' ||
      plan.options[0].forecastStatus === 'missing'
    ) {
      throw new Error('Great Ring benchmark expected a bounded, sampled weather route');
    }
    records.push({
      k: 'span',
      th: 'main',
      n: i === 0 ? 'journey.cold' : 'journey.warm',
      t0,
      d: plan.computeTimeMs,
    });
  }
  return records;
}
