# 2026-12-10 — Next Overlook v2 (O'Neill Option B `3L+3W` Land-Strip teleport safety, ref-counted WCAG stylesheet, bare-`/` caption/toast clearance, 4-selector Clean View & `390x844` mobile clamp)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`, PR `#96`)
- **Branch:** `antigravity/feat-overlooks-v2-optionb-clean-mobile`
- **Scope (`4` files):**
  - `apps/web/src/overlooks/boot.ts`
  - `apps/web/src/overlooks/boot.test.ts`
  - `apps/web/src/overlooks/boot.browser.test.ts`
  - `docs/log/2026-12-10-feat-overlooks-v2-optionb-clean-mobile.md`

## What changed

1. **O'Neill Option B `3L+3W` walk-mode teleport safety (`boot.ts`):**
   - Exported `OVERLOOK_OPTION_B_SEAM_MARGIN`, `resolveOverlookOptionBPairs` (even `6 -> 3`, odd `3 -> 3`, omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`, explicit Option A `bands < 2` or open rings -> `0`), overflow-safe `wrapOverlookAbsS`, `isOverlookPosInOptionBWindow`, and `snapOverlookPosToLandStrip`.
   - Wired `snapOverlookPosToLandStrip` inside `hop()` so walk-mode overlook teleports never land on recessed O'Neill Option B glass bays, stay inside ring width `±(halfW - 1)`, and remain `<= 0.85 * R` on closed cylinders.
2. **Hotkey IME & Clean View hardening (`boot.ts`):**
   - Added `keyCode === 229` IME guard, `doc?.body?.classList?.contains('aw-clean')`, and `try/catch` around `doc.querySelector(...)` in `shouldIgnoreOverlookHotkey`.
3. **Ref-counted stylesheet replacing raw inline `cssText`, bare-`/` caption/toast clearance, 4-selector Clean View & `390x844` mobile clamp (`boot.ts`):**
   - Exported `OVERLOOK_HUD_STYLE_ID` and `OVERLOOK_HUD_CSS` with ref-counted `<style>` acquire/release (gracefully no-op on minimal stub docs without `head`/`getElementById`, removed cleanly on `detach()`).
   - Replaced raw inline `btn.style.cssText` with `button.aw-overlook-btn` + `.aw-area button.aw-overlook-btn` (keeping docked placement static above `telemetry-notice` without fighting CSS).
   - Added standalone upward clearance (`:where(body:has(...)) > button.aw-overlook-btn`: `bottom: 16 -> 116 -> 148 -> 168 -> 196px`) for bare-`/` `.aw-p-audio-captions` and `.aw-toast.aw-show`, 4-selector Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`), post-base `@media (max-width: 600px)` mobile clamp (`>= 36px` touch height, `0 px` horizontal overflow), `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, and state-matched `@media (forced-colors: active)` (zero `!important`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/overlooks`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/overlooks/boot.test.ts` 8/8 + `src/skeleton/bundle-diet.test.ts` 3/3): **2/2 files, 11/11 PASS (`980 ms`)**
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/overlooks/boot.browser.test.ts`): **1/1 file, 3/3 PASS (`36 ms`, docked `.aw-bottom-right`, standalone `16 -> 116 -> 196px` `0 px` overlap vs bare-`/` audio-captions & toast, `390x844` mobile `0 px` overflow & `>= 36px` height, `body.aw-clean` hide & style cleanup)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,166` modules, `1.14 s`)**
