# 2026-12-09 — `?flags=controls-guide` Adaptive Quick-Reference Controls Guide

- **Tool / Model:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-controls-guide`
- **Track:** Adaptive Quick-Reference Controls Guide (`?` / `Shift+/`)

## What changed

- `apps/web/src/controls-guide/bindings.ts`: Pure adaptive binding tables, `arcward.a11y.v1` reader (`readControlsA11ySnapshot`, `mergeControlsA11yDetail`), input mode auto-detection (`detectInitialInputMode` across `Trackpad / Keyboard`, `Touch`, and `Gamepad`), and collision-free `?` (`Shift+/`) hotkey guard (`shouldToggleControlsGuideKey`, respecting editable inputs/textareas/selects, IME, `.aw-clean`, and other open modal dialogs).
  - Adapts live to `oneHandedPreset` (`standard`, `left-hand`, `right-hand`) and `holdToToggleInput` (Hold vs Toggle Sprint & Survey).
  - Covers full **Traversal** (Walk, Sprint/Strider, Coyote-Jump, Double-Tap `Space` Walk ↔ Fly, `V` Auto-Walk, Drag-First Look, Craft/Glider) and **Exploration & Tools** (Survey, Photo Mode `P`, Hide HUD `H`, Atlas `J`, Flag Hub `Shift+F`, World Lab `Alt+Shift+W`, AI Agents & Live Presence `Alt+Shift+V`/`Alt+Shift+P`, A11y Settings, Audio Mute `Alt+Shift+D`, Contextual HUD Peek `Alt+Shift+K`, Controls Guide `?`).
- `apps/web/src/controls-guide/boot.ts`: Accessible WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant `<dialog>` and unobtrusive `?` trigger pill (`bottom: 14px; left: 50%`, `data-panel="controls-guide"`), live `arcward:a11y-settings-change` + cross-tab `storage` updates, auto input-mode switching with manual tab override, `Escape` / backdrop close restoring focus, `app.exitPointerLock()`, `prefers-reduced-motion`, `forced-colors`, and complete `stop()` teardown.
- `apps/web/src/flags/controls-guide.ts`: Cold-boot-diet-safe lazy flag (`0` eager heavy-package imports).
- `apps/web/src/controls-guide/controls-guide.test.ts` + `controls-guide.browser.test.ts`: Full Node + Chromium (`chromium-isolated` & `vitest.copy.config.ts`) test suites.

## Verification

- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check` (`5` files): PASS (`0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web` Node Vitest (`controls-guide`, `flag-hub/catalog`, `skeleton/flags`): **3/3 files, 15/15 PASS**
- `@arcward/web` Chromium (`chromium-isolated` & `vitest.copy.config.ts`): **PASS** (WCAG AA `>= 4.5:1`, input-focus guard, `Escape`/backdrop close, live `Left-Hand` + `Toggle` adaptation, `.aw-clean`, `stop()`)
- `vite build apps/web`: PASS (`1.02 s`)
