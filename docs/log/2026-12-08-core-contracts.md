# 2026-12-08: core-contracts (Claude, Opus 5.5)

Task `core-contracts`, issue #11. Built on the scaffold (PR 41).

## Done

- `packages/core/src/`: ids, ring spec, coordinates and tiles (`deltaS`, `deltaPosS`,
  `normalisePos`, tile keys), worldgen data shapes and the `Ground` seam, light sample,
  world address, obs records and endpoints, render pass interface and pass orders, the
  frame uniform block (WGSL plus offsets plus an allocation-free writer), every message
  in plan section 6 (plus `survey`, overview rows and the snapshot copy message),
  seqlock input and view snapshots, flags, budgets, a `WorkerScope` interface.
- 23 tests: tile wrapping at every level for five ring sizes, exact `fromAbsS`/`absS`
  round trips and `deltaPosS` across `s = 0` on a great ring, snapshot round trips on
  shared and plain buffers, stalled-writer and torn-read retries, WGSL alignment of the
  frame uniforms, message and flag parsing.

## Notes for other tasks

- `tileEdgeM` uses `1 << level`, not `2 ** level`, so it is exact under the determinism rules.
- The camera angle round the ring is a float32 in the uniforms. At great-ring scale that is
  about 60 km of precision, which is far finer than an overview texel (about 58,000 km), so
  it is fine for indexing the overview; the sky pass must still do its geometry relative to
  the camera (21 rule 5).
- Typed-array reads use `?? 0` because of `noUncheckedIndexedAccess`.

## Review pass (Claude, Fable 5.2, same day, at Paul's request)

Paul changed the model and asked for a review before continuing. Found and fixed:

- **Messages:** worldgen workers had no `init` (index, job port, obs port): added `MainToGen`.
  Input copies for the non-isolated fallback had no route: `SnapshotCopy` is now part of
  `MainToSim` and `MainToRender`. Benchmarks had no way to drive the camera without editing
  sim: added `followPath` and `pathDone` (and a line in the `sim-core` task). `look` in
  messages is documented as radians.
- **Determinism check** now also covers `core` and `detmath` (detmath must itself avoid
  `Math.sin` and friends; core's coordinate helpers feed generation).
- **Browser tests** had no shared set-up and CI had no browser: added `@arcward/testkit`
  with `browserTest()` (Chromium, isolation headers on by default, WebGPU flags), a
  cached Chromium install in the workflows, and the dependency in every package that
  will need it, so the lock file does not change again.
- Checked here: headless Chromium gives a WebGPU adapter and device (software), and a
  cross-origin isolated page with a worker sharing memory. So `render-core` can have
  one-frame tests in CI.

Not changed, noted: no audio messages yet (`audio-skeleton` will need a small contract PR);
the camera's ring angle in the uniforms is float32 (see above).
