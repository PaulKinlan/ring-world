// Released generators kept loadable after the live code moved on (docs/ops/generator-release.md).
//
// Each entry maps a released GEN_VERSION that is no longer the current one to the frozen copy
// of that generator, as a function that records golden links with it. The golden test runs
// every released fixture through its entry here, so an old version that loses its frozen copy
// fails the check. Empty until the first release is succeeded by a second one.
import type { GoldenFixture } from './record.ts';

export type FrozenRecorder = (links: readonly string[]) => Promise<GoldenFixture>;

export const FROZEN_GENERATORS: Readonly<Record<string, FrozenRecorder>> = Object.freeze({});
