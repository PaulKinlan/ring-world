# 2026-12-09 — Fix #1733: `packages/ui/src/panels/flag-hub` modal `<dialog>` input safety, focus restoration, `forced-colors`/`prefers-reduced-motion`, and ref-counted `ownerDocument` styles

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1733
- **Branch:** `antigravity/fix-1733-ui-flag-hub-dialog-a11y`

## What changed

1. **Modal `<dialog>` pointer-lock & held-input release (`packages/ui/src/panels/flag-hub/panel.ts`):**
   - Extended `FlagHubPanelOptions` with `Partial<Pick<UiApi, 'exitPointerLock' | 'releaseGameInput'>>` and wired `ctx.api.{exitPointerLock,releaseGameInput}` in `flagHubPanel.mount(ctx)`.
   - Guarded `openDialog()` on the closed -> open transition so `exitPointerLock` (falling back to `doc.pointerLockElement && doc.exitPointerLock()`) and `releaseGameInput` fire once per open instead of re-firing on live `FLAG_HUB_EVENT` updates while open.
2. **WCAG 2.2 AA focus restoration (`packages/ui/src/panels/flag-hub/panel.ts`):**
   - Captured `returnFocusEl` on open and restored focus cleanly once on close button click, backdrop click, and native `<dialog>` Escape `close` (skipping on `destroy()`).
3. **`forced-colors: active`, `:focus-visible`, and `prefers-reduced-motion: reduce` (`packages/ui/src/panels/flag-hub/panel.ts`):**
   - Separated `dialog.aw-flaghub-dialog` (`Canvas`/`CanvasText`), interactive buttons (`forced-color-adjust: auto; ButtonFace`/`ButtonText`), and workbench links (`forced-color-adjust: auto; LinkText`/`Canvas`) in `@media (forced-colors: active)`, added `:focus-visible` outlines (including `Highlight` in `forced-colors`), and added `@media (prefers-reduced-motion: reduce)`.
4. **Ref-counted `ownerDocument` style lifecycle (`packages/ui/src/panels/flag-hub/panel.ts`):**
   - Replaced global `document` style injection/removal with `WeakMap<Document, number>` ref-counting on `root.ownerDocument`.
5. **Chromium regression tests (`packages/ui/src/panels/flag-hub/flag-hub.browser.test.ts`):**
   - Verified `mountUi` `exitPointerLock` + `releaseGameInput` single-fire per open, close/Escape focus restoration, multi-instance style ref-counting, and `forced-colors` / `prefers-reduced-motion` / `:focus-visible` CSS rules.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p packages/ui/tsconfig.json`: PASS.
- `./node_modules/.bin/biome check packages/ui/src/panels/flag-hub`: PASS (`4` files, `0` issues).
- Node Vitest `src/panels/flag-hub/flag-hub.test.ts`: PASS (`1/1` file, `6/6` tests, `159 ms`).
- Chromium Vitest `src/panels/flag-hub/flag-hub.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `1.61 s`; `dormant=0.00102 ms` vs `0.020 ms`, `active=0.00933 ms` vs `0.200 ms`).
