# 2026-12-10 — Harden core `ui/mount` overlay shell (IME, own-property hotkeys, ARIA editables/modals, Clean View, sanitized toast & hook isolation)

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-mount-ime-proto-modal-isolation`

## What I did

Hardened `packages/ui/src/mount.ts` (the core bare-`/` overlay shell mounted on every page):

1. **IME & own-property hotkey safety:**
   - Added `isImeComposing(e)` (`e.isComposing || e.keyCode === 229`) in both `onOverlayKey` and `onKey` so CJK/IME composition keys never blur focus or fire overlay hotkeys.
   - Replaced `e.code in PANEL_HOTKEYS` / bare `PANEL_HOTKEYS[e.code]` with `Object.hasOwn(PANEL_HOTKEYS, e.code)`.
2. **ARIA editable & modal dialog awareness + full Clean View root checks:**
   - Extended `isTypingTarget` to recognize `[contenteditable=""]` / `[contenteditable="true"]` ancestors and ARIA editable roles (`textbox`, `searchbox`, `combobox`, `spinbutton`).
   - Extended `hasOpenDialog` to detect ARIA modal dialogs (`[role="dialog"][aria-modal="true"]:not([hidden])`) alongside native `<dialog open>`.
   - Checked `html.aw-clean` / `body.aw-clean` / `.aw-ui.aw-clean` (`isCleanViewRootActive()`) before dispatching `KeyG` craft cycling and `Digit1`–`Digit9` preset shortcuts.
3. **Toast sanitization, prototype-safe `update()`, safe `location.search`, and hook isolation:**
   - Exported `MAX_TOAST_TEXT_LEN = 240` and sanitized toast text against C0/C1/DEL control chars and unbounded lengths.
   - Guarded `update()` against array payloads and `__proto__`/`constructor`/`prototype` keys, guarded `onSceneLuminance` after `destroy()`, and isolated `doc.defaultView?.location?.search`, `api.releaseGameInput`, `api.setCraftTier`, and `api.switchPreset` in `try/catch` (logging errors via `obs.error` without emitting false state updates or toasts).
4. **Tests:** Extended real Chromium `packages/ui/src/mount-lifecycle.browser.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/mount.ts packages/ui/src/mount-lifecycle.browser.test.ts` — `2` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `57/57` files, `255/255 PASS` (`1.19 s`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/mount-lifecycle.browser.test.ts src/mount.browser.test.ts` — `2/2` files, `30/30 PASS` (`ui: norm=0.0180 ms/frame`)
