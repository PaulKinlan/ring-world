# 2026-12-16 — Forced-Colors Semantic Button Tokens (`#6815`)

- **Issue:** `#6815` (`Refs #5374`)
- **Role:** `[antigravity worker]`
- **Branch:** `antigravity/a11y-forced-colors-buttons-6815`
- **Summary:** Emptied `LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST = {}` in `tools/check/src/pr-quality-guards.ts` (`31 -> 0` legacy entries; 19 files were already clean in earlier PRs, and the remaining 12 flagged button/pill/chip rules were separated onto semantic `ButtonFace` / `ButtonText` tokens while preserving `Canvas` / `CanvasText` for panels, cards, badges, and SVG frames).

## Files Updated

1. `apps/web/src/boost-router/ui.ts`: split `.aw-br-btn` (`ButtonFace` / `ButtonText`, `[aria-pressed='true']` `Highlight` / `HighlightText`) from `.aw-br-regime, .aw-br-svg` (`Canvas` / `CanvasText`).
2. `apps/web/src/craft-ghost/boot.ts`: updated `.aw-cg-pill` inside `@media (forced-colors: active)` to `ButtonFace` / `ButtonText` / `ButtonText`.
3. `apps/web/src/fallback/boot.ts`: split `.aw-preview-btn` (`ButtonFace` / `ButtonText`, `[aria-pressed="true"]` `Highlight` / `HighlightText`) from `.aw-preview-badge, .aw-preview-dock`.
4. `apps/web/src/flight-deck/ui.ts`: split `.aw-fd-close, .aw-fd-profile-btn` (`ButtonFace` / `ButtonText`, `[aria-pressed='true']` `Highlight` / `HighlightText`) from `.aw-flight-deck, .aw-fd-card, ...`.
5. `apps/web/src/flight-trials/ui.ts`: split `.aw-trials-chip` (`ButtonFace` / `ButtonText`) from `.aw-trials-drawer`.
6. `apps/web/src/live-presence/boot.ts`: split `.aw-live-presence__activity-chip` (`ButtonFace` / `ButtonText`) from drawer/row/badge rules.
7. `apps/web/src/oneill-cylinder/boot.ts`: split `.aw-oneill-pill` (`ButtonFace` / `ButtonText`) from popover/stat/badge rules.
8. `apps/web/src/rim-scanner/ui.ts`: split `.aw-rs-btn` (`ButtonFace` / `ButtonText`, `[aria-pressed='true']` `Highlight` / `HighlightText`) from `.aw-rs-crest, .aw-rs-svg`.
9. `apps/web/src/sound-mixer/boot.ts`: split `.aw-sm-chip*`, `.aw-sm-atmo-pill*`, `.aw-sm-strip-pill*`, `.aw-sm-layer-chip*` (`ButtonFace` / `ButtonText`) from `.aw-sm-panel, .aw-sm-badge, .aw-sm-soundscape`.
10. `apps/web/src/spin-horizon/ui.ts`: split `.aw-sh-btn` (`ButtonFace` / `ButtonText`, `[aria-pressed='true']` `Highlight` / `HighlightText`) from `.aw-sh-badge, .aw-sh-svg`.
11. `packages/ui/src/panels/audio-captions/panel.ts`: updated `.aw-cap-pill` background/color to `ButtonFace` / `ButtonText`.
12. `packages/ui/src/panels/transit-ride/panel.ts`: split `.aw-transit-flicker-pill` (`ButtonFace` / `ButtonText`) from `.aw-transit-gbadge*`.
13. `tools/check/src/pr-quality-guards.ts`: emptied `LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST = {}` (keeping `checkForcedColorsButtons` active with 0 exceptions).

## Stage-1 Verification (Off-GPU, Zero Chromium)

- `checkForcedColorsButtons`, `checkForcedColorsStates`, `checkMaxSourceLoc`, `checkPrQualityGuards`: `0` errors across the entire repository with `LEGACY_FORCED_COLORS_BUTTON_ALLOWLIST = {}`.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: passed on `75b8c5229` in `40 s` (`repo checks` all 24 checks in `3.2 s`; `10/10` affected Turbo tasks in `36.2 s`: `@arcward/tool-check` `32/32` files / `234/234` tests, `@arcward/ui` `73/73` files / `373/373` tests, `@arcward/web` `479/479` files / `2,920/2,920` tests, lint + typecheck + build + `bundle-budget: passed`).
- Browser tests (`@arcward/ui:test:browser` and `@arcward/web:test:browser` under `[chromium-slot]`, without `ARCWARD_BROWSER_WORKERS=2`) deferred to Stage-2.
