import type { ContentIssue } from '../load.ts';
import { provinceStyles } from '../terrain.ts';
import {
  type LoadedWaterLooks,
  loadWaterLooks,
  resolveWaterLook,
  validateWaterLooks,
} from './load.ts';
import type { WaterLook } from './types.ts';

export {
  DEFAULT_WATER_LOOK,
  type LoadedWaterLooks,
  loadWaterLooks,
  resolveWaterLook,
  validateWaterLooks,
  WATER_LOOK_SCHEMA,
  type WaterLookRefs,
} from './load.ts';
export type { WaterLook } from './types.ts';

/** Shipped water looks, found by folder scan: adding a file adds a look. */
export const loadedWaterLooks: LoadedWaterLooks = /* @__PURE__ */ loadWaterLooks(
  import.meta.glob('./*.json', { eager: true }),
);

/** All water looks, sorted by key. */
export function waterLooks(): readonly WaterLook[] {
  return loadedWaterLooks.looks;
}

/**
 * The water look for a province style (by its id): the one its `waterLook` field names,
 * or the `default` look when it names none or the style is unknown.
 */
export function waterLookFor(provinceStyleKey: string): WaterLook {
  return resolveWaterLook(loadedWaterLooks, { provinceStyles }, provinceStyleKey);
}

/** Checks the shipped water looks and the province styles' references to them. */
export function validateWater(): ContentIssue[] {
  return validateWaterLooks(loadedWaterLooks, { provinceStyles });
}
