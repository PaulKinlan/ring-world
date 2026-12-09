# 2026-12-08 — `fix-927`: `mountUi` hotkey Shift/`dialog[open]` guards and `survey-readout` focus & post-destroy guards (`Closes #927`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branch:** `antigravity/fix-927-mount-survey-guards`
- **Issue:** `#927`

## Summary

1. **`packages/ui/src/mount.ts`:**
   - Guard `onKey` against `e.defaultPrevented`, require `!e.shiftKey && !doc.querySelector('dialog[open]')` on `Backquote`, and require `!e.shiftKey` on `KeyH`.
2. **`packages/ui/src/panels/survey-readout/panel.ts`:**
   - Remove `markBtn.blur()` inside `markBtn`'s click handler so keyboard activation retains focus context inside the overlay.
   - Guard `render(changed)` with `if (destroyed) return;` and guard `pins[0]` mutation cleanly.

## Verification (in progress)

- Added Vitest browser regression tests in `packages/ui/src/mount-lifecycle.browser.test.ts` and `packages/ui/src/panels/survey-readout/panel.browser.test.ts`; running `biome`, `typecheck`, `vitest`, and `tools/check`.
