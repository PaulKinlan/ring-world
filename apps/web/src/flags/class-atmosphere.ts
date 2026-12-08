// ?flags=class-atmosphere (#287): enables curated per-class stellar colour temperature
// and atmospheric scattering signatures loaded from @arcward/content ring-classes/*.json.
// Applied synchronously during address -> RingSpec generation in apps/web/src/app.ts so
// render, sky, light, and worldgen all receive the same RingSpec from frame 0.
import { CLASS_ATMOSPHERE_FLAG } from '@arcward/ringspec';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: CLASS_ATMOSPHERE_FLAG,
  task: 'ringspec',
  turnsOn: 'Per-class stellar colour temperature and atmospheric scattering profiles (D1 identity)',
};

export default flag;
