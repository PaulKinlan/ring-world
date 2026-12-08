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
