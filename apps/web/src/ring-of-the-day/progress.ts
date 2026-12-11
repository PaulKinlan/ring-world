// The player's own progress on a day's ring: what their atlas holds for it (design 51,
// single-player version). Read-only: the atlas itself is saved by `atlas-store`.

import { ringOfTheDay } from '@arcward/address';
import type { RingKey } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { AtlasRingSummary } from '../atlas-store/validate.ts';

/** The ring key of a day's ring, as the page builds it when that ring is opened. */
export function dayRingKey(date: string, classAtmosphere = false): RingKey {
  const { address } = ringOfTheDay(date);
  const built = ringSpecFromName(
    address.ring,
    address.overrides,
    classAtmosphere ? { classAtmosphere: true } : undefined,
  );
  return ringKey(built.spec);
}

export interface ProgressSource {
  rings(): Promise<AtlasRingSummary[]>;
}

/** Every ring the atlas holds something for, by ring key. Storage trouble reads as nothing saved. */
export async function readProgress(
  source: ProgressSource | null | undefined,
): Promise<Map<RingKey, AtlasRingSummary>> {
  const out = new Map<RingKey, AtlasRingSummary>();
  if (!source) return out;
  try {
    for (const s of await source.rings()) out.set(s.ringKey, s);
  } catch {
    // No storage (private window, blocked): the calendar still shows the days.
  }
  return out;
}
