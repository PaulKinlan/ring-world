import { describe, expect, it } from 'vitest';
import {
  capPlantings,
  GROVE_REACH_M,
  type GrovePlantsJob,
  MAX_PLANTINGS_PER_RING,
  type Planting,
} from './groves.ts';
import { type GenJob, type GenResultOf, isMessage, type MainToRender } from './messages.ts';
import type { RingKey } from './ring-spec.ts';

const ringKey: RingKey = 'amber-hollow/basne-gen';

function planting(i: number): Planting {
  return {
    id: `p${i}`,
    speciesIndex: i % 7,
    pos: { ts0: i, s: 12.5 + i, u: -3.25 },
    plantedAtS: 1_700_000_000 + i * 86_400,
  };
}

describe('planted groves contract', () => {
  it('carries the planting list to the render worker and survives the port (structured clone)', () => {
    const msg: MainToRender = {
      v: 1,
      type: 'setPlantings',
      ringKey,
      plantings: [planting(0), planting(1)],
      ringTimeS: 1_700_100_000,
    };
    expect(isMessage(msg)).toBe(true);
    const copy = structuredClone(msg);
    expect(copy).toEqual(msg);
    expect(isMessage(copy)).toBe(true);
  });

  it('caps the list at 256 records, keeping order', () => {
    expect(MAX_PLANTINGS_PER_RING).toBe(256);
    const many = Array.from({ length: 300 }, (_, i) => planting(i));
    const capped = capPlantings(many);
    expect(capped).toHaveLength(MAX_PLANTINGS_PER_RING);
    expect(capped[0]).toBe(many[0]);
    expect(capped[255]).toBe(many[255]);
    const few = many.slice(0, 10);
    expect(capPlantings(few)).toBe(few);
    expect(capPlantings([])).toEqual([]);
  });
});

describe('grove plant tile job', () => {
  it('resolves to a plants result and survives the port', () => {
    const job: GenJob = {
      kind: 'genGrovePlants',
      ringKey,
      key: { level: 2, ts: 3, tu: -1 },
      plantings: [planting(4)],
      timeS: 1_700_500_000,
    };
    expect(structuredClone(job)).toEqual(job);
    const check: GenResultOf<GrovePlantsJob>['kind'] = 'plants';
    expect(check).toBe('plants');
    expect(GROVE_REACH_M).toBe(96);
  });
});
