# 2026-12-09 — Fix #1614: `packages/ui/src/panels/gear` modal `<dialog>` input safety, focus restoration, `forced-colors`/`prefers-reduced-motion`, and ref-counted `ownerDocument` styles

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1614
- **Branch:** `antigravity/fix-1614-ui-gear-dialog-a11y`

## What changed

1. **Modal `<dialog>` pointer-lock & held-input release (`packages/ui/src/panels/gear/panel.ts`):**
   - Extended `GearPanelOptions` with `Partial<Pick<UiApi, 'exitPointerLock' | 'releaseGameInput'>>` and wired `ctx.api.{exitPointerLock,releaseGameInput}` in `gearPanel.mount(ctx)`.
   - Guarded `openDialog()` on the closed -> open transition so `exitPointerLock` (falling back to `doc.pointerLockElement && doc.exitPointerLock()`) and `releaseGameInput` fire once when opening the dialog instead of re-firing on every subsequent live `GEAR_HUD_EVENT` snapshot while open.
2. **WCAG 2.2 AA focus restoration & live-tick focus preservation (`packages/ui/src/panels/gear/panel.ts`):**
   - Captured `returnFocusEl` on open and restored focus cleanly on close button click, backdrop click, and native `<dialog>` Escape `close` (skipping focus moves during `destroy()`).
   - Memoized beacon list rendering by active beacon + beacon record signature (`lastBeaconKey`) so live `GEAR_HUD_EVENT` ticks with unchanged beacons keep DOM identity and keyboard focus on beacon controls.
3. **`forced-colors: active`, `:focus-visible`, and `prefers-reduced-motion: reduce` (`packages/ui/src/panels/gear/panel.ts`):**
   - Separated `dialog.aw-gear-dialog` (`Canvas`/`CanvasText`) from interactive buttons (`.aw-gear-{open,close,btn,relay}`, `forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border: 2px solid ButtonText;`), added `Highlight` `:focus-visible` outlines, and added `@media (prefers-reduced-motion: reduce)`.
4. **Ref-counted `ownerDocument` style lifecycle (`packages/ui/src/panels/gear/panel.ts`):**
   - Replaced global `document` style injection/removal with `WeakMap<Document, number>` ref-counting on `root.ownerDocument`, so destroying one mounted instance never strips `#aw-gear-style` from another active instance while still leaving zero style nodes when dormant or after all instances destroy.
5. **Chromium regression tests (`packages/ui/src/panels/gear/gear.browser.test.ts`):**
   - Added tests covering `mountUi` `exitPointerLock` / `releaseGameInput` single-fire per open, live-tick beacon DOM/focus preservation, close-button and native Escape `close` focus restoration, multi-instance style ref-counting, and `forced-colors` / `prefers-reduced-motion` / `:focus-visible` CSS rules.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p packages/ui/tsconfig.json`: PASS.
- `./node_modules/.bin/biome check packages/ui`: PASS (`168` files, `0` errors, `0` warnings).
- `./node_modules/.bin/vitest run --root packages/ui --project node src/panels/gear`: PASS (`1/1` file, `3/3` tests, `119 ms`).
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/gear/gear.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `1.92 s`; `dormant=0.00118 ms` vs `0.020 ms` budget, `active=0.00335 ms` vs `0.200 ms` budget, `factor=1.00`).
