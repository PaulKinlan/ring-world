// @arcward/tool-gen-release: golden links and the world generator release (07, 0008).
// Public entry point. Other packages may import only from here.
export { GOLDEN_RING_CLASSES, goldenLinks } from './cases.ts';
export { diffFixture, fixturePath, fixtureVersions, readFixture } from './fixture.ts';
export { FROZEN_GENERATORS, type FrozenRecorder } from './frozen.ts';
export {
  type GoldenFixture,
  type GoldenLink,
  GoldenRecorder,
  type GoldenSample,
  isDevVersion,
  placeOf,
  recordAll,
  SAMPLE_OFFSETS_M,
} from './record.ts';
export { readGenVersion, releaseChecklist, releaseProblem, withGenVersion } from './release.ts';
