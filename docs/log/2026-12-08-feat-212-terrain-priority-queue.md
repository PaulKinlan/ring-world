# 2026-12-08: Camera-priority cancellable terrain tile queue and look-ahead prefetch (#212)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `#212`
- **Branch:** `antigravity/feat-212-terrain-priority-queue`

## What changed

- **`packages/render/src/terrain/select.ts`:**
  - Added optional `viewDot?: number` on `SelectedTile` (zero-alloc updated inside `selectTilesInto` and initialized in `createSelectScratch`), measuring the cosine between camera forward vector and direction to each tile's nearest footprint (`1` when directly underfoot).
- **`packages/render/src/terrain/stream.ts`:**
  - Upgraded `tileRequestPriority(distanceM, screenPx, viewDot = 1)` and exported `viewDotWeight()` + `tileRequestScore()` (`(screenPx * viewDotWeight) / max(1, distanceM)`) with bounded tiebreaker so center-of-view high-SSE tiles always outrank peripheral/behind-camera tiles while keeping hole-filling coarse fallback parents (`fallbackRootPriority`) strictly first.
  - Replaced `< -1000` priority magic checks with explicit `isFallback` / `isPrefetch` flags on `WantedEntry`, `PendingRequest`, and `ReadyTile`.
  - Allowed urgent visible tiles (`0.5` margin) and fallback roots to displace stalled prefetch/lower-priority jobs at `maxOutstanding`, tracked `staleDropped` when un-needed tiles leave `wanted` before upload (skipping `UploadBudget` and GPU staging upload), gated look-ahead prefetch uploads off under cache pressure so current-frame LRU-pinned layers (`lastUsedFrame === frame`) cannot be evicted, and tracked `prefetchRequested`, `prefetchHits`, and rolling 128-sample `requestToVisibleP95Ms`.
  - Extended `TileStreamer.update(...)` cleanly with optional zero-alloc `(prefetch, prefetchCount)` parameters; checked prefetch residency via read-only `cache.getByString(...)` (no frame pinning) and gave overlapping visible corridor tiles a forward-priority bias.
- **`packages/render/src/terrain/pass.ts`:**
  - Added zero-alloc float64 camera velocity estimation (`deltaAlong` across `(cam, prevCam)`) rejecting single-frame teleports (`> 50 km` or `> 250 km/s`) and requiring `>= 2` coherent frames before activating look-ahead (`speed > 50 m/s`) at `3.0 s` along normalized velocity (`<= 32` prefetch tiles).
- **`packages/render/src/terrain/workbench.ts` & `tools/bench/gpu-checks/render-terrain.ts`:**
  - Added smooth `__wb.setMotion(...)` + `jump?: boolean` support in `workbench.ts` and a fast `1,000 m/s` cruise + `±90°` camera whip verification section in `tools/bench/gpu-checks/render-terrain.ts` reporting `missingDraws` (`0` holes), `requestToVisibleP95Ms`, and queue cancellation/prefetch counters.
- **`packages/render/src/terrain/queue.test.ts` & `packages/render/src/terrain/queue.browser.test.ts`:**
  - Dedicated tests (no changes to `pass.browser.test.ts` or `stream.test.ts`) verifying priority math, `viewDot`, queue displacement, stale drop before upload, cache-pressure prefetch skipping, LRU protection, teleport/low-speed rejection, and `1,000 m/s` seam-crossing whip behavior.

## Verification

- Pending full headless Metal 3 browser tests and `render-terrain.ts` GPU whip check.
