# Fix Soaring HUD `@media (forced-colors: active)` specificity (`pr-quality-guards`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/fix-soaring-hud-forced-colors`

## What Changed
- Updated `@media (forced-colors: active)` in `apps/web/src/soaring-hud/boot.ts` to match `:hover` and `:focus-visible` state specificity for `.aw-sh-unit-btn`, `.aw-sh-close`, `.aw-sh-reset`, `.aw-sh-copy`, `.aw-sh-pill`, and `.aw-sh-unit-btn[aria-pressed="true"]`, resolving the `pr-quality-guards` rule violation introduced after `#3148` merged alongside the new guard.

## Verification
- `node tools/check/src/cli.ts`: zero issues in `apps/web/src/soaring-hud/`
- `biome check apps/web/src/soaring-hud/`: PASS (0 issues)
- `tsc -p apps/web/tsconfig.json --noEmit`: PASS (0 errors)
- `@arcward/web` Node Vitest `src/soaring-hud/soaring-hud.test.ts`: PASS
