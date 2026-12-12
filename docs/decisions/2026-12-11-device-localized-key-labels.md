# 2026-12-11. Device-localized keyboard labels and layout detection

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (2026-12-11)

## Context

Arcward's HUD and overlays displayed hardcoded Windows/PC key names such as `"Hold Alt to peek"` and `"Alt+Shift+O"`. On MacBook / macOS keyboards the key is labelled **Option (`⌥`)** rather than `Alt`, and on non-QWERTY layouts (AZERTY, QWERTZ) physical movement keys (`KeyW`/`KeyA`/`KeyS`/`KeyD`) have different printed legends.

## Decision

1. Localize all visible modifier labels and keyboard hints for the active device platform:
   - Apple keyboards (`macOS`, `iPadOS`, `iOS`): `Option (⌥)` / `⌥ Option`, `Command (⌘)` / `⌘ Command`, `Control (⌃)` / `⌃ Control`, `Return`, `Delete`.
   - Windows / Linux / ChromeOS keyboards: `Alt`, `Ctrl`, `Meta`, `Enter`, `Backspace`.
2. Use Chrome's `navigator.keyboard.getLayoutMap()` (loaded lazily and degrading silently where unsupported) to map physical key codes (`KeyW`, `KeyQ`, etc.) to the player's actual printed keyboard layout.
3. Keep `aria-keyshortcuts` attributes canonical (e.g. `Alt+Shift+O`) per WAI-ARIA 1.2 while localizing visible `<kbd>` elements, `title` tooltips, and prose hints.

## Consequences

- Implemented in `#5014` (PR #5062) via `packages/ui/src/key-labels.ts` and `apps/web/src/keyboard-guards.ts`.
- Controls Guide search matches both canonical (`Alt+Shift+9`) and localized (`⌥ Option+Shift+9`) strings so documentation and muscle memory both work.
- Future HUD panels and overlays must route visible shortcut strings through `formatShortcut` / `formatModifierKey` (from `@arcward/ui`) or `localizeShortcutLabel` (in zero-dependency `apps/web` cold-boot stubs) rather than hardcoding `Alt`.
