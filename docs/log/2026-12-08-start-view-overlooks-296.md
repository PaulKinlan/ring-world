# 2026-12-08 — Start-view pruning & `?flags=next-overlook` (#296)

- **Agent:** Antigravity `gemini-pro-next` (`player-controller`)
- **Branch:** `antigravity/feat-296-start-view-overlooks` (off `origin/main` `ab5411c`)
- **Issue:** `Closes #296`

## What I did

Kept `apps/web/src/integration/start-view.ts` and `apps/web/src/integration/start-view.test.ts`
untouched so open PR `#480` has zero merge conflicts, and landed the `#296` pruning and
scenic overlook cycling improvements in strictly disjoint files (`1` edited, `3` new + log):

1. **[apps/web/src/integration/start-view-search.ts](../../apps/web/src/integration/start-view-search.ts):**
   - Split the exact 24 horizon probe distances into `VIEW_SAMPLES_COARSE_M = [5, 20, 90, 320, 1300, 4000]`
     followed by `VIEW_SAMPLES_FINE_M` (remaining 18 distances), and reordered `VIEW_SPREAD_RAD`
     center-first (`[0, -20°, +20°, -40°, +40°]`) with precomputed `(cos, sin)` unit vectors.
     The union of `(angle, distance)` pairs is identical, preserving bit-identical open-view
     selection.
   - Passed `OPEN_SCORE_LIMIT = 1` when screening with `probeHeight` so blocked directions
     prune immediately on their first elevated sample (`scoreOf(horizon > OPEN_RAD, nearness) > 1`,
     while every open candidate has `nearness <= sqrt(2) * deg ≈ 0.0247 < 1`). Pruned
     directions are stored in `deferredBlocked` and hydrated lazily (yielding once per entry
     inside generator `hydrateDeferredBlocked`) only when the rare blocked-view fallback fires.
   - Added `exceedsSlope()` early-out so the `+u` finite-difference height query is skipped when
     the `+s` slope already exceeds `MAX_GRADIENT` (`0.35`).
   - Added `isInnerOverlap(k, i, j)` (`k > 0 && |i| <= 2 && |j| <= 2`, since `CELLS = 8` and
     `SQUARE_GROWTH = 4`) so outer expanding squares skip the 25 exact duplicate grid
     coordinates already screened in square `k - 1`.
   - Emitted throttled `obs.event('boot.start-view.progress', { slices, busyMs, elapsedMs })`
     from `findStartPlaceOnMain` starting at slice 4 (every 4 slices after `slices > 3`),
     exporting `yieldToPage` for reuse by `overlooks/boot.ts`.
   - Added deterministic overlook collection (`collectOverlooksSteps`, `collectOverlooks`,
     `collectOverlooksForRing`, `DEFAULT_OVERLOOK_COUNT = 5`,
     `DEFAULT_OVERLOOK_SEPARATION_M = 2000`), enforcing minimum separation across the ring seam
     via `deltaPosS`, deduplicating opposite directions at the same grid spot even when
     `minSeparationM = 0`, returning `[]` for zero/non-finite counts, and falling back to the
     best verified dry spot only when no open overlook exists.
2. **[apps/web/src/overlooks/boot.ts](../../apps/web/src/overlooks/boot.ts):**
   - Pure exported `pickNextOverlookIndex()` skipping the player's current pose (`< minHopM`,
     default `50 m`, measured toroidally via `deltaPosS`) on round-robin hops.
   - Lazy `attachNextOverlook(app, opts?)` that mounts a high-contrast floating
     `Next overlook (G)` button and `G` keydown handler only after `app.started` resolves,
     runs time-sliced `collectOverlooksSteps` (`SLICE_MS = 4 ms`) on first click/keypress
     (zero startup penalty), ignores repeats, modifier combos, and editable targets, sends
     `setMode('walk')` + `teleport` at `target.pos.h + EYE_HEIGHT_M`, logs privacy-safe
     `obs.event('overlook.hop', { index, count, horizonDeg })`, resets button state if
     `app.spec` changes mid-search, and aborts/removes DOM & listeners cleanly on teardown.
3. **[apps/web/src/flags/next-overlook.ts](../../apps/web/src/flags/next-overlook.ts):**
   - Auto-discovered `?flags=next-overlook` `FeatureFlag` lazily importing
     `../overlooks/boot.ts` (separate `boot-CxTmZAAe.js` chunk: `3.08 kB` / `1.67 kB` gzip).
4. **[apps/web/src/integration/start-view-overlooks.test.ts](../../apps/web/src/integration/start-view-overlooks.test.ts):**
   - 12 Node tests covering center-first coarse-to-fine ordering, exact 3-probe early exit on
     a dead-ahead 90 m wall (`2 slope + 3 blocked + 120 open = 125`), `+u` slope skip,
     zero re-probing of the 25 overlapping inner cells on outer squares, equivalence between
     two-phase and direct `openStart`, throttled `boot.start-view.progress` telemetry, seam
     separation and dedup in `collectOverlooks`, boxed-in fallback, real `small`-ring run,
     `pickNextOverlookIndex`, and `attachNextOverlook` lazy click/`G`/editable-guard/dispose.

## Measurements & verification

- Dead-ahead wall at `90 m` (`start-view-overlooks.test.ts`): blocked `+s` direction prunes in
  exact **3 coarse probes** (`5, 20, 90 m`) instead of scanning off-axis `-40°`/`-20°` rays
  first.
- Outer square `k = 1` overlap: **25/289** duplicate grid cells skipped (each cell in
  `[-3000, 3000]` visited exactly once).
- `openStartForRing` on `amber-hollow` (baseline on `ab5411c` → run 1 / run 2 post-change on
  shared workstation CPU; carved `great` `heightAt` count unchanged at `128`):
  - `great`: `115.9 ms` → `94.9 ms` / `121.7 ms`
  - `orbital`: `59.0 ms` → `43.2 ms` / `48.3 ms`
  - `small`: `103.9 ms` → `66.8 ms` / `94.3 ms`
  - `tuned`: `32.7 ms` → `38.1 ms` / `30.4 ms`
  - `bishop`: `73.3 ms` → `37.2 ms` / `80.8 ms`
- `pnpm exec biome check apps/web/src/integration/start-view-search.ts apps/web/src/integration/start-view-overlooks.test.ts apps/web/src/overlooks/boot.ts apps/web/src/flags/next-overlook.ts` — PASS (`4` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/web typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/web build` — PASS (lazy `boot-CxTmZAAe.js` `3.08 kB` / `1.67 kB` gzip).
- `pnpm --filter @arcward/web exec vitest run src/integration/start-view.test.ts src/integration/start-view-overlooks.test.ts` — PASS (`2/2` files, `26/26` tests in `1.98 s`).
- `0` Mac GPU touched; `packages/core`, `start-view.ts`, and `start-view.test.ts` untouched.
