# 2026-12-09 — `feat(web/fauna)`: Live Creature Field Guide / Bestiary HUD Bridge (`#1828`)

- **Agent:** `[antigravity gemini-flash-next]` (`@player-controller`)
- **Branch:** `antigravity/feat-web-fauna-guide-bridge`
- **Issue:** `#1828` (integrating `#1636` `ui-fauna-guide` into `?flags=fauna`)

## Summary

Connected `@arcward/ui`'s dormant Creature Field Guide / Bestiary HUD (`FAUNA_GUIDE_EVENT`, `FAUNA_GUIDE_ACTION_EVENT`, `FAUNA_GUIDE_READY_EVENT`) to the lazy `?flags=fauna` coordinator (`apps/web/src/fauna/`), with zero edits to `packages/core`, `packages/ui/**`, `packages/sim/**`, `apps/web/src/workers/render.ts`, or `pnpm-lock.yaml`.

## Changes

- **`apps/web/src/fauna/guide.ts`**:
  - Added `createFaunaGuideBridge` and `shouldIgnoreFaunaGuideHotkey`:
    - Builds deterministic per-catalog metadata once per ring (`featureName('fauna', sp.nameSeed)`, lineage clade + surface label, `TreeOfLife` ecological diet mapping, circadian cycle, cruise speed, and habitat hint) and tracks per-tick creature/herd/scatter state using pre-allocated typed scratch arrays (`0` steady-state allocations on unchanged ticks).
    - Records visual sightings (`<= FAUNA_DISCOVER_RADIUS_M = 200 m`) cleanly isolated per `ringKey` in bounded storage (`arcward.fauna.sightings.v1`, max `32` rings, corrupt JSON fails closed).
    - Handles `FAUNA_GUIDE_READY_EVENT` late-panel hydration and `FAUNA_GUIDE_ACTION_EVENT` (`select-species`, `track-herd` spinward/rimward range finder via `deltaPosS`, and `quiet-observe` calm-approach toggle).
    - Adds `Shift+K` (`FAUNA_GUIDE_TOGGLE_KEY = 'KeyK'`) dialog toggle guarded via `keyboard-guards.ts` (`isEditableKeyTarget`), Clean View (`.aw-clean`), modifiers/repeat, and unrelated modal `<dialog open>` dialogs while permitting `Shift+K` to toggle `dialog.aw-fguide-dialog`. Emits `openDialog` only on explicit toggles so user closes via Escape/Close button stick across background updates.
    - Clean `stop()` removes listeners and emits `{ active: false, visible: false, openDialog: false, species: [] }` to re-hide the panel.
- **`apps/web/src/fauna/boot.ts`**:
  - Wired `createFaunaGuideBridge` into `attachFaunaExperience`, syncing every tick, propagating `quietObserve` (reducing `triggerScatter` radius during calm approach), resetting guide state on `onRingChange`, and tearing down cleanly in `stop()`.
- **`apps/web/src/fauna/guide.test.ts`** & **`apps/web/src/fauna/boot.test.ts`**:
  - Added tests for `Shift+K` hotkey guards, species discovery & per-ring sighting persistence isolation, `track-herd` & `quiet-observe` actions, `FAUNA_GUIDE_READY_EVENT` hydration, DOM close preservation, teardown, and Rule-9 `measureBudget` (`steady sync = 0.0202 ms` vs `0.10 ms` real budget; `stepNow = 0.3705 ms` vs `0.50 ms` real budget).

## Verification

- `pnpm exec biome check apps/web/src/fauna/ docs/log/2026-12-09-web-fauna-guide-bridge.md`: PASS (`0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/fauna/ src/flags/fauna.test.ts`: **3/3 files, 8/8 tests PASS (`2.43 s`, `steady sync = 0.0202 ms`, `stepNow = 0.3705 ms`)**
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **2/2 PASS (`1.049 s`, `331` files)**
- `pnpm --filter @arcward/web run build`: PASS (`743` modules, `667 ms`)
