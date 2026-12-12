# 2026-12-11 — Localize keyboard hints and modifier labels for device & layout (#5014)

- **Agent:** Antigravity (Gemini)
- **Issue:** #5014
- **Branch:** `antigravity/fix-5014-device-key-labels`

## Problem

Keyboard hints across the HUD and panels hardcoded Windows/PC modifier names such as `Hold Alt to peek` and `Alt+Shift+...`. On macOS keyboards, the key is labelled **Option (`⌥`)** (with **Command (`⌘`)** and **Control (`⌃`)**), and non-QWERTY layouts (AZERTY, QWERTZ) map physical movement keys (`KeyW`/`KeyA`/`KeyS`/`KeyD`) to different printed legends.

## What changed

### `@arcward/ui` (`packages/ui`)
- Added `packages/ui/src/key-labels.ts` (re-exported via `packages/ui/src/core/public.ts` and `@arcward/ui`) with:
  - `detectKeyboardPlatform(nav?)` using `navigator.userAgentData.platform` -> `navigator.platform` -> `navigator.userAgent` (`'apple'` vs `'pc'`).
  - `formatModifierKey(mod, options?)` formatting `Alt` as `Option (⌥)` / `⌥ Option` / `⌥` on Apple keyboards and `Alt` on PC keyboards (plus `Control`/`⌃`, `Command`/`⌘`, `Shift`/`⇧`).
  - `formatPhysicalKey(code, layoutMap?)` and `loadKeyboardLayoutMap()` / `primeKeyboardLayoutMap()` wrapping Chrome's `navigator.keyboard.getLayoutMap()` for physical `KeyW`/`KeyA`/`KeyS`/`KeyD` (and other `Key*` / `Digit*`) legends on non-QWERTY layouts, gracefully falling back to QWERTY when unavailable or rejected.
  - `formatShortcut(shortcut, options?)` preserving compound shortcut delimiters (`+`, ` · `, ` / `) while localizing modifiers and physical letter keys.
- Updated `packages/ui/src/mount.ts` (`Hold Alt to peek` -> `Hold Option (⌥) to peek` on Apple devices) and all key-hint UI panels (`options`, `world-lab`, `flag-hub`, `help`, `tool-dock`), while keeping `aria-keyshortcuts` canonical per WAI-ARIA 1.2.
- Added `packages/ui/src/key-labels.test.ts` and updated `mount.browser.test.ts` / `options/panel.browser.test.ts` to assert platform-aware labels and canonical `aria-keyshortcuts`.

### `@arcward/web` (`apps/web`)
- Added zero-dependency `isAppleKeyboardPlatform` and `localizeShortcutLabel` in `apps/web/src/keyboard-guards.ts` (plus unit tests in `apps/web/src/keyboard-guards.test.ts`) so cold-boot launcher stubs avoid eager `@arcward/ui` imports.
- Updated `controls-guide` (`bindings.ts`, `boot.ts`, `controls-guide.browser.test.ts`) so visible `<kbd>` pills and search placeholders localize for macOS, while searching matches both canonical (`Alt+Shift+9`) and localized (`⌥ Option+Shift+9`) strings.
- Localized visible shortcut pills, titles, and subtitles across `options-drawer`, `contextual-hud`, `sound-mixer`, `field-guide` (`boot.ts` & `stub.ts`), `shared-edits` (`boot.ts` & `stub.ts`), `ring-atlas`, `perf-profiler`, `flight-autopilot` (`boot.ts` & `stub.ts`), `ring-minimap` (`boot.ts` & `stub.ts`), `audio-compass`, `fast-travel`, and `soaring-hud`, keeping `aria-keyshortcuts` canonical everywhere.

## Checks

- `biome check` clean across all modified and new files.
- `@arcward/ui` and `@arcward/web` typechecks pass.
- Full `pnpm check` results recorded on the pull request comment.
