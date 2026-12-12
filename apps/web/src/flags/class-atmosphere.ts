// ?flags=class-atmosphere (#287): enables curated per-class stellar colour temperature
// and atmospheric scattering signatures loaded from @arcward/content ring-classes/*.json.
// Applied synchronously during address -> RingSpec generation in apps/web/src/app.ts so
// render, sky, light, and worldgen all receive the same RingSpec from frame 0.
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Matches `CLASS_ATMOSPHERE_FLAG` in `@arcward/ringspec` (inlined for cold-boot diet, Refs #4765). */
export const CLASS_ATMOSPHERE_FLAG = 'class-atmosphere';

const flag: FeatureFlag = {
  name: CLASS_ATMOSPHERE_FLAG,
  // Each ring class gets its own star colour and air (#287, design decision D1). It only changes numbers in the ring spec built on the page, so it costs nothing per frame and stays on at every quality level.
  defaults: { group: 'core', order: 1 },
  task: 'ringspec',
  hub: {
    label: 'Class Atmosphere',
    milestone: 'm3-living-ring',
    description: 'Per-class stellar colour temperature & atmospheric scatter profiles.',
  },
  turnsOn: 'Per-class stellar colour temperature and atmospheric scattering profiles (D1 identity)',
};

export default flag;
