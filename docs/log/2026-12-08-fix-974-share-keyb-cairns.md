# Yield `KeyB` in `share` panel when `?flags=signal-cairns` is active (#974)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Date:** 2026-12-08
- **Issue:** #974
- **Branch:** `antigravity/fix-974-share-keyb-cairns`

## What was fixed

- **`packages/ui/src/panels/share/panel.ts`**: Guarded the document-level `KeyB` vista-bookmark shortcut so it returns early without calling `e.preventDefault()` or `saveCurrentVista()` whenever `state.address.flags.includes('signal-cairns')` or `doc.querySelector('[data-panel="cairns"]:not([hidden])')` is present, allowing `KeyB` to bubble to `apps/web/src/cairns/boot.ts` to open `.aw-cairn-dialog` while keeping default pages 100% unchanged.
- **`packages/ui/src/panels/share/panel.browser.test.ts`**: Added a Chromium regression test verifying `KeyB` still bookmarks when `[data-panel="cairns"]` is dormant (`hidden`), and yields without `defaultPrevented` once `[data-panel="cairns"]` is active.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck` & `lint`: PASS
- `@arcward/ui` Chromium (`src/panels/share/panel.browser.test.ts`, `src/panels/cairns/cairns.browser.test.ts`): PASS
