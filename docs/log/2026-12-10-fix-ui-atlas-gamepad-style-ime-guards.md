# 2026-12-10 — Harden `ui/atlas` gamepad bounds/isolation, ref-counted head style, IME `229`, Clean View & host-hook guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-atlas-gamepad-style-ime-guards`

## What I did

Hardened `packages/ui/src/panels/atlas/{helpers.ts,panel.ts}`:

1. **`helpers.ts`:**
   - Exported `MAX_FEATURE_KIND_LEN = 48` and `MAX_GAMEPADS = 32`.
   - Sanitized C0/C1/DEL control chars and capped length for unknown feature kinds in `formatFeatureKind`; rejected arrays in `safeFeatureRefKey`.
   - Wrapped `e.composedPath()` in `atlasEventTarget` and `closest`/`getAttribute` in `isEditableTarget` (adding `spinbutton` role and `[contenteditable]` ancestor detection).
   - Bounded `watchGamepadButton` pad scans at `MAX_GAMEPADS`, isolated throwing `Gamepad` proxies, `isActive()`, `onPress()`, `requestAnimationFrame`, and `cancelAnimationFrame` in `try/catch`, and made `destroy()` idempotent.
2. **`panel.ts`:**
   - Exported `ATLAS_STYLE_ID = 'aw-atlas-style'` and replaced per-mount inline `<style>` with lazy ref-counted `doc.head` style (`acquireStyle`/`releaseStyle` released on explore-off and `destroy()`).
   - Completed all 5 Clean View CSS selectors (`.aw-clean .aw-panel.aw-p-atlas`, zero `!important`) and added `body.aw-clean` / `.aw-clean` checks to `isCleanView()`.
   - Added IME `keyCode === 229` guards on both `onElKeyDown` and `onDocKeyDown`.
   - Sanitized waypoint labels (C0/C1/DEL stripping + cap), rejected array waypoint entries, and isolated `api.setWaypoint`, `api.clearWaypoint`, `api.releaseGameInput`, `api.exitPointerLock`, and `hasOpenModal` in `try/catch`.
3. **Tests:** Extended `packages/ui/src/panels/atlas/virtual.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/atlas/` — `5` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `57/57` files, `256/256 PASS` (`770 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/atlas/panel.browser.test.ts` — `1/1` file, `7/7 PASS` (`237 ms`, `10,000 entries + 16 waypoints flush = 0.395 ms`)
