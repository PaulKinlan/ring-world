# Log: Flag Hub v4 — Mobile 390×844 Clamp, Prototype-Key Safety & 26+ Generator Copy

- **Date:** 2026-12-10
- **Author:** antigravity previous model (`testkit-fix`)
- **Branch:** `antigravity/feat-flag-hub-v4-mobile-safety`
- **Scope (`owns`):** `apps/web/src/flag-hub/{presets.ts,search.ts,catalog.test.ts,flag-hub-v2.browser.test.ts}`

## What Changed
1. **Prototype-key safety & refreshed `26+` live generator copy (`apps/web/src/flag-hub/presets.ts`):**
   - Exported `Object.hasOwn`-safe `hasCuratedFlagHubDescription(flagId)` and used it inside `buildWebEntries` instead of bare `ENTRY_DESCRIPTION_OVERRIDES[id]` property indexing, preventing prototype keys (`toString`, `constructor`, `__proto__`) from leaking `Object.prototype` functions into entry descriptions.
   - Updated stale `18-generator` / `20+` / `24+` copy across `EXPERIENCE_BUNDLE_PRESETS`, `ENTRY_DESCRIPTION_OVERRIDES`, and `EXTRA_WEB_CONTROLS` to reflect the live `26+` worldgen catalog.
2. **Mobile `390×844` dialog/search clamp, 5-selector Clean View & `max-height` guards (`apps/web/src/flag-hub/search.ts`):**
   - Added `box-sizing: border-box` and `min-width: 0` on `.aw-flaghub-search`, `.aw-flaghub-search-input`, and `.aw-flaghub-search-empty`.
   - Added `.aw-ui.aw-clean dialog.aw-flaghub-dialog` so all 5 Clean View selectors hide the modal (zero `!important`).
   - Added `@media (max-width: 600px)` clamp on `dialog.aw-flaghub-dialog` (`width: calc(100vw - 24px); max-width: calc(100vw - 24px); padding: 12px;`), full-width `.aw-flaghub-search-input`, and `min-height: 36px` touch targets on `.aw-flaghub-search-clear` and `.aw-flaghub-copy-url`, plus `:where(body:has(...))` `max-height` yields for `.aw-live-presence`, `.aw-p-tool-dock`, `.aw-toast.aw-show`, and `.aw-p-audio-captions` (keeping `@media (forced-colors: active)` last with zero hex/rgba literals).
3. **Tests (`catalog.test.ts`, `flag-hub-v2.browser.test.ts`):**
   - Pinned `hasCuratedFlagHubDescription` prototype safety, `buildWebEntries` with `'toString'`/`'constructor'`, `26+` generator copy, and CSS invariants in Node unit tests.
   - Added real Chromium `390×844` mobile layout checks confirming `dialog.aw-flaghub-dialog`, `.aw-flaghub-search`, `.aw-flaghub-search-input`, and `>= 36px` touch buttons stay strictly on-screen (`0 px` horizontal/vertical overflow) alongside `.aw-p-tool-dock` and `.aw-toast.aw-show`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/flag-hub/`: **PASS**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/flag-hub/` + `src/skeleton/bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/flag-hub/flag-hub-v2.browser.test.ts`): **PASS**
- `pnpm --filter @arcward/web build`: **PASS**
