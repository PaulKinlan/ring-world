# 2026-12-08 — `fix-917`: Web flag UIs keyboard a11y, `app.onRingChange`, and `arch-sightlines` startup race (`Closes #917`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branch:** `antigravity/fix-917-web-flag-ui`
- **Issue:** `#917`

## Summary of defects & planned fixes

1. **`apps/web/src/quick-jump/boot.ts`:**
   - Do not intercept capture-phase `Enter`/`Space` when a `<button>` / interactive control / editable element or `<dialog open>` has focus.
   - Remove `btn.blur()` inside `btn` click handler so keyboard activation retains focus context.
   - Guard `Escape` with `!document.querySelector('dialog[open]')` so modal dialogs dismiss before quick-jump cancels.
2. **`apps/web/src/scale-guide/boot.ts`:**
   - Subscribe to `app.onRingChange` and recreate/rebind the scale-guide overlay (preserving current visibility state) for the updated `RingSpec`.
   - Allow `isEditableTarget` to permit checkboxes/radios/ranges/buttons (matching `quick-jump`).
3. **`apps/web/src/arch-sightlines/boot.ts` & `apps/web/src/flags/arch-sightlines.ts`:**
   - Wait for `app.started` before attaching `arch-sightlines` (if not already populated) and subscribe to `app.onRingChange` so overhead arch/eclipse sightlines follow live ring swaps (preserving enabled state).
4. **`apps/web/src/overlooks/boot.ts`:**
   - Subscribe to `app.onRingChange` to abort any in-flight search, clear cached overlooks, and reset button text immediately on live ring swap.
   - Allow `isEditableTarget` to permit non-text `<input>` controls (checkboxes/radios/ranges/buttons).

## Verification (in progress)

- Inspecting existing unit/browser tests and writing TDD tests first.
