// Shared golden cases for ring survival profiles and sector danger samples across presets.
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { createSectorDanger, sectorDangerAt, survivalProfileOf } from './profile.ts';
import type { DangerCause, DangerRating, SurvivalProfile } from './types.ts';

export interface GoldenSurvivalPresetData {
  readonly profile: SurvivalProfile;
  readonly samples: ReadonlyArray<{ readonly rating: DangerRating; readonly cause: DangerCause }>;
}

export interface GoldenSurvivalData {
  readonly presets: Record<string, GoldenSurvivalPresetData>;
}

const SAMPLE_COUNT = 16;

export function goldenSurvivalCases(): GoldenSurvivalData {
  const out: Record<string, GoldenSurvivalPresetData> = {};
  const danger = createSectorDanger();
  for (const name of Object.keys(presets).sort()) {
    const spec = ringSpecFromName(`golden-${name}`, presets[name]).spec;
    const profile = survivalProfileOf(spec);
    const rng = new Pcg32(seedFromName(`survival-golden-${name}`));
    const samples: Array<{ readonly rating: DangerRating; readonly cause: DangerCause }> = [];
    for (let k = 0; k < SAMPLE_COUNT; k++) {
      const s = rng.nextFloat() * spec.circumferenceM;
      const u = (rng.nextFloat() * 2 - 1) * (spec.widthM * 0.5);
      sectorDangerAt(spec, s, u, danger);
      samples.push({ rating: danger.rating, cause: danger.cause });
    }
    out[name] = { profile, samples };
  }
  return { presets: out };
}
