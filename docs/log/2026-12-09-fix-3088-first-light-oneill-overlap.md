# 2026-12-09 — Yield `?flags=first-light` cleanly below `.aw-oneill-pill` (`#3088`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-3088-first-light-oneill-overlap`
- **Issue:** `#3088`
- **Scope:** `apps/web/src/first-light/{boot,first-light.test,first-light.browser.test}.ts` + this log file

## Problem
During live Chrome Apple Metal 3 Wave 700 HUD audits (`/?flags=oneill-cylinder,oneill-mirror-glint,living-explore&t=0.42`, `1440×900 high`, the `O'Neill Habitat Lab` Preset Pack), `.aw-first-light` (`top: 64px; z-index: 23`) collided directly behind `.aw-oneill-pill` (`top: 64px; z-index: 24`) by **`412×36 px`**.

## Fix
- **`apps/web/src/first-light/boot.ts`**: exports `FIRST_LIGHT_CSS`, keeps standalone `.aw-first-light` at `top: 64px`, and adds `#5106`-clean top-center yield rules (`body:has(.aw-oneill-pill:not([hidden])) .aw-first-light { top: 108px; }`, plus responsive `@media (max-width: 640px)` narrow-screen yield `top: 144px` and `html.aw-clean .aw-first-light` hiding).
- **`apps/web/src/first-light/first-light.test.ts`** & **`first-light.browser.test.ts`**: pins standalone (`64px`), yielded (`108px` with `flRect.top >= pillRect.bottom` = `0 px` overlap at `1440×900`), hidden-restored (`64px`), Clean View hiding, and `stop()` cleanup in both Node and real Chromium.

## Verification
- `node tools/check/src/cli.ts`: PASS (16/16).
- `./node_modules/.bin/biome check apps/web/src/first-light/`: PASS (0 issues).
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: PASS (0 errors).
- `@arcward/web` Node Vitest (`first-light`, `flags`, `bundle-diet`): PASS.
- `@arcward/web` real Chromium (`src/first-light/first-light.browser.test.ts`): PASS.
- `./node_modules/.bin/vite build apps/web`: PASS.
