// Walking skeleton E2E (copy fallback): keyboard, mouse look, WebGPU frame presentation, and gamepad.
import { describe, it } from 'vitest';
import {
  installSkeletonTestLifecycle,
  runWalkingSkeletonGamepadTest,
  runWalkingSkeletonInputTest,
} from './skeleton-test-helpers.ts';

const state = installSkeletonTestLifecycle();
const label = crossOriginIsolated ? 'copy fallback by flag' : 'copy fallback, page not isolated';
const flags = crossOriginIsolated ? ['copy-snapshots'] : [];

describe(`walking skeleton (${label})`, () => {
  it('starts both workers, moves under keyboard and mouse, and presents a frame', async () => {
    await runWalkingSkeletonInputTest(state, flags, false);
  }, 60_000);

  it('moves and turns under a gamepad', async () => {
    await runWalkingSkeletonGamepadTest(state, flags);
  }, 60_000);
});
