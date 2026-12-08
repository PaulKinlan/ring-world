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
  - Allowed urgent visible tiles (`0.5` margin) and fallback roots to displace stalled prefetch/lower-priority jobs at `maxOutstanding`, tracked `staleDropped` when completed tiles leave `wanted` before upload (skipping `UploadBudget` and GPU staging upload), gated look-ahead prefetch uploads off under cache pressure so current-frame LRU-pinned layers (`lastUsedFrame === frame`) cannot be evicted, and tracked `prefetchRequested`, `prefetchHits`, and rolling 128-sample `requestToVisibleP95Ms`.
  - Extended `TileStreamer.update(...)` cleanly with optional zero-alloc `(prefetch, prefetchCount)` parameters; checked prefetch children residency via read-only `cache.getByString(...)` (no frame pinning), gave overlapping visible corridor tiles a forward-priority bias, and kept active/surrounding `MAX_LEVEL` horizon roots protected via `#protectedRootLayers` when `cache.capacity >= 64` so camera whips never uncover missing roots.
- **`packages/render/src/terrain/pass.ts`:**
  - Added zero-alloc float64 camera velocity estimation (`deltaAlong` across `(cam, prevCam)`) rejecting single-frame teleports (`> 50 km` or `> 250 km/s`) and requiring `>= 2` coherent frames before activating look-ahead (`speed > 50 m/s`), emitting surrounding `MAX_TILE_LEVEL` horizon roots plus `(level - 1)` children of the closest `6` forward-corridor parents expected to split within `3.5 s`.
- **`packages/render/src/terrain/workbench.ts` & `tools/bench/gpu-checks/render-terrain.ts`:**
  - Added smooth `__wb.setMotion(...)` + `jump?: boolean` support in `workbench.ts` and a fast `1,000 m/s` cruise + `±90°` camera whip verification section in `tools/bench/gpu-checks/render-terrain.ts` reporting `missingDraws` (`0` holes), `requestToVisibleP95Ms`, and queue cancellation/prefetch counters.
- **`packages/render/src/terrain/queue.test.ts` & `packages/render/src/terrain/queue.browser.test.ts`:**
  - Dedicated tests (`pass.browser.test.ts` and `stream.test.ts` untouched) verifying priority math, `viewDot`, queue displacement, stale drop before upload, cache-pressure prefetch skipping, current-frame LRU protection, teleport/low-speed rejection, and `1,000 m/s` seam-crossing whip behavior.

## Verification

- `pnpm exec biome check` on all 7 modified/added code/test files: pass (`0` errors/warnings)
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/tool-bench typecheck`: pass
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/`: **8/8 files, 55/55 pass** (`src/terrain/queue.test.ts` **7/7 pass**, `stream.test.ts` **6/6 pass**, `select.test.ts` **9/9 pass**)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/terrain/queue.browser.test.ts src/terrain/pass.browser.test.ts`: **2/2 files, 18/18 pass in `5.94 s`** on headless Metal 3 (`queue.browser.test.ts` **1/1 `2105 ms`**, `pass.browser.test.ts` **17/17 `4748 ms`**, CPU `total=0.264 ms / terrainPass=0.240 ms`)
- `node tools/bench/gpu-checks/render-terrain.ts --headless --seconds=3` (`apple metal-3` headless, 1920x1080, low quality, not a full-clock performance figure):
  - `61.3 fps`, `gpu.terrain p50 2.223 ms / p95 2.722 ms`, `render.encode p50 0.266 ms / p95 1.575 ms`, 5-height check `0` missing (`2 m` err `0.004 m` .. `50 km` err `39.270 m`)
  - Fast `1,000 m/s` + `±90°` camera whips (`47` samples): **`Max missing draws (holes): 0`** (`max fallback: 177`), `p95 851.2 ms` (`mean 171.4 ms`), `uploaded +1047`, `cancelled +4`, `stale dropped +398`, `prefetch req +593`, **`prefetch hits +84`**, `Errors reported: none`.
