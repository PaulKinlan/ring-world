# 2026-12-10 — Touch Controls Ref-Counted Style, Stick Bounds & MatchMedia Hardening

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-touch-controls-style-stick-matchmedia-guards`
- **Scope:** `packages/ui/src/panels/touch-controls/{panel.ts,panel.test.ts}`

## What changed

1. **Ref-counted head `<style>` & idempotent `destroy()` (`panel.ts`):**
   - Exported `TOUCH_CONTROLS_STYLE_ID = 'aw-touch-controls-style'` and `MAX_STICK_RADIUS_PX = 256`; replaced inline `<style>` injection with ref-counted `doc.head` `acquireStyle`/`releaseStyle` (zero styles injected when `setVirtualAction` is absent; idempotent `destroy()` cleanup).
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-touch-controls`, zero `!important`).
2. **Stick radius bounds & `matchMedia` isolation (`panel.ts`):**
   - Guarded `drawStick` against nullish payloads, oversized `radiusPx > MAX_STICK_RADIUS_PX`, and non-finite `originX - radiusPx` / `originY - radiusPx`.
   - Isolated `win.matchMedia('(pointer: coarse)')` and `MediaQueryList` listener attach/detach in `try/catch`.
3. **Pure-Node unit regression tests (`panel.test.ts`):**
   - Added unit tests covering ref-counted head style lifecycle, zero-style inert mode, throwing `matchMedia` isolation, oversized/nullish `drawStick` bounds, idempotent `destroy()`, and 5-selector Clean View CSS.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/touch-controls/`: 3 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 57/57 files, 252/252 PASS (`836 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/touch-controls/panel.browser.test.ts`: 16/16 PASS (`478 ms`)
