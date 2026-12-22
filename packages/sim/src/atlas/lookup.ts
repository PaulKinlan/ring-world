// Where the atlas asks for the features near the player when they are found in another worker.
import type { Feature, RingPos, RingSpec } from '@arcward/core';

/** Finds features without holding up the tick. `done` gets null when the search failed. */
export type AtlasLookup = (
  ring: RingSpec,
  pos: RingPos,
  radiusM: number,
  done: (features: readonly Feature[] | null) => void,
) => void;

let lookup: AtlasLookup | null = null;

/** Sets the lookup for every world in this worker; `null` goes back to searching in the tick. */
export function setAtlasLookup(next: AtlasLookup | null): void {
  lookup = next;
}

export function atlasLookup(): AtlasLookup | null {
  return lookup;
}
