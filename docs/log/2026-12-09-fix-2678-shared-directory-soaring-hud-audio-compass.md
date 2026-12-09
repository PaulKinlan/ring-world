# Session log: Harden Clean View, hotkey & capture-Escape guards in `shared-directory`, `soaring-hud`, and `audio-compass`

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/fix-2678-shared-directory-soaring-hud-audio-compass`
- **Issue:** `Closes #2678` (swarm task `#7404`; follow-up to `#2613`, `#2616`, `#2627`)

## What was done

1. **`apps/web/src/shared-directory/{boot.ts,model.ts,shared-directory.test.ts}` (`#2613` follow-up):**
   - Added `html.aw-clean .aw-sd-host` alongside `body:has(.aw-ui.aw-clean) .aw-sd-host` in `boot.ts` styles.
   - Updated `isCleanViewActive` in `model.ts` to check both `doc.documentElement.classList.contains('aw-clean')` and `.aw-ui.aw-clean` inside separate `try/catch` guards.
   - Added `isEditableSharedDirectoryTarget`, `hasBlockingModalDialog` (handling both `dialog[open]` and `[aria-modal="true"]:not([hidden])`, excluding own `<dialog>` on self-dismissal), and `shouldHandleSharedDirectoryEscape`; hardened `shouldToggleSharedDirectoryKey` and capture-phase `Escape` against `defaultPrevented`, `repeat`, modifiers, IME (`isComposing || keyCode === 229`), editable targets (`target`, `composedPath`, `doc.activeElement`, ARIA `textbox|searchbox|combobox`, text-node `parentElement`, `contentEditable` modes), blocking modals, and Clean View (never focusing hidden `pillBtn` in Clean View).
2. **`apps/web/src/soaring-hud/{boot.ts,model.ts,soaring-hud.test.ts}` (`#2616` follow-up):**
   - Hardened `isEditableTarget` in `model.ts` with ARIA `textbox|searchbox|combobox`, text-node `parentElement`, and `contentEditable` string modes inside `try/catch`; added `ev.keyCode === 229` to `shouldToggleSoaringHud`.
   - Added `shouldHandleSoaringHudEscape`, `isSoaringCleanViewActive`, and `hasSoaringBlockingModal` (`dialog[open]` + `[aria-modal="true"]:not([hidden])`) and wired capture-phase `Escape` in `boot.ts` so hidden `pillBtn` is never focused in Clean View.
3. **`apps/web/src/audio-compass/{boot.ts,audio-compass.test.ts}` (`#2627` follow-up):**
   - Added `doc.activeElement` editable checking, text-node `parentElement`, `contentEditable` string modes, and `try/catch` around `getAttribute('role')`/`getAttribute('contenteditable')` in `isEditableNode`/`isEditableEventTarget`.
   - Widened `hasOpenModalDialog` selector to `'dialog[open], [aria-modal="true"]:not([hidden])'`.
   - Added `shouldHandleAudioCompassEscape` and wired `onEscapeCapture` with full `defaultPrevented`, `repeat`, modifiers, IME `isComposing || keyCode === 229`, editable target, modal, and Clean View guards (never focusing hidden `pillBtn` in Clean View).
4. Kept `apps/web/src/keyboard-guards.ts`, `packages/core`, lockfile, and workflows untouched.

## Verification

- `pnpm exec biome check apps/web/src/shared-directory/ apps/web/src/soaring-hud/ apps/web/src/audio-compass/` — PASS (`12` files, `0` fixes).
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` — PASS.
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-directory/ src/soaring-hud/ src/audio-compass/` — PASS (`3/3` files, `13/13` tests).
- `node tools/check/src/cli.ts` — PASS (all 15 repo checks).
- `pnpm --filter @arcward/web run build` — PASS (`1,499` modules).
