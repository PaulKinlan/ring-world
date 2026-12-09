# 2026-12-09: Restore composer button specificity over `.aw-ui button` in `world-markings` (`#1264`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Issue:** `#1264` (`bug(ui/world-markings): composer stamp, pigment, roll, and Stamp button lose dark/pressed styling to .aw-ui button specificity`)
- **Branch:** `antigravity/fix-1264-world-markings-specificity`

## Root cause & Fix

- In `packages/ui/src/style.ts:137-159`, `.aw-ui button` (`(0, 1, 1)`) and `.aw-ui button[aria-pressed="true"]` (`(0, 2, 1)`) overrode `world-markings`'s `(0, 1, 0)` and `(0, 2, 0)` button selectors, causing `.aw-markings-stamp-btn`, `.aw-markings-pigment-btn`, `.aw-markings-roll-btn`, `.aw-markings-btn-primary`, and `.aw-markings-btn-secondary` to fall back to generic `rgba(255, 255, 255, 0.09)` / `--aw-accent-bg` instead of `#141a28`, `#2b261d`, and `#362a16` (verified TDD red in Chromium).
- Scoped `.aw-ui button.aw-markings-{stamp-btn,pigment-btn,roll-btn,btn-primary,btn-secondary}` (including `:hover:not(:disabled)`, `[aria-pressed="true"]`, `:disabled`, and `@media (forced-colors: active)`) in `packages/ui/src/panels/world-markings/panel.ts`.
- Added computed-background regression assertions across unselected, pressed, pigment, and Stamp primary buttons in `packages/ui/src/panels/world-markings/markings.browser.test.ts`.

## Verification

- `pnpm exec biome check packages/ui/src/panels/world-markings/panel.ts packages/ui/src/panels/world-markings/markings.browser.test.ts`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/ui typecheck`: PASS.
- `pnpm --filter @arcward/ui exec vitest run --project node`: `23/23` files (`108/108` tests) PASS.
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/world-markings/markings.browser.test.ts src/layout-overlap.browser.test.ts`: `2/2` files (`6/6` tests, `panelUpdate = 0.0008 ms`) PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
