# 2026-12-11 — Progressive `closedby="any"`, `@starting-style`, and list `content-visibility: auto` across modal UI dialogs (`#4799`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Issue:** [#4799](https://github.com/PaulKinlan/ring-world/issues/4799) (`Refs #4799`, Pass 2 following `#4810` / `#4814`)
- **Branch:** `antigravity/feat-4799-dialog-content-visibility-polish`

## What changed

- **Shared internal progressive CSS builder ([`packages/ui/src/dialog-motion.ts`](../../packages/ui/src/dialog-motion.ts), [`packages/ui/src/dialog-motion.test.ts`](../../packages/ui/src/dialog-motion.test.ts)):**
  - Added `dialogEntryMotionCss()`, `contentVisibilityCss()`, and `progressiveDialogCss()` generating `@media (prefers-reduced-motion: no-preference)` fade (`0.01 -> 1`) + center-anchored `scale` (`0.985 -> 1`) `@starting-style` modal dialog entry transitions alongside `@supports (content-visibility: auto)` rules. (Center-anchored `scale` preserves viewport bounds for full-height `margin: auto` modals at `200%` scale where downward `translate` pushed `dialog.aw-gear-dialog` past `window.innerHeight` during the entry frame.) Zero `!important`, zero `.aw-ui[hidden]`, zero `innerHTML`.
- **Upgraded all 15 remaining modal `<dialog>` panels in `@arcward/ui` (`packages/ui/src/panels/`):**
  - Added `closedby="any"` on every modal `<dialog>`: `a11y-settings`, `artifacts`, `cairns`, `echo-stones`, `fauna-guide`, `field-journal`, `flag-hub`, `gear`, `inventory`, `mobile-menu` (`aw-sheet`), `script-decoder`, `tool-dock`, `transit-ride`, `world-lab`, `world-markings`.
  - Synced native `'close'` listeners alongside existing `'cancel'` handlers on the 8 panels that previously omitted `'close'` (`a11y-settings`, `cairns`, `field-journal`, `inventory`, `script-decoder`, `tool-dock`, `transit-ride`, `world-markings`) so light-dismiss restores focus and `aria-expanded` cleanly.
  - Added `@starting-style` entry transitions (`dialogEntryMotionCss`) + `scale: none;` inside `@media (prefers-reduced-motion: reduce)` across all 14 standard modal `<dialog>` stylesheets (`mobile-menu` keeps `PHONE_CSS`'s existing `@keyframes aw-sheet-in`).
  - Added `@supports (content-visibility: auto)` with calibrated `contain-intrinsic-size: auto <h>px;` on scrollable card/row lists across `flag-hub` (`.aw-flaghub-chip`, `.aw-flaghub-ctrl`, `a.aw-flaghub-wb`, `.aw-flaghub-preset`), `fauna-guide`, `field-journal`, `inventory`, `gear`, `script-decoder`, `transit-ride`, `world-lab`, `tool-dock`, `a11y-settings`, `echo-stones`, and `world-markings`.
- **Upgraded standalone modal drawers in `@arcward/web`:**
  - [`apps/web/src/expedition-journal/boot.ts`](../../apps/web/src/expedition-journal/boot.ts): `closedby="any"`, `@starting-style` fade/scale transitions, `scale: none` reduced-motion guard, and `content-visibility: auto` on `.aw-ej-entry-item` (`86px`) and `.aw-ej-milestone` (`52px`).
  - [`apps/web/src/field-guide/boot.ts`](../../apps/web/src/field-guide/boot.ts): `closedby="any"`, `@starting-style` fade/scale transitions, `scale: none` reduced-motion guard, and `content-visibility: auto` on `.aw-fg-card` (`96px`) and `.aw-fg-ms` (`54px`).
- **Tests updated:** [`packages/ui/src/dialog-motion.test.ts`](../../packages/ui/src/dialog-motion.test.ts), [`packages/ui/src/panels/flag-hub/flag-hub.test.ts`](../../packages/ui/src/panels/flag-hub/flag-hub.test.ts), [`packages/ui/src/panels/flag-hub/flag-hub.browser.test.ts`](../../packages/ui/src/panels/flag-hub/flag-hub.browser.test.ts), [`packages/ui/src/panels/world-lab/panel.test.ts`](../../packages/ui/src/panels/world-lab/panel.test.ts), [`apps/web/src/field-guide/field-guide.test.ts`](../../apps/web/src/field-guide/field-guide.test.ts), [`apps/web/src/field-guide/field-guide.browser.test.ts`](../../apps/web/src/field-guide/field-guide.browser.test.ts), [`apps/web/src/expedition-journal/expedition-journal.test.ts`](../../apps/web/src/expedition-journal/expedition-journal.test.ts), and [`apps/web/src/expedition-journal/expedition-journal.browser.test.ts`](../../apps/web/src/expedition-journal/expedition-journal.browser.test.ts).

## Checks

- Full uncached workspace + Chromium `pnpm check` on `8bd31d34a`:
  - `pnpm check passed on 8bd31d34a in 101 s` (`0 cached, 7 total` node/lint/typecheck/build + `0 cached, 2 total` browser tasks)
  - `repo checks`: 19/19 passed
  - `@arcward/ui:lint`: Checked 275 files (`180 ms`), `@arcward/ui:typecheck`: PASS, `@arcward/ui:test:node`: 68 passed (68) / 333 passed (333) (`1.07 s`), `@arcward/ui:test:browser`: 55 passed (55) / 306 passed (306) (`4.60 s`)
  - `@arcward/web:lint`: Checked 1232 files (`579 ms`), `@arcward/web:typecheck`: PASS, `@arcward/web:build`: built in `4.79 s`, `@arcward/web:test:node`: 330 passed (330) / 1953 passed (1953) (`11.55 s`)
  - `@arcward/web:test:browser` (`chromium-isolated`): 113 passed (113) / 364 passed (364) (`49.59 s`); `vitest.copy.config.ts`: 22 passed | 1 skipped (23) / 72 passed | 2 skipped (74) (`27.57 s`)
- Prior off-GPU check (`69a214de6`): `pnpm check passed on 69a214de6 in 135 s` (`--browser=none`, `0 cached, 7 total`) and 5× targeted Node repeats (`@arcward/ui` `3/3` / `17/17`, `@arcward/web` `2/2` / `19/19`).
