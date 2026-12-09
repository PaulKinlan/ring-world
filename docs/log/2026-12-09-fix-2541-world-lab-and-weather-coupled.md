# Fix #2541: World Lab A11y/Hotkey/Guards & Weather-Coupled Opt-Out

- **Branch:** `antigravity/fix-2541-world-lab-and-weather-coupled`
- **Issue:** `Closes #2541`
- **Tool / Model:** `worldgen-terrain` (`[antigravity hydrogen-l-tf-high]`)
- **Scope:** `packages/ui/src/panels/world-lab/*`, `apps/web/src/flags/weather-coupled.ts`, `apps/web/src/weather-coupled/weather-coupled.test.ts`, `docs/log/2026-12-09-fix-2541-world-lab-and-weather-coupled.md`

## Changes

1. **`packages/ui/src/panels/world-lab/panel.ts` (`WORLD_LAB_CSS` & `panel`):**
   - Removed all `!important` declarations from `@media (prefers-reduced-motion: reduce)` (`transition: none; animation: none; scroll-behavior: auto;`).
   - Added `body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-lab` and `body:has(.aw-ui.aw-clean) dialog.aw-worldlab-dialog` Clean View hiding rules to `WORLD_LAB_CSS`, and checked `doc.querySelector('.aw-ui.aw-clean')` in `isClean()`.
   - Rebound the World Lab toggle shortcut from `Alt+Shift+W` (`KeyW`, which collided with `?flags=starwell-beams` #2431) to `Alt+Shift+0` (`Digit0`, verified 0 collisions across `origin/main`), updating `aria-keyshortcuts` and `title`.
   - Hardened `#5106`/`#6208` guards: added `e.keyCode === 229` IME guard, wrapped `e.composedPath()`, `doc.activeElement`, `doc.querySelector(...)` (`hasOpenModal`), and `isClean()` DOM queries in `try/catch`, and attached a `<dialog>` `'close'` listener (`syncClosedState`) so native/direct `dialog.close()` always updates `aria-expanded="false"` and restores focus idempotently.

2. **`apps/web/src/flags/weather-coupled.ts` (`hasOptOut`):**
   - Imported `parseFlags` from `@arcward/core` and checked both `boot.workerFlags` and `parseFlags(capturedInitialSearch)` for `no-weather-precip` and `-weather-precip`, because `resolveSkeletonDefaultFlags` strips opt-out tokens before passing `boot.workerFlags`.

3. **Regression Tests (`packages/ui/src/panels/world-lab/{panel.test.ts,panel.browser.test.ts}`, `apps/web/src/weather-coupled/weather-coupled.test.ts`):**
   - Verified 0 `!important` and `body:has(.aw-ui.aw-clean)` in `WORLD_LAB_CSS`, `Alt+Shift+0` vs ignored `Alt+Shift+W`, IME `keyCode: 229`, throwing `composedPath()`/`querySelector`/`closest`, `[aria-modal="true"]:not([hidden])` guard, and native `dialog.close()` syncing `aria-expanded` & focus.
   - Verified `workerFlags: []` with `?flags=weather-coupled,no-weather-precip` and `?flags=weather-coupled,-weather-precip` in `location.search` never injects `'weather-precip'`.

## Checks Run

- `pnpm --filter @arcward/ui exec biome check src/panels/world-lab/`
- `pnpm --filter @arcward/web exec biome check src/flags/weather-coupled.ts src/weather-coupled/weather-coupled.test.ts`
- `pnpm --filter @arcward/ui exec tsc --noEmit`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/ui exec vitest run --project node src/panels/world-lab/`
- `pnpm --filter @arcward/ui exec vitest run src/panels/world-lab/panel.browser.test.ts`
- `pnpm --filter @arcward/web exec vitest run --project node src/weather-coupled/weather-coupled.test.ts`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
