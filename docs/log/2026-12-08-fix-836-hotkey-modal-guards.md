# 2026-12-08 — Fix #836: Guard global hotkeys against open modal dialogs, repeat, shift, and contentEditable

**Tool / model:** `antigravity gemini-4-neon`
**Issue:** `#836`
**Branch:** `antigravity/fix-hotkey-modal-guards`

## What changed

Hardened 7 global `keydown` hotkey handlers across `apps/web` and `packages/ui` (100% disjoint from open PR #834 touching `packages/ui/src/mount.ts`):

1. **`apps/web/src/postcard/overlay.ts`**: Added `doc.querySelector('dialog[open]')` guard before `KeyP` capture.
2. **`apps/web/src/overlooks/boot.ts`**: Added `ev.shiftKey` and `document.querySelector('dialog[open]')` guards before `G` overlook hop.
3. **`apps/web/src/quick-jump/boot.ts`**: Added `ev.shiftKey` and `!active && document.querySelector('dialog[open]')` guards on capture-phase `KeyT` so modal dialogs are never hijacked or swallowed.
4. **`apps/web/src/scale-guide/boot.ts`**: Added `e.shiftKey` and `doc.querySelector('dialog[open]')` guards before `KeyV` scale-guide toggle.
5. **`apps/web/src/arch-sightlines/{math,overlay}.ts`**: Added optional `shiftKey` guard in `shouldIgnoreToggleEvent` and `doc.querySelector('dialog[open]')` guard in `mountArchSightlines` `KeyO`.
6. **`apps/web/src/integration/shader-debug-overlay.ts`**: Added `e.repeat`, `e.shiftKey`, `target?.isContentEditable`, and `document.querySelector('dialog[open]')` guards on `1`–`4` / `P` (keeping `Escape` able to exit active probe mode).
7. **`packages/ui/src/panels/mobile-menu/panel.ts`**: Added `doc.querySelector('dialog[open]') || host.classList.contains('aw-clean')` guard on capture-phase `M`/`R`/`T`/`K` sheet opener.

Note: Item 7 from `#836` (`packages/ui/src/mount.ts` `PANEL_HOTKEYS`) is intentionally deferred until PR #834 (`mount.ts` scrim clean-view fix) lands to keep zero file overlap.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/web` `typecheck` & `lint`: PASS (`154` files, `0` issues)
- `@arcward/ui` `typecheck` & `lint`: PASS (`82` files, `0` issues)
- `@arcward/web` Node (`arch-sightlines/math`, `overlooks/boot`, `postcard/compose`, `scale-guide/math`): **4/4** files, **16/16** tests PASS (`1.09 s`)
- `@arcward/web` Chromium (`postcard`, `quick-jump/boot`, `arch-sightlines/overlay`, `scale-guide/overlay`): **4/4** files, **12/12** tests PASS (`1.66 s`)
- `@arcward/ui` Chromium (`mobile-layout.browser.test.ts`): **1/1** file, **19/19** tests PASS (`1.38 s`, `ui.update + flush: 0.010 ms`)
