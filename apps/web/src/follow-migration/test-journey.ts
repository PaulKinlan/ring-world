// A hand-made journey for the follow-migration tests: four stages along a small cylinder,
// 5 km apart, an hour at each and two hours between.
import { type RingKey, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { Journey, JourneyStage } from '@arcward/worldgen';

export const TEST_C = 20_480;
export const HOUR = 3600;
export const TEST_YEAR0 = 1_000_000;

export function at(absS: number, u = 0, h = 0): RingPos {
  const wrapped = ((absS % TEST_C) + TEST_C) % TEST_C;
  const ts0 = Math.floor(wrapped / TEST_TILE);
  return { ts0, s: wrapped - ts0 * TEST_TILE, u, h };
}
const TEST_TILE = TILE_BASE_M;

export function testJourney(ringKey: RingKey, year = 0, speciesId = 'l1-v0'): Journey {
  const startS = TEST_YEAR0 + year * 10 * HOUR;
  const kinds = ['wintering', 'crossing', 'summer-grounds', 'winter-refuge'] as const;
  const stages: JourneyStage[] = kinds.map((kind, i) => ({
    index: i,
    kind,
    pos: at(1000 + i * 5000, 100 * i, 10 * i),
    startS: startS + i * 3 * HOUR,
    endS: startS + i * 3 * HOUR + HOUR,
    province: i < 2 ? 'Blue shelf' : 'Amber erg',
    crossesWater: i === 1,
    ...(i === 1 ? { feature: { i: 0, j: 0, id: 7 }, featureKind: 'shore', nameSeed: 1234 } : {}),
  }));
  return {
    v: 1,
    id: `y${year}-${speciesId}`,
    ringKey,
    year,
    speciesId,
    lineageIndex: 1,
    startS,
    endS: startS + 10 * HOUR,
    periodS: 10 * HOUR,
    circumferenceM: TEST_C,
    withinM: 2000,
    stages,
  };
}
