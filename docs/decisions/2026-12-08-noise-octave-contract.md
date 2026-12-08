# Noise: how octaves wrap, add up and are seeded

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "Splittable layers, as built"); proposed by Claude in task noise

## Context
`@arcward/noise` feeds every height and material on the ring. Its outputs must wrap exactly
round the ring at every octave, be identical in every engine, and let a coarse tile stop at
the octaves it can show while a finer tile adds the rest on top (03 rule 3). Several choices
inside the package constrain `worldgen-terrain` and anything later that reads noise.

## Decision
- **Wrapping.** A coordinate on a wrapping axis is reduced into `[0, period)` with an exact
  floored modulo before anything else, so the result depends on the reduced coordinate only:
  `f(x) === f(x + k * period)` bit for bit whenever `x + k * period` is itself exact (true for
  integer tile index plus small offset). Lacunarity is exactly 2, so octave i has period
  `firstPeriod * 2^i` and the ring wraps at every octave.
- **Octave ranges add up.** `fbm2` and `ridged2` divide by the total amplitude of all
  `o.octaves` octaves, whatever range is asked for, so `sum(0, n) = sum(0, k) + sum(k, n)`
  (within 1e-12, tested). For the same reason `ridged2` is a plain sum of `2 (1 - |n|)^2 - 1`
  per octave, not Musgrave's ridged multifractal, which weights each octave by the one before
  and so cannot be split by octave.
- **At most 32 octaves** (`firstPeriod * 2^(octaves - 1)` should stay within 2^31, the hash's
  lattice range). More throws a `RangeError`.
- **Seeds.** Octave i uses `hash2(seed32, i, "octv")` as its seed; `warp2`'s two displacement
  fields use octave-seed slots `"wrpx"` and `"wrpy"`. Gradients come from a 256-direction table
  built with `detmath`'s `dcos`/`dsin`, scaled by sqrt 2 so gradient noise spans `[-1, 1]`.
- **Hash copy.** The package splits rng's `hash2` (xxHash32, two lanes) into seed, x-lane and
  y-lane steps so a cell hashes each column once, and repeats the octave kernel inline in
  `fbm2` and `ridged2`. V8 would not inline the calls, and a call returning a double
  allocates: 700 ns per 8-octave fbm with calls, about 157 ns written out. A test checks the
  split hash against `hash2` on 100,000 inputs, so rng stays the definition.

## Consequences
- Golden fingerprints in `packages/noise/golden/noise.json` pin all of the above; changing
  any of it changes worlds and needs `pnpm golden:update noise` with a reason (plan 3 rule 5).
- Terrain shaping that wants Musgrave-style ridges (detail only on high ground) must build it
  from per-octave calls itself, accepting that those octaves cannot be split across tiles.
