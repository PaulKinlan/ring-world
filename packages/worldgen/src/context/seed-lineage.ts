// Generator lineage salt for worldgen seeds (#5923, decision 2026-12-13-launch-keeps-todays-worlds).
//
// `spec.gen` names the generator release and stays part of every `RingKey`, but it must not reach
// worldgen's seeds directly: renaming `1-dev` to `1` at launch has to build exactly the same worlds.
// Every worldgen seed therefore derives from a lineage salt instead of the raw label.
import type { RingSpec, Seed } from '@arcward/core';
import { deriveSeed } from '@arcward/rng';

/** Release labels of one generator lineage: `1-dev` and `1` share lineage `1`. */
const RELEASE_LABEL_RE = /^(\d+)(?:-dev)?$/;

/**
 * Maps a generator label to the salt worldgen seeds derive from.
 *
 * - A release label `N` or its pre-release `N-dev` maps to `N-dev`. That keeps every world
 *   generated under `1-dev` bit-for-bit identical once the label becomes `1`, while a future
 *   major release (`2-dev` / `2`) gets a fresh lineage.
 * - Any other label (custom or test generators) is used unchanged, so its worlds do not move.
 */
export function worldgenSeedSalt(gen: string): string {
  const m = RELEASE_LABEL_RE.exec(gen);
  return m ? `${m[1]}-dev` : gen;
}

/** Root worldgen seed for `spec`: `deriveSeed(spec.seed, 'worldgen', worldgenSeedSalt(spec.gen))`. */
export function worldgenRootSeed(spec: Pick<RingSpec, 'seed' | 'gen'>): Seed {
  return deriveSeed(spec.seed, 'worldgen', worldgenSeedSalt(spec.gen));
}
