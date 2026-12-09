# 2026-12-09: Restore opaque WCAG pill styling and pooled `[hidden]` specificity on Signal Cairns (`#1254`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Issue:** `#1254` (`bug(ui/cairns): projected cairn markers and submit button lose opaque WCAG pill styling to .aw-ui button specificity`)
- **Branch:** `antigravity/fix-1254-cairn-marker-specificity`

## Root cause & Fix

- In `packages/ui/src/style.ts:137`, `.aw-ui button` (`(0, 1, 1)` specificity) sets `background: var(--aw-control-bg)` (`rgba(255, 255, 255, 0.1)`), `border-radius: var(--aw-control-radius)`, and padding, overriding `(0, 1, 0)` selectors inside `.aw-ui`.
- In `packages/ui/src/panels/cairns/panel.ts`, `.aw-cairn-marker` (`(0, 1, 0)`) and `.aw-cairn-submit` (`(0, 1, 0)`) lost to `.aw-ui button` (verified TDD red in Chromium: computed alpha `0.09 < 0.9`).
- Scoped `.aw-ui button.aw-cairn-marker`, `:hover:not(:disabled)`, `[hidden]` (`(0, 2, 2)` > `(0, 2, 1)` so hidden pooled markers stay `display: none` per `#1247`), `[data-kind="beacon"]`, `:focus-visible`, `.aw-cairn-kind-btn[aria-pressed="true"]`, and `.aw-cairn-submit` with `.aw-ui button.*` specificity, and hardened `.aw-cairn-markers-layer` `.aw-clean` rule with `display: none !important`.
- Added computed-style regression assertions in `packages/ui/src/panels/cairns/cairns.browser.test.ts`.

## Verification

- `pnpm exec biome check packages/ui/src/panels/cairns/panel.ts packages/ui/src/panels/cairns/cairns.browser.test.ts`: PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/ui typecheck`: PASS.
- `pnpm --filter @arcward/ui exec vitest run --project node`: `23/23` files (`108/108` tests) PASS.
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/cairns/cairns.browser.test.ts src/layout-overlap.browser.test.ts`: `2/2` files (`11/11` tests, `panelUpdate = 0.0073 ms`) PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
