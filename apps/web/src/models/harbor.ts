import type { ModelFixture } from './packer.ts';

// A surveyed site, not a rule for arbitrary coastlines. Pin the complete terrain
// identity (including generator and overrides); harbor.test.ts checks the dry
// approach and the seabed under both hulls before this can move to another spec.
const UMBER_REACH = '1-dev:e79a99e2c89122ca:1ed75941499b69b3';
const NONE: readonly ModelFixture[] = [];
// Local +z is seaward (+s), rudders toward the quay. GLB origins are the
// bottoms of pilings/keels, not the waterline (mean sea level h=0).
const BERTHS: readonly ModelFixture[] = [
  {
    modelId: 'station/harbor-pier',
    modelKind: 'station',
    pos: { ts0: 37, s: 33, u: 1224, h: -0.85 },
    scale: 1,
    yawRad: 0,
    seed: 9,
  },
  {
    modelId: 'craft/hydro-skiff',
    modelKind: 'craft',
    pos: { ts0: 37, s: 38, u: 1219, h: -0.3 },
    scale: 1,
    yawRad: 0,
    seed: 30222,
  },
  {
    modelId: 'craft/catamaran-sailer',
    modelKind: 'craft',
    pos: { ts0: 37, s: 41, u: 1230, h: -0.45 },
    scale: 1,
    yawRad: 0,
    seed: 51907,
  },
];

export function harborSites(key: string, water: boolean): readonly ModelFixture[] {
  return water && key === UMBER_REACH ? BERTHS : NONE;
}
