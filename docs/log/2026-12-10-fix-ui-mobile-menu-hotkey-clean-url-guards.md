# 2026-12-10 — Mobile Menu Hotkey, Clean View, IME & Quality URL Hardening

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-mobile-menu-hotkey-clean-url-guards`
- **Scope:** `packages/ui/src/panels/mobile-menu/{panel.ts,panel.test.ts}`

## What changed

1. **Same-origin safe quality navigation (`buildQualityNavigationPath`, `currentQuality`):**
   - Wrapped URL parsing in `try/catch`, pinned allowed protocols to `http:` / `https:`, normalized protocol-relative leading slashes (`//...` -> `/...`), and guarded `win.location?.href`, `win.location?.search`, `win.location?.assign?.(...)`, and `destroyed` in the quality button click handler.
2. **Hotkey, IME, ARIA modal, Clean View, and lifecycle guards (`panel.ts`):**
   - Guarded `onHotkey` against `destroyed`, `defaultPrevented`, `isComposing || keyCode === 229`, ARIA text input roles (`textbox`, `searchbox`, `combobox`), `contenteditable`, `html.aw-clean` / `body.aw-clean` / `host.aw-clean`, and `[aria-modal="true"]:not([hidden])` alongside `dialog[open]` (with `try/catch` around `doc.querySelector`).
   - Guarded sheet `Escape` `keydown` against `destroyed` and IME (`isComposing || keyCode === 229`), `focusout` microtask against `destroyed || !sheet.open || !sheet.isConnected`, `cancel` against `destroyed`, and backdrop `click` against `destroyed` / non-finite rects.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-mobile-menu`, `.aw-clean .aw-ui.aw-phone dialog.aw-sheet`) with zero `!important`.
3. **Regression tests (`panel.test.ts`):**
   - Added pure-Node unit tests for `buildQualityNavigationPath`, `currentQuality`, `onHotkey`, IME `Escape`, ARIA modals, Clean View roots, protocol-relative URLs, invalid `about:srcdoc` hrefs, and post-`destroy()` safety.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/mobile-menu/`: 2 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 56/56 files, 246/246 PASS (`781 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/mobile-layout.browser.test.ts`: 22/22 PASS (`663 ms`, `ui.update + flush = 0.008 ms`)
