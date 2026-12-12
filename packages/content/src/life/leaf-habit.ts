// Leaf habit and autumn colour with their defaults applied (design 62, choices SL3 and SL5).
import type { Rgb } from '@arcward/core';
import type { PlantLeafHabit, PlantSpeciesBase } from '../types.ts';

/** The colour a species turns when content gives it none: a warm amber, linear RGB. */
export const DEFAULT_AUTUMN_COLOUR: Rgb = Object.freeze([0.78, 0.36, 0.06] as const);

/** The species' leaf habit; absent counts as evergreen (SL3). */
export function leafHabitOf(species: Pick<PlantSpeciesBase, 'leafHabit'>): PlantLeafHabit {
  return species.leafHabit === 'deciduous' ? 'deciduous' : 'evergreen';
}

/** The species' autumn colour; absent means `DEFAULT_AUTUMN_COLOUR` (SL5). */
export function autumnColourOf(species: Pick<PlantSpeciesBase, 'autumnColour'>): Rgb {
  return species.autumnColour ?? DEFAULT_AUTUMN_COLOUR;
}
