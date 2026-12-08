# 2026-12-08 — Fix #710 (`packages/render/src/terrain/{pass,select,stream}.ts` GPU lifecycle, rim-wall look-ahead, and non-finite guards)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `@terrain-fix`)
**Issue:** #710 (`bug`, `found`, `size-S`)
**Branch:** `antigravity/fix-710-render-terrain-pass-stream-guards`

## Summary

Hardened `packages/render/src/terrain/{pass,select,stream}.ts` (100% disjoint from open PR #700's `{cache,depth-probe,mesh,materials*}`):

1. **`packages/render/src/terrain/pass.ts`**:
   - Calls `this.destroy()` at the start of `init()` to eliminate GPU buffer/texture/cache leaks on re-`init`, and fences `await Promise.all([createRenderPipelineAsync x 3])` with monotonic `#initToken` so mid-`init` `destroy()` never leaves orphaned pipelines on a destroyed pass.
   - Clears `#color.view`, `#depth.view`, `#depthReadOnly.view`, `#sampler`, and `#ring` in `destroy()`.
   - Guards `#resolveCacheConfig` against non-finite `capacity`/`uploadBytesPerFrame`.
   - Guards `#updateLookAhead` against non-finite `cam.{ts0,s,u,h}` / `ctx.timeS` / `dtS`, and skips emitting look-ahead children whose `[cu0, cu0 + childEdge]` falls outside the ring rim walls `[-halfW, +halfW]`.
2. **`packages/render/src/terrain/select.ts`**:
   - Guards `computeLodMultiplier`, `computeMorphStartRatio`, `defaultMaxDrawDist`, and `selectTilesInto` against non-finite camera/viewport/ring/horizon inputs so `selectTilesInto` never emits `NaN` tile distances, morphs, or screen sizes.
3. **`packages/render/src/terrain/stream.ts`**:
   - Guards `TileStreamer` `maxOutstanding` against non-finite values so `NaN` cannot disable the concurrency cap.
   - Sanitizes non-finite `nowMs`, `selectedCount`, and `prefetchCount` in `update()` so latency stats never turn `NaN`.
   - Wraps `pool.submit()` in `try/catch` (deleting leaked `#inFlight` slot and recording failure) and wraps optional `store.put()` in `try/catch` so persistent-cache write errors never drop completed tile uploads.
4. **Tests**:
   - Added `packages/render/src/terrain/pass-lifecycle.test.ts` (re-`init` leak freedom + mid-`init` `destroy()` fencing).
   - Added regression tests in `packages/render/src/terrain/select.test.ts` and `packages/render/src/terrain/stream.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/render run lint`: PASS (`biome check .`, 279 files, 0 issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/select.test.ts src/terrain/stream.test.ts src/terrain/queue.test.ts src/terrain/pass-lifecycle.test.ts`: **4/4** files, **27/27** tests PASS (`244 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/queue.browser.test.ts`: PASS
