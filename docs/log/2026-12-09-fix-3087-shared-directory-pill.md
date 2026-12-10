# 2026-12-09 — Fix `#3087`: Top-Center Yield Rules for `.aw-sd-host` Beneath `.aw-oneill-pill` & `.aw-first-light`

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/fix-3087-shared-directory-pill`
- **Issue:** Closes `#3087`

## Root Cause

`apps/web/src/shared-directory/boot.ts` anchored `.aw-sd-host` (wrapping `.aw-sd-pill`) at `top: 60px; left: 50%; transform: translateX(-50%);` without yielding when `.aw-oneill-pill` (`top: 64px..100px`) or `.aw-first-light` (`top: 64px..102px`) was visible, burying `.aw-sd-pill` (`198×32 px` overlap) on `/?flags=oneill-cylinder,shared-directory` and in the AI Explorers & Shared Preset Pack.

## Changes

Strictly inside `apps/web/src/shared-directory/**` (zero edits to `packages/core`, `packages/ui`, `apps/web/src/flags/`, or other HUD modules):

1. **[`apps/web/src/shared-directory/boot.ts`](../../apps/web/src/shared-directory/boot.ts):**
   - Added `#5106`-clean `:has()` top-center yield rules (zero `!important`, zero `.aw-ui[hidden]`):
     - `body:has(.aw-oneill-pill:not([hidden])) .aw-sd-host, body:has(.aw-first-light:not([hidden])) .aw-sd-host { top: 108px; }`
     - `body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .aw-sd-host { top: 152px; }`
   - Added `.aw-clean .aw-sd-host` alongside `html.aw-clean` / `body:has(.aw-ui.aw-clean)` so Clean View always hides the pill.
2. **[`apps/web/src/shared-directory/shared-directory.test.ts`](../../apps/web/src/shared-directory/shared-directory.test.ts)** & **[`apps/web/src/shared-directory/shared-directory.browser.test.ts`](../../apps/web/src/shared-directory/shared-directory.browser.test.ts):**
   - Added Node CSS regression test locking `60px`, `108px`, `152px`, and zero `!important`.
   - Added Chromium bounding-box zero-overlap test covering standalone (`60px`), `.aw-oneill-pill` (`108px`), `[hidden]` restore (`60px`), `.aw-first-light` (`108px`), both visible simultaneously (`152px`), and removal restore (`60px`).

## Verification

- `node tools/check/src/cli.ts`: **16/16 PASS**
- `biome check apps/web/src/shared-directory/`: **4 files, 0 errors, 0 warnings**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `vitest run --root apps/web --project node src/shared-directory/shared-directory.test.ts src/skeleton/bundle-diet.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts`: **4/4 files, PASS**
- `vite build apps/web`: **PASS**
