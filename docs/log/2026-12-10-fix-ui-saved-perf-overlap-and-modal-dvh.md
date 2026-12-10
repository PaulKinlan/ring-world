# 2026-12-10: Fix Saved Vistas -> Performance/Privacy right-rail overlap & Help/Options modal dialog landscape truncation

**Tool / Model:** Antigravity (`gemini-4-neon`, `visual-qa`)
**Branch:** `antigravity/fix-ui-saved-perf-overlap-and-modal-dvh`

## Bugs caught live on real Chrome Apple Metal 3 (`origin/main@01afb014`)

1. **Right-rail overlap when opening `Saved Vistas` drawer (`packages/ui/src/style.ts`):**
   - Opening the `Saved` vistas drawer inside `.aw-p-share` at top-right expands `.aw-p-share` by `~155–230 px`, pushing `? Help`, `⚙ Options`, `Tools / Dig Draw Build`, and `.aw-p-perf-hud` downward so `PERFORMANCE` overlaps the bottom-right `PRIVACY` card (`.aw-p-telemetry-notice`) at `1440×900`.
   - Fixed by adding `--aw-rh-saved` (`0px` -> `155px` when `.aw-bm-drawer:not([hidden])` opens -> `230px` when 2+ `.aw-bm-item` rows exist) and subtracting `var(--aw-rh-saved)` from `.aw-panel.aw-p-perf-hud`'s `max-height`.
2. **Top-layer modal `<dialog>` collapse in `844×390` landscape phone mode (`packages/ui/src/panels/{help,options}/panel.ts`):**
   - Same root cause as `#4367` (`mobile-menu`): both `dialog.aw-help-dialog` and `dialog.aw-opt-dialog` open via `showModal()` in the top layer (`max-height: calc(100dvh - 36px)`), yet carried six desktop-drawer `max-height: calc(100dvh - 196..328px)` rules that crushed them to `~62 px` tall on `844×390` landscape phones whenever captions, toasts, and banners were active.
   - Removed those six misplaced rules from `HELP_CSS` and `OPTIONS_CSS`, updated unit invariants, and added real Chromium regression tests in `help/panel.browser.test.ts`, `options/panel.browser.test.ts`, and `layout-overlap.browser.test.ts`.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/style.ts packages/ui/src/layout-overlap.browser.test.ts packages/ui/src/panels/help/ packages/ui/src/panels/options/`
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`
- `node tools/check/src/cli.ts`
- FULL `@arcward/ui` Node Vitest (`--root packages/ui --project node`)
- Real Chromium Vitest (`--root packages/ui --project chromium-isolated src/layout-overlap.browser.test.ts src/panels/help/panel.browser.test.ts src/panels/options/panel.browser.test.ts src/a11y.browser.test.ts`)
- `./node_modules/.bin/vite build apps/web`
