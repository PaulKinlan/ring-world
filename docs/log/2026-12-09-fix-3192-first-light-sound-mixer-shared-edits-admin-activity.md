# 2026-12-09 — Fix `#3192`: `first-light`, `sound-mixer`, `shared-edits`, and collector `admin-activity`/`admin-page` regressions

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/fix-3192-first-light-sound-mixer-shared-edits-admin-activity`
- **Issue:** Closes `#3192` (`#3107` `first-light`, `#3126` `sound-mixer`, `#3136` `shared-edits`, `#3137` `admin-activity` + `admin-page`)

## What Changed

1. **`apps/web/src/first-light/{boot,first-light.browser.test}.ts` (`#3107`):**
   - Updated `@media (forced-colors: active)` so `.aw-fl-dismiss`, `.aw-fl-dismiss:hover`, and `.aw-fl-dismiss:focus-visible` match `(0,2,0)` specificity with `ButtonFace` / `ButtonText`, added explicit `:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }`, and added Chromium CSSOM assertions.
2. **`apps/web/src/sound-mixer/{boot,model,sound-mixer.test,sound-mixer.browser.test}.ts` (`#3126`):**
   - Split `@media (forced-colors: active)` into non-button containers/badges/chips (including `[data-active]`, `[data-atmosphere]`, `[data-strip]`, `[data-muted]` -> `Canvas`/`CanvasText`) vs interactive `<button>` controls (`.aw-sm-pill`, `.aw-sm-btn`, `.aw-sm-preset-btn` + `(0,2,0)` `:hover`/`:focus-visible` -> `ButtonFace`/`ButtonText`), added `(0,3,0)` `[aria-pressed="true"]:hover` / `[aria-checked="true"]:hover` (`Highlight`/`HighlightText`), and added `:focus-visible` `Highlight` outline.
   - Added `ev.key === 'Escape'` support in `shouldCloseSoundMixerOnEscape` and `onRootKeyDown`, added `stopPropagation?.()` on capture-phase Escape, and guarded `pillBtn?.focus?.()` behind `!isCleanViewActive(doc)` in both Escape and Close button handlers.
   - Added `'badlands-hoodoos-v1'` (`Badlands Hoodoo Wind`) and `'glacial-lagoons-v1'` (`Glacial Lagoon & Icebergs`) to `GENERATOR_SOUNDSCAPE_PROFILES` (`20/20` live `@arcward/worldgen` generators with `#3183`-safe fallback test), and replaced legacy open-ring copy with neutral Arcward terminology (`Open Ring Temperate`, `Open Ring`).
3. **`apps/web/src/shared-edits/{boot,types,shared-edits.browser.test}.ts` (`#3136`):**
   - Upgraded `@media (forced-colors: active)` with `Canvas`/`CanvasText` containers, `(0,2,0)` `:hover`/`:focus-visible` `ButtonFace`/`ButtonText` buttons, `(0,3,0)` `[aria-pressed="true"]:hover` `Highlight`/`HighlightText`, `Field`/`FieldText` search input, `GrayText` placeholder, and `Highlight` `:focus-visible` outlines.
   - Added `ev.key === 'Escape'` to `shouldHandleSharedEditsEscape` and `onRootKeyDown`, and added `stopPropagation?.()` to both Escape close handlers.
4. **`apps/collector/src/routes/{admin-activity,admin-page,admin-activity.test,admin-page.test}.ts` (`#3137`):**
   - Fixed `buildActivityVisitUrl(ringKey)` and `admin-page.ts` activity Visit World links to emit canonical `/w/<ringKey>?flags=shared-edits` deep links.
   - Scanned payload `worldHints` via dedicated `scopeWhere`-filtered queries (independent of `?author=` and `?limit=`) so author filters and small feed limits never leak into global `generatorBreakdown` or `activeWorlds`.
   - Added `@media (forced-colors: active)` styling in `admin-page.ts` (`Canvas`/`CanvasText`, `ButtonFace`/`ButtonText`, `Highlight`/`HighlightText`, `Field`/`FieldText`, `GrayText`, `LinkText`, `:focus-visible` `Highlight` outline).
   - Replaced legacy open-ring/cylinder names with neutral Arcward labels (`Open Ring`, `deep-cylinder`) and added SQLite regression tests.

## Verification

- `pnpm exec biome check` (`18` files): **PASS** (`0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` & `pnpm --filter @arcward/collector exec tsc --noEmit`: **PASS** (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/first-light/first-light.test.ts src/sound-mixer/sound-mixer.test.ts src/shared-edits/shared-edits.test.ts src/shared-edits/shared-edits-hud.test.ts`: **PASS** (`4/4` files, `23/23` tests)
- `pnpm --filter @arcward/collector exec vitest run src/routes/admin-activity.test.ts src/routes/admin-page.test.ts`: **PASS** (`2/2` files, `13/13` tests)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/first-light/first-light.browser.test.ts src/sound-mixer/sound-mixer.browser.test.ts src/shared-edits/shared-edits.browser.test.ts`: **PASS** (`3/3` files, `3/3` tests in `1.36s`)
- `node tools/check/src/cli.ts`: **PASS** (`16/16` checks)
- `pnpm --filter @arcward/web build`: **PASS** (`1,863` modules)
