// Golden fingerprint cases for `placePlants`: 3 tiles per preset across all 5 ring presets.

import { PLANT_TILE_LEVEL } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../../context/ring-context.ts';
import { placePlants } from './place.ts';

export interface PlantGoldenCase {
  readonly preset: 'bishop' | 'great' | 'orbital' | 'small' | 'tuned';
  readonly kind: 'wrap' | 'forest' | 'edge';
  readonly ts: number;
  readonly tu: number;
}

export interface PlantGoldenEntry extends PlantGoldenCase {
  readonly count: number;
  readonly hash: string;
}

export interface PlantGoldenReport {
  readonly cases: readonly PlantGoldenEntry[];
}

export const PLANT_GOLDEN_CASES: readonly PlantGoldenCase[] = [
  { preset: 'bishop', kind: 'wrap', ts: 0, tu: -3 },
  { preset: 'bishop', kind: 'forest', ts: 703, tu: -7 },
  { preset: 'bishop', kind: 'edge', ts: 779, tu: -20 },
  // The great ring's first thousands of km lie under a lake since the ground was carved to
  // the water (worldgen-water-carve), so its cases sit out on land.
  { preset: 'great', kind: 'wrap', ts: 0, tu: 312500 },
  { preset: 'great', kind: 'forest', ts: 1502074061, tu: 156250 },
  { preset: 'great', kind: 'edge', ts: 375518515, tu: -312500 },
  { preset: 'orbital', kind: 'wrap', ts: 0, tu: -10546 },
  { preset: 'orbital', kind: 'forest', ts: 1121, tu: -32 },
  { preset: 'orbital', kind: 'edge', ts: 1007, tu: 7 },
  { preset: 'small', kind: 'wrap', ts: 0, tu: -562 },
  { preset: 'small', kind: 'forest', ts: 266, tu: -23 },
  { preset: 'small', kind: 'edge', ts: 19, tu: -33 },
  { preset: 'tuned', kind: 'wrap', ts: 0, tu: -5 },
  { preset: 'tuned', kind: 'forest', ts: 38, tu: -6 },
  { preset: 'tuned', kind: 'edge', ts: 114, tu: -19 },
];

export function computePlantGoldenReport(): PlantGoldenReport {
  const ctxByPreset = new Map<string, ReturnType<typeof ringContext>>();
  const cases: PlantGoldenEntry[] = [];

  for (const c of PLANT_GOLDEN_CASES) {
    let ctx = ctxByPreset.get(c.preset);
    if (!ctx) {
      const override = presets[c.preset];
      if (!override) throw new Error(`missing preset ${c.preset}`);
      const { spec } = ringSpecFromName(`plant-golden-${c.preset}`, override);
      ctx = ringContext(spec);
      ctxByPreset.set(c.preset, ctx);
    }
    const tile = placePlants(ctx, { level: PLANT_TILE_LEVEL, ts: c.ts, tu: c.tu });
    const bytes = new Uint8Array(
      tile.instances.buffer,
      tile.instances.byteOffset,
      tile.instances.byteLength,
    );
    cases.push({
      preset: c.preset,
      kind: c.kind,
      ts: c.ts,
      tu: c.tu,
      count: tile.count,
      hash: fingerprint64(bytes),
    });
  }

  return { cases };
}
