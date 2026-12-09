# 2026-12-09 — `fix(ui/panels): harden ring-picker & share modal/drawer accessibility` (`#1908`)

- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft` worker, `0` Mac GPU held)
- **Branch:** `antigravity/fix-ui-ring-picker-share-a11y` (from `origin/main@4c03f7d0`)
- **Task:** `#1908` (bare-`/` HUD modal/drawer accessibility hardening matching `#1630` & `#1748`)

## What changed

1. **`packages/ui/src/panels/ring-picker/panel.ts`**:
   - Added `releaseControlsForOverlay(api, doc)` (`api.exitPointerLock?.()` with `doc.exitPointerLock?.()` fallback + `api.releaseGameInput?.()`) on opening the Guided Tour (`tourBtn`) and Pocket Orrery (`orreryBtn`), and `api.releaseGameInput?.()` on expanding `header.button` or focusing `<select>` (avoiding redundant `exitPointerLock()` calls when `mountUi`'s `focusPanel` expands and focuses the panel via `KeyM`/`KeyR`).
   - Added return-focus tracking (`returnTourFocusEl`) and `Escape` key handling inside `tourBox` (`stopPropagation()` + `preventDefault()`) so exiting or closing Tour restores focus to `tourBtn` rather than dropping to `document.body`.
   - Added semantic `role="region"` and `aria-label` on `tourBox` (`Guided ring tour`) and `orreryBox` (`Pocket Orrery`).
   - Replaced per-mount inline `<style>` append with ref-counted document-head stylesheet management (`acquireStyle` / `releaseStyle`, `RING_PICKER_STYLE_ID = 'aw-ring-picker-style'`) cleaned up idempotently on `destroy()`.
   - Expanded `RING_PICKER_CSS` with explicit `:focus-visible` outlines, full `.aw-p-ring-picker` `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` system colors (`ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`, `forced-color-adjust: auto`).
2. **`packages/ui/src/panels/share/panel.ts`**:
   - Added `releaseControlsForOverlay(api, doc)` (`exitPointerLock` + `releaseGameInput`) when opening the Saved Vistas drawer (`setDrawerOpen(true)`) and when revealing/focusing the clipboard-denied fallback `.aw-link` input.
   - Added return-focus tracking (`returnDrawerFocusEl`) when closing `drawer` while focus is inside (without stealing focus from `bmToggle` on open or running on `destroy()`), stopped `Escape` propagation inside `noteInput`/`drawer`, and added `role="region"` + `aria-label="Saved vistas"` on `drawer`.
   - Fixed `shareIcon(doc)` to use `el.ownerDocument` instead of global `document`, guarded `field` `blur`/`keydown` after `destroy()`, and switched `<style>` injection to ref-counted head style (`acquireStyle`/`releaseStyle`, `SHARE_STYLE_ID = 'aw-share-style'`).
   - Added `:focus-visible` outlines, `@media (prefers-reduced-motion: reduce)`, and complete `@media (forced-colors: active)` system colors (`Canvas`, `CanvasText`, `ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`, `forced-color-adjust: auto`) in `SHARE_CSS`.
3. **Pure-Node tests (`packages/ui/src/panels/ring-picker/panel.test.ts`, `packages/ui/src/panels/share/panel.test.ts`)**:
   - Verify `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` CSS rules.
   - Mount `panel.mount(...)` across dual panel instances in Node to verify ref-counted `<style>` injection and idempotent `destroy()` cleanup, `exitPointerLock`/`releaseGameInput` and `doc.exitPointerLock` fallback invocation, `Exit`/`Escape` focus restoration, and `doc` keydown listener removal.

## Checks (`0` Mac GPU held)

- `pnpm biome check --write packages/ui/src/panels/ring-picker packages/ui/src/panels/share`: `Checked 12 files in 13ms. No fixes applied.`
- `pnpm --filter @arcward/ui typecheck`: PASS (`tsc --noEmit -p tsconfig.json`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: **39/39 files (145/145 tests) passed** in `1.09s` (after final fix; including `ring-picker/panel.test.ts` `2/2` and `share/panel.test.ts` `2/2`).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated`: **44/44 files (235/235 tests) passed** in `6.47s` (CPU/DOM Chromium UI suite, `0` Mac WebGPU lock; fixes `mount.browser.test.ts` `KeyM/KeyR/KeyT/K` single `exitPointerLock` call invariant `#326`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- Prior commit check: `pnpm --filter @arcward/web typecheck` & `build` (`749 modules`, `890ms`) PASS (`ring-picker`/`share` DOM change only affects UI package verified via full Node + Chromium UI suites above).
