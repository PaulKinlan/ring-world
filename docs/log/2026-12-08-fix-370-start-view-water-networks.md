# Fix #370: Move bare-ring start-view search off the main thread and pre-screen with uncarved heights

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #370 (`packages/worldgen`, `apps/web`)
- **Branch:** `antigravity/fix-370-start-view-water-networks`
- **Contracts changed:** None (`packages/core` untouched; additive `baseHeightAt` helper exported from `@arcward/worldgen`).

## Why both changes
Measuring `start-view.test.ts` in Node v25.3.0 before the change showed `openStart` taking `627 ms` on `amber-hollow` (`great`) and `392 ms` on `small` because probing every point in expanding 17×17 squares through `groundFor(ctx).heightAt` invoked `carvePoint` / `provinceCarve` for every traversed province. Even after screening squares with uncarved `baseHeightAt` (cutting `great` down to **128** carved `heightAt` samples — a single verified winning candidate plus `resolvePlacement`), validating that one province still took `103.8 ms` on `great` (`86.0 ms` on `small`), which can still exceed the 50 ms main-thread long-task budget on its own. Running the two-phase search in a dedicated one-shot module worker removes province water-network builds (and static worldgen/sim loading) from the browser main thread entirely while keeping worker runtime short.

## Changes
- `packages/worldgen/src/terrain/layers.ts` & `packages/worldgen/src/index.ts`: added zero-allocation `baseHeightAt(ctx, ts0, s, u)` wrapping the same coordinate normalisation as `heightAt` and delegating to `evalBaseHeightNormalised(ctx, nTs0, nS, u, TERRAIN_OCTAVES)` without running water carving.
- `packages/worldgen/src/terrain/base-height.test.ts`: verifies parity with `evalBaseHeightNormalised`, coordinate wrapping/carry across `TILE_BASE_M` and `tilesAround0`, and determinism.
- `apps/web/src/integration/start-view-search.ts`: extended `openStartSteps` / `openStart` with an optional `probeHeight` callback (preserving original single-pass behavior when omitted). When supplied, each search square is screened with `probeHeight`, open directions (`horizon <= OPEN_RAD`) are sorted deterministically by score and verified against carved `ground` until the nearest open walkable spot passes (deferring blocked candidates unless `half > spec.widthM` or the final square), and added `openStartForRing` + sliced `findStartPlaceOnMain` (with `AbortSignal` support).
- `apps/web/src/integration/start-view-worker.ts` & `apps/web/src/workers/start-view.ts`: one-shot module worker invoking `openStartForRing`.
- `apps/web/src/integration/start-view-client.ts`: lightweight launcher (`1.91 kB` raw / `0.91 kB` gzip) with no static runtime import of `@arcward/worldgen` or `@arcward/sim`; spawns the one-shot `start-view` worker when `Worker` is available, terminates it on reply/error/abort, emits `boot.start-view` with `offThread: true`, and falls back to dynamically imported `findStartPlaceOnMain` when `Worker` is absent or fails before replying.
- `apps/web/src/integration/start-view.ts`: preserves existing barrel exports without introducing circular imports.
- `apps/web/src/app.ts`: imports `findStartPlace` from `./integration/start-view-client.ts`, wires an `AbortController` hooked into `stops` so stopping mid-boot terminates the worker immediately, and ignores rejections once `stopped`.
- `apps/web/src/integration/start-view.test.ts`: covers `openStartForRing` across all five ring presets, verifies carved `ground.heightAt` sample count stays under 260 on `great` (measured: `128`), tests carved rejection fallback, `startStartViewWorker`, `Worker` dispatch + termination, `Worker` error fallback to sliced main-thread search, yielding, and immediate `AbortError` handling.

## Measurements (Node v25.3.0, `amber-hollow`)
- Before (`openStart`, direct carved `groundFor` scan):
  - `great`: `627 ms`
  - `small`: `392 ms`
- After (`openStartForRing`, `baseHeightAt` pre-screen + carved `groundFor` verify):
  - `great`: `103.8 ms` (`128` carved `heightAt` calls)
  - `orbital`: `55.9 ms`
  - `small`: `86.0 ms`
  - `tuned`: `29.9 ms`
  - `bishop`: `51.0 ms`
- Production bundle (`pnpm --filter @arcward/web build`): `start-view-client` `1.91 kB` (`0.91 kB` gzip) on the main-thread dynamic edge; worker chunk `start-view` `112.02 kB`.

## Verification
- `pnpm --filter @arcward/worldgen exec vitest run src/terrain/base-height.test.ts`: PASS (2/2)
- `pnpm --filter @arcward/web exec vitest run src/integration/start-view.test.ts`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/worldgen lint` & `typecheck`: PASS
- `pnpm --filter @arcward/web lint`, `typecheck`, and `build`: PASS
- Full cross-package and headless Chromium browser tests verified on GitHub Actions CI `check` (keeping the Mac GPU lock queue free for rendering tasks).

## Round 2 (Copilot feedback + CI browser test stability)
- Chromium CI (`run 48082258784`) confirmed `boot.start-view` ran off-thread with `slices: 1`, `offThread: true`, and `busyMs: 0.170–0.390 ms` on the main thread (zero start-view errors; all `@arcward/worldgen` checks and `14/15` `@arcward/web` files passed).
- `apps/web/src/integration/start-view-search.ts`: updated `verifyCandidates` to compare `cand.nearness >= found.best.score`, breaking only when `orderedByNearness` is `true` (`openCandidates`, where `probeScore === nearness`) and using `continue` for `blocked` fallback candidates so a nearer probe-blocked candidate opened by carving is not skipped behind a farther candidate with a lower uncarved horizon (Copilot thread `PRRT_kwDOWKvz287BPRaI`). Added matching regression test in `apps/web/src/integration/start-view.test.ts`.
- `apps/web/src/app.browser.test.ts`: under cold parallel CI Vite worker transforms (`ms: 2.05–8.77 s` wall time while `busyMs` stayed `0.17–0.39 ms`), headless SwiftShader lost its WebGPU adapter (`The renderer stopped: GPU device could not be recreated: no WebGPU adapter`) before `await a.started` settled in tests 3 and 4. Those tests now assert the synchronous step-3 `e.message` state immediately after `boot(...)` and apply the same `^The renderer stopped:` post-`started` guard already present in tests 1 and 2 (`lines 117-120`).
