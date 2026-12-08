import { type LoadedWaterLooks, loadWaterLooks } from './load.ts';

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
export const loadedWaterLooks: LoadedWaterLooks = loadWaterLooks(
  import.meta.glob('./*.json', { eager: true }),
);
