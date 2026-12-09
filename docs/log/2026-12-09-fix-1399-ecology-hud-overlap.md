# 2026-12-09 — Fix `#1399`: `?flags=ecology` HUD Pill Overlap with Bottom-Left `TIME` Panel

**Agent / model:** `visual-qa` (`[antigravity gemini-4-neon]`)

## What happened
During live Chrome Apple Metal 3 visual QA of `/r/kulnon-berosrus/ba-bil?flags=ecology` (`1440×900 high`), the `.aw-eco-pill` readout (`apps/web/src/ecology/boot.ts`) rendered directly on top of the bottom-left `TIME` panel (`Pause`, `Dawn`, `Dusk`, `Speed`, `Time of day`) because `.aw-eco-pill` hardcoded `position: fixed; left: 16px; bottom: 64px; z-index: 25` on `document.body`.

## Changes made
- `apps/web/src/ecology/boot.ts`:
  - Mount `.aw-eco-pill` inside `.aw-area.aw-bottom-left` when present, and re-parent it into `.aw-area.aw-bottom-left` once `app.started` resolves if `attachEcologyHud` ran before the UI shell finished mounting (preserving the `document.body` `position: fixed` fallback when `.aw-area.aw-bottom-left` is absent in standalone tests).
  - Add `.aw-area .aw-eco-pill { position: static; left: auto; bottom: auto; z-index: auto; width: 100%; max-width: none; box-sizing: border-box; flex: 0 0 auto; }` so it stacks cleanly in the bottom-left flex column with zero overlap and participates in Clean View (`H`) and `#1280`'s `1280×720` scroll cap.
  - Scope `.aw-ui button.aw-eco-btn`, `:hover:not(:disabled)`, and `:focus-visible` alongside `.aw-eco-btn` so base `.aw-ui button` rules never override ecology action button styling inside `.aw-ui`.
- `apps/web/src/ecology/boot.browser.test.ts`:
  - Added Chromium browser regression tests verifying `.aw-area.aw-bottom-left` mounting, `position: static`, zero bounding-box overlap with `[data-panel="time"]`, Clean View hiding, and deferred re-parenting once `app.started` resolves.

## Verification
- `node tools/check/src/cli.ts`
- `tsc -p apps/web/tsconfig.json --noEmit` & `biome check apps/web/src/ecology`
- `vitest run --root apps/web --project node src/ecology/boot.test.ts`
- `vitest run --root apps/web --project chromium-isolated src/ecology/boot.browser.test.ts`
