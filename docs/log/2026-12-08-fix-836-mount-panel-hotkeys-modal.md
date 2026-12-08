# 2026-12-08 — Fix #836 (PR 2/2): Guard `PANEL_HOTKEYS` in `mount.ts` against non-sheet modal dialogs

**Tool / model:** `antigravity gemini-4-neon`
**Issue:** `#836` (completing item 7 cleanly after PR #834 landed on `main`)
**Branch:** `antigravity/fix-836-mount-panel-hotkeys-modal`

## What changed

- **`packages/ui/src/mount.ts`**: Guarded `PANEL_HOTKEYS` (`M`, `R`, `T`, `K`) with `!doc.querySelector('dialog[open]:not(.aw-sheet)')` so pressing a panel hotkey while a modal `<dialog open>` (e.g., Help, Ring Picker, Settings) is active cannot steal keyboard focus out of the modal dialog into a background HUD panel, while preserving mobile-sheet (`dialog.aw-sheet[open]`) focus routing when `mobile-menu`'s capture-phase hotkey opens the sheet.
- **`packages/ui/src/mount.browser.test.ts`**: Added regression test verifying `M`/`R`/`T`/`K` do not preventDefault or steal focus from a button inside an open non-sheet modal `<dialog>`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck` & `lint`: PASS (`82` files, `0` issues)
- `@arcward/ui` Chromium (`mount.browser.test.ts` 20/20, `mobile-layout.browser.test.ts` 18/18, `a11y.browser.test.ts` 6/6): **3/3** files, **44/44** tests PASS (`4.17 s`, `ui: 0.104 ms/pass`)
