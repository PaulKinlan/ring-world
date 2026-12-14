# Fix `#arcward-ui` Options pill intercepting clicks on `.aw-opt-trigger` (#6030)

- **Date:** 2026-12-14
- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Issue:** `#6030`
- **Branch:** `antigravity/fix-6030-options-pill-pointer-intercept`

## 1. Cause

When `?flags=options-drawer` booted alongside `@arcward/ui` (`#arcward-ui`, mounted by `ui-onboarding-and-privacy`):

1. `@arcward/ui` (`packages/ui/src/panels/options/panel.ts`) mounts `<section class="aw-panel aw-p-options">` containing `<button class="aw-opt-trigger"><span>⚙</span><span>Options</span></button>` inside `#arcward-ui` (stacked at `z-index: 30` via `apps/web/src/hud/z-ladder.ts`).
2. `apps/web/src/options-drawer/boot.ts` mounts `<button class="aw-opt-trigger" aria-controls="aw-options-drawer-dialog">Options</button>` directly on `document.body` (resting at `z-index: 15`), and `apps/web/src/options-drawer/styles.ts` matched all `.aw-opt-trigger` elements unscoped.
3. Because both buttons shared `.aw-opt-trigger`, `OPTIONS_DRAWER_CSS` fixed-positioned `#arcward-ui`'s `<span>Options</span>` button (`z-index: 30`) directly on top of `button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]` (`z-index: 15`) on both desktop (`left: calc(50% + 172px)`) and mobile (`right: 14px; bottom: 56px`), intercepting pointer clicks and showing duplicate Options pills.

## 2. Fix

Strictly scoped to `apps/web/src/options-drawer/**` + log (`styles.ts` `568` LOC `<= 600`; `boot.ts` `1770` LOC `<= 1951`):

- **`apps/web/src/options-drawer/styles.ts`:**
  - Scoped `.aw-opt-trigger` layout/visual rules using zero-specificity `:where(:not(#arcward-ui *))` so `#aw-hud-dock > *` `(1, 0, 0)` specificity is preserved (`launcher-dock.ts`, `hud-layering.browser.test.ts`), while `@arcward/ui`'s trigger inside `#arcward-ui` is never repositioned.
  - Added defensive CSS suppression (`html:has(button.aw-opt-trigger[aria-controls="aw-options-drawer-dialog"]) #arcward-ui .aw-panel.aw-p-options { display: none; pointer-events: none; }` and `--aw-rh-options: 0px`) while `options-drawer` is mounted.
- **`apps/web/src/options-drawer/boot.ts`:**
  - Added `suppressSkeletonOptionsPills(doc, win)` when mounting `trigger` on `document.body`, setting `hidden = true` and `data-aw-suppressed-by="options-drawer"` on any `#arcward-ui .aw-panel.aw-p-options` (including late-mounted `#arcward-ui` via `MutationObserver` on `body`/`#arcward-ui`), so `@arcward/ui`'s `--aw-rh-options` and sibling `:has(.aw-p-options:not([hidden]))` offsets adjust automatically, and restoring prior `[hidden]` state on `stop()`.
- **Regression tests:**
  - Node unit test in `apps/web/src/options-drawer/options-drawer.test.ts` verifying CSS scoping/suppression selectors and DOM `[hidden]` suppress/restore lifecycle.
  - Chromium hit-test regression in `apps/web/src/options-drawer/options-drawer.browser.test.ts` (deferred to `[chromium-slot]`) mounting real `mountUi` inside `#arcward-ui` + `ensureHudLadderStyle` alongside `attachOptionsDrawer` at `1280x800` and `390x844` plus late `#arcward-ui` mount (`elementFromPoint` hits `drawerTrigger` cleanly).

## 3. Off-GPU Checks (Pending `[chromium-slot]` for Browser Run)

- `biome check` across the 4 touched files: `0` issues.
- `@arcward/web` `typecheck`: `0` errors (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `@arcward/web` `vitest run --project node` on `options-drawer.test.ts` (`11/11`) and `living-ring-guidance.test.ts` (`3/3`): `14/14` passed (`1.63 s`).
- Strict off-GPU `pnpm check --strict --browser=none` run recorded on PR comment.
