// Walking skeleton E2E (shared memory): keyboard, mouse look, WebGPU frame presentation, and gamepad.
import { describe, it } from 'vitest';
import {
  installSkeletonTestLifecycle,
  runWalkingSkeletonGamepadTest,
  runWalkingSkeletonInputTest,
} from './skeleton-test-helpers.ts';

const state = installSkeletonTestLifecycle();

describe.skipIf(!crossOriginIsolated)('walking skeleton (shared memory)', () => {
  it('starts both workers, moves under keyboard and mouse, and presents a frame', async () => {
    await runWalkingSkeletonInputTest(state, [], true);
  }, 60_000);

  it('moves and turns under a gamepad', async () => {
    await runWalkingSkeletonGamepadTest(state, []);
  }, 60_000);
});
