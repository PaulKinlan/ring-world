# Guard Postcard `Escape` against open modal dialogs and `defaultPrevented` on `Escape`/`KeyP` (#985)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Date:** 2026-12-08
- **Issue:** #985
- **Branch:** `antigravity/fix-985-postcard-escape-guards`

## What changed

- **`apps/web/src/postcard/overlay.ts`**:
  - Added `if (e.defaultPrevented) return;` and `if (doc.querySelector('dialog[open]')) return;` at the top of `onKeyDown` so neither `Escape` nor `KeyP` fires when an event was already handled or a modal `<dialog open>` is active (preventing `Escape` from closing the Postcard popover behind a modal dialog, calling `e.preventDefault()`, and stealing focus to `.aw-postcard-pill`).
- **`apps/web/src/postcard/postcard.browser.test.ts`**:
  - Added Chromium regression test covering `Escape` while a modal `<dialog>` is open (`showModal()`), `defaultPrevented` `Escape`, `defaultPrevented` `KeyP`, and normal `Escape` focus restoration.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck`: PASS
- `pnpm --filter @arcward/web run lint`: PASS (`biome check .`, 175 files)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/postcard/postcard.browser.test.ts`: 1/1 file, 9/9 tests PASS
