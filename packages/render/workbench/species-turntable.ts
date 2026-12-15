import { buildFaunaBatchFromItems } from '../src/fauna/batch.ts';
import type { ModularFaunaAtlasStats } from '../src/fauna/modular-atlas.ts';
import type { FaunaRenderBatch, FaunaSpeciesRenderSpec } from '../src/fauna/types.ts';
import data from './species-catalog.ts';

export interface Specimen {
  ring: string;
  seed: string;
  key: string;
  name: string;
  spec: FaunaSpeciesRenderSpec;
}

// Serialized by species-generate.mjs from the web render bridge.
export const specimens: readonly Specimen[] = data;

export function parseSpecimen(params: URLSearchParams): Specimen | undefined {
  return specimens.find(
    (s) => s.ring === params.get('ring') && String(s.spec.id) === params.get('species'),
  );
}

export function specimenQuery(params: URLSearchParams, s: Specimen | undefined): void {
  if (s) {
    params.set('ring', s.ring);
    params.set('species', String(s.spec.id));
  } else {
    params.delete('species');
    params.delete('ring');
  }
}

export function specimenBatch(s: Specimen, gait: number, omit: boolean): FaunaRenderBatch {
  const { morphology, ...legacy } = s.spec;
  // The atlas retains slots when a genome disappears on the same ring. Isolate
  // the missing-genome control so it cannot silently draw an earlier specimen.
  const key = omit ? `${s.key}-missing` : s.key;
  const batch = buildFaunaBatchFromItems(key, [
    { ...legacy, s: 0, u: 0, h: 0, yawRad: 0, speedMps: gait * legacy.cruiseSpeedMps },
  ]);
  return { ...batch, species: [omit ? legacy : s.spec] };
}

export function meshStatus(
  batch: FaunaRenderBatch | null,
  atlas: ModularFaunaAtlasStats | null,
): string {
  if (!batch || !atlas) return 'Pending';
  if (atlas.disabledByFlag) return 'Legacy · disabled';
  if (!batch.species[0]?.morphology) return 'Legacy · no genome';
  if (batch.ringKey !== atlas.activeRingKey) return 'Pending';
  return atlas.activeSlots > 0 ? 'Modular' : 'Legacy · no atlas slot';
}
