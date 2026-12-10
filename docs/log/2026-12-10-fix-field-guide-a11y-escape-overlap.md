# 2026-12-10 — Field Guide Accessibility, Escape/Dialog Guards & `<= 1280px` COMPASS Non-Overlap (`#2744`, `#2946`, `#3124`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `testkit-fix`)
- **Branch:** `antigravity/fix-field-guide-a11y-escape-overlap`
- **Scope:** Strictly inside `apps/web/src/field-guide/{entries,boot,field-guide.test,field-guide.browser.test}.ts` + this log file (zero edits outside `apps/web/src/field-guide/**`).

## What changed

1. **Zero-allowlist `@media (forced-colors: active)` parity (`boot.ts`):**
   - Separated container surfaces (`Canvas`/`CanvasText`/`ButtonBorder`) from interactive buttons (`.aw-fg-pill`, `.aw-fg-btn`, `.aw-fg-copy-btn`, `.aw-fg-tab` + matching `:hover` states using `ButtonFace`/`ButtonText`), added `.aw-fg-search::placeholder { color: GrayText; }`, matched `.aw-fg-tab[aria-selected="true"]:hover` (`Highlight`/`HighlightText`), and added `:focus-visible { outline: 2px solid Highlight; }` across all interactive controls (`0` `pr-quality-guards` issues even with an empty allowlist).
2. **Complete keyboard, `<dialog>`, Clean View & backdrop guards (`entries.ts`, `boot.ts`):**
   - Wired shared `../keyboard-guards.ts` (`isEditableKeyTarget`, `isCleanViewActive`, `hasOpenModalDialog`) into `shouldToggleFieldGuide` and new `shouldCloseFieldGuideOnEscape` (guarding `keyCode === 229` IME, modifiers, repeat, editable inputs/ARIA searchboxes, Clean View, and foreign open modals).
   - Added `stopPropagation()` on capture-phase Escape, tab `ArrowLeft`/`ArrowRight` editable/IME/modifier guards, and `onDialogKeyDown` isolation for non-Escape keys inside the dialog.
   - Added native `<dialog>` `'close'` event listener (cleaned up in `stop()`), Clean View guard around `pillBtn.focus()`, `aria-modal="true"`, and `getBoundingClientRect()` backdrop click check so inner dialog padding clicks never dismiss the modal.
3. **`<= 1280px` `COMPASS` non-overlap docking (`boot.ts`, `field-guide.browser.test.ts`):**
   - Preserved `top: 12px; left: 388px;` at desktop `> 1280px` while shifting `.aw-fg-host` to `top: 60px; left: 252px;` at `<= 1280px` (and `top: 368px; left: 14px;` at `<= 820px`) so the pill never collides with top-center `COMPASS`, pinned with `await page.viewport(1440, 900)` and `await page.viewport(1100, 800)` in Chromium tests.
