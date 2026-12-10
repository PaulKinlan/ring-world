// Public exports for `@arcward/worldgen` natural caves, starwells & Builders' Undercroft
// (`docs/tasks/worldgen-caves.md`, design 16, M3-D v2).
export {
  caveEntrancesNear,
  type NearbyCaveEntrance,
  queryNearbyCaveEntrances,
} from './entrances.ts';
export {
  type GeneratorCaveProfile,
  isOneillOptionBCaveWindow,
  optionBCaveWindowPairCount,
  resolveGeneratorCaveProfile,
} from './profiles.ts';
export { applyCavesToDensity, caveSampleInto } from './sdf.ts';
export {
  type CaveEntrance,
  type CaveEntranceKind,
  type CaveKind,
  type CaveSample,
  type CaveTheme,
  createCaveSample,
  NATURAL_CAVES_FLAG,
} from './types.ts';
