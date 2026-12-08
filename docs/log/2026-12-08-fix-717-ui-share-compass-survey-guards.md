# 2026-12-08 — Post-dispose clipboard/hotkey guards & compass/bookmark/pin bounds (#717)

- **Tool / Model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/fix-717-ui-share-compass-survey-guards`
- **Issue:** `Closes #717` (`found,bug,size-S`)

## What changed

Fixed verified lifecycle, modal-hotkey, infinite-loop, and non-finite bounds bugs across untouched `@arcward/ui` panels (`0` overlap with `PR #695` or `PR #699`):

1. `packages/ui/src/panels/share/panel.ts` & `panel.browser.test.ts`:
   - Added `destroyed` flag set in `destroy()` and checked both before and after `await (api.copyText ? ... : navigator.clipboard.writeText(...))` in `copyExport()` and the Share button click listener, preventing post-dispose `toast()` calls and detached DOM mutations / focus steals.
   - Guarded global `KeyB` in `onKeyDown` when a modal `<dialog open>` or clean view (`.aw-ui.aw-clean`) is active.
2. `packages/ui/src/panels/share/bookmarks.ts` & `bookmarks.test.ts`:
   - Guarded non-finite `now` in `createBookmark` (`savedAt` / `id`), non-finite `max` in `upsertBookmark(..., max)` (previously fell through `max <= 0` into `.slice(0, NaN)` clearing all bookmarks), and invalid `origin` in `formatBookmarksMarkdown` / `formatBookmarksJson` via `safeBookmarkUrl`.
3. `packages/ui/src/panels/compass/format.ts` & `format.test.ts`:
   - Guarded `buildCompassTicks(stepDeg)` against non-finite / non-positive `stepDeg` (preventing infinite `for (raw = -180; raw <= 540; raw += stepDeg)` loops) and defaulted non-finite `pxPerDeg` / `viewWidthPx` in `compassTapeOffsetPx`.
4. `packages/ui/src/panels/survey-readout/panel.ts`, `theodolite.ts`, `panel.browser.test.ts`, & `theodolite.test.ts`:
   - Tracked `destroyed` across async `copyBtn` clipboard writes so post-dispose continuations never call `toast(...)` or focus `copyField`, and guarded `KeyM` while a modal `<dialog open>` or `.aw-ui.aw-clean` is active.
   - Guarded `pushSurveyPin(..., max)` against non-finite `max` (`NaN` previously bypassed `max <= 0`).

## Verification

- `pnpm exec biome check packages/ui/src/panels/compass/ packages/ui/src/panels/share/ packages/ui/src/panels/survey-readout/`: **14 files, 0 errors, 0 warnings**
- `pnpm --filter @arcward/ui typecheck`: **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project node`: **13/13 files, 57/57 tests PASS (`241 ms`)**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web build`: **PASS (`399 ms`)**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/compass/panel.browser.test.ts src/panels/share/panel.browser.test.ts src/panels/survey-readout/panel.browser.test.ts src/a11y.browser.test.ts src/mount.browser.test.ts src/mount-lifecycle.browser.test.ts`: **6/6 files, 35/35 tests PASS (`4.40 s`)**
  - `ui: 0.134 ms per update pass, 0.0089 ms per frame`, `ui panel share: 0.0002 ms/frame`, `compass: 0.0001 ms/frame`, `survey-readout: 0.0001 ms/frame`
