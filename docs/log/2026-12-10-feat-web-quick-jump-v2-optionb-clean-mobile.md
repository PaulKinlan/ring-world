# 2026-12-10 — Web Quick-Jump v2: O'Neill Option B Land-Strip Snap, 4-Selector Clean View, Ref-Counted WCAG CSS & Mobile Yields (`apps/web/src/quick-jump/**`)

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-quick-jump-v2-optionb-clean-mobile`
- **Scope (`6` files):** `apps/web/src/quick-jump/{target.ts,boot.ts,target.test.ts,boot.test.ts,boot.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/sim/`, `packages/render/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **O'Neill Option B `3L+3W` Walk-Mode Land-Strip Snap & Prototype Safety (`target.ts`):**
   - Exported `QUICK_JUMP_OPTION_B_SEAM_MARGIN = 0.04`, `resolveQuickJumpOptionBPairs(spec)` (even `6`, odd `3`, omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`; explicit Option A `bands < 2` and `'rim'` rings -> `0`; capped at `12`), overflow-safe `wrapQuickJumpAbsS(pos, circumferenceM)`, `isQuickJumpPosOnOptionBWindow(spec, pos)`, and `snapQuickJumpPosToLandStrip(spec, pos)`.
   - Updated `planQuickJumpLanding` so ground-mode arrivals targeting O'Neill Option B recessed glass window strips snap cleanly onto the nearest solid Land Strip center before and after `resolvePlacement` (while leaving overhead arch fly-mode arrivals untouched).
   - Hardened `MATERIAL_NAMES` lookup in `formatQuickJumpBadge` with `Object.hasOwn`.
2. **4-Selector Clean View, IME `keyCode === 229` & `try/catch` Shell Guards (`boot.ts`):**
   - Added `body.aw-clean` and `.aw-clean` to `isCleanViewActive` (all 4 canonical selectors wrapped in `try/catch`), wrapped `hasOpenModalDialog` and `ev.composedPath()` in `try/catch`, and added `ev.keyCode === 229` to `resolveQuickJumpKeyAction`.
3. **Ref-Counted Zero-`!important` WCAG 2.2 AA Stylesheet, Caption/Toast Upward Yields & Mobile Tap Targets (`boot.ts`):**
   - Exported `QUICK_JUMP_STYLE_ID = 'aw-quick-jump-style'` and `QUICK_JUMP_CSS` (ref-counted via `WeakMap<Document, number>` and removed cleanly on dispose), replacing raw inline `cssText` with:
     - Immediate 4-selector Clean View hiding (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`) on button, overlay, and arrival veil.
     - Standalone upward yields (`bottom: 58px -> 116px -> 148px -> 168px -> 196px`) above bare-`/` `.aw-p-audio-captions` pills and `.aw-toast.aw-show` without disturbing hosted `.aw-qj-btn--hosted` inside `.aw-area.aw-bottom-right`.
     - `@media (max-width: 600px)` mobile clamp (`min-height: 44px` tap target, `max-width: calc(100dvw - 24px)`, badge wrapping) preserving upward yields intact.
     - `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and state-matched `@media (forced-colors: active)` last.

## Verification

- `./node_modules/.bin/biome check apps/web/src/quick-jump`: `5 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project node src/quick-jump/ src/skeleton/bundle-diet.test.ts`: `3/3 files, 12/12 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/quick-jump/boot.browser.test.ts`: `1/1 file, 8/8 PASS (70 ms)`
- `./node_modules/.bin/vite build apps/web`: `PASS` (`2,169` modules)
