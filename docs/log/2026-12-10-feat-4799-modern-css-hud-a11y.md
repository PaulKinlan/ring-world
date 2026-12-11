# 2026-12-10: Modern CSS HUD & A11y progressive upgrades (`#4799` Slice 1)

Tool: Antigravity (`gemini-flash-next`). Refs `#4799` (`docs/design/38-chrome-capabilities.md`).

## Scope & changes

Added strictly progressive `@supports` / attribute enhancements across the HUD dock and `@arcward/ui` / `@arcward/web` panels while preserving full fallbacks for Safari/Firefox and keeping `@media (prefers-reduced-motion: reduce)` and `@media (forced-colors: active)` highest-priority:

- **CSS Anchor Positioning & `@starting-style` dock popovers (`apps/web/src/hud/launcher-dock.ts`):**
  - Gated behind `@supports (anchor-name: --a) and (position-anchor: --a) and (position-try-fallbacks: flip-inline)` under `@media (min-width: 761px) and (min-height: 561px)`: named `#aw-hud-dock` popover hosts (`--aw-dock-presence`, `--aw-dock-edits`, `--aw-dock-minimap`, `--aw-dock-mixer`) and anchored `.aw-live-presence__drawer`, `.aw-se-drawer`, `.aw-rm-card`, and `.aw-sm-panel` to `bottom: anchor(top); left: anchor(center);` with horizontal `@position-try --aw-dock-inline-start` / `--aw-dock-inline-end` fallbacks (never vertical `flip-block`).
  - Added `@media (prefers-reduced-motion: no-preference)` `@starting-style` entry transitions (`opacity: 0.01; translate: 0 6px;` -> `opacity: 1; translate: 0 0;`), `reading-flow: flex-visual`, `text-box: trim-both cap alphabetic` on docked pill triggers, and `:focus-visible { outline: 2px solid Highlight; }` inside `@media (forced-colors: active)`.
- **`<dialog closedby="any">`, `@starting-style`, `content-visibility: auto`, `reading-flow`, `text-box-trim` & `contrast-color()`:**
  - `apps/web/src/options-drawer/boot.ts`, `packages/ui/src/panels/options/panel.ts`, `packages/ui/src/panels/help/panel.ts`, `packages/ui/src/panels/universe-chart/panel.ts`: set `closedby="any"` on modal `<dialog>` elements (retaining explicit backdrop click & `cancel` listeners as universal fallbacks), added `@starting-style` dialog entry transitions, `content-visibility: auto` on list/grid sections and rows (`contain-intrinsic-size`), `reading-flow` (`grid-rows` / `flex-visual`) on wrapping toolbars/grids, `text-box: trim-both cap alphabetic` on compact pills/badges/kbd chips, and `@supports (color: contrast-color(red))` on opaque active controls prior to `@media (forced-colors: active)`.
  - `packages/ui/src/style.ts`: added `@starting-style` fade on toast/lock hints, `content-visibility: auto` on `.aw-errors li` and `.aw-bar-row`, `@supports (reading-flow: grid-rows)` for the mobile `.aw-ui` grid reordering, `@supports (reading-flow: flex-visual)` on `.aw-fly-chips`, and `text-box: trim-both cap alphabetic` on compact pills/badges.
  - `packages/ui/src/panels/ring-picker/panel.ts`: added `@supports (reading-flow: flex-visual)`, `text-box: trim-both cap alphabetic`, and `contrast-color(#ffc872)` on active habitat pills prior to `@media (forced-colors: active)`.
- **Tests:**
  - Added `apps/web/src/hud/launcher-dock.test.ts` (CSS progressive guards + ref-counted dock adopt/teardown).
  - Updated `packages/ui/src/style.test.ts`, `packages/ui/src/panels/{options,help,ring-picker}/panel.test.ts`, `packages/ui/src/panels/universe-chart/universe-chart.test.ts`, `apps/web/src/options-drawer/options-drawer.test.ts`, `apps/web/src/skeleton/hud-layering.browser.test.ts`, `packages/ui/src/panels/{help,options}/panel.browser.test.ts`, and `packages/ui/src/panels/universe-chart/universe-chart.browser.test.ts`.

## Verification (off-GPU, pre-Chromium slot)

- `node --experimental-strip-types tools/check/src/cli.ts`: `19/19` repo checks passed (incl. `ui-hygiene`, `hud-z-ladder`, `pr-quality-guards`, `ip-hygiene`).
- `@arcward/ui` Node tests (`vitest run --project node`): `66/66` files (`326/326` tests) passed (`3.02s`).
- `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none` passed on committed HEAD (`0` cached `@arcward/web:test:node` `279/279` files / `1,569/1,569` tests before fast-forward merge; re-verified on committed SHA below before `[chromium-slot]`).
