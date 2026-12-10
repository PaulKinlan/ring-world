# 2026-12-10 — Starship Hangar v2 Hardening (`apps/web/src/starship-hangar/**`)

**Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)  
**Branch:** `antigravity/feat-starship-hangar-v2-optionb-proto-isolation-mobile`

## What changed

Hardened `?flags=starship-hangar` (`apps/web/src/starship-hangar/**`) across O'Neill Option B bookmark safety, modal & Clean View detection, live event & teardown fault isolation, and mobile/caption CSS layout:

1. **Defaulted Option B pair normalization, 12-pair cap, label hygiene & full ARIA modal guard (`apps/web/src/starship-hangar/model.ts`):**
   - Exported `MAX_HANGAR_OPTION_B_PAIRS = 12`, `MAX_HANGAR_LABEL_CHARS = 96`, `sanitizeHangarLabel`, `resolveHangarOptionBBandPairs`, and `isHangarCleanViewActive`.
   - Updated `resolveSafeBookmarkAbsS` to normalize both explicit (`bands >= 2`, even/odd capped at `12`) and defaulted/non-finite `oneill-banded-v1` cylinders (`-> 3` pairs) so scenic teleport bookmarks never land inside transparent Option B glass bays (preserving open rings and Option A `bands < 2`).
   - Wrapped `sectorOf(spec, pos)` in `try/catch` and sanitized `ringName` against C0/DEL/C1 control characters and unbounded lengths.
   - Upgraded `hasForeignModalDialog` to scan all `[aria-modal="true"]:not([hidden])` elements via `querySelectorAll` (preventing own-dialog shadowing of a foreign ARIA modal) and checked `body.aw-clean` via `isHangarCleanViewActive`.
2. **Prototype-safe overdrive listener, fault-isolated view/obs/stop & mobile/caption CSS (`apps/web/src/starship-hangar/boot.ts`):**
   - Guarded `onOverdriveEvent` against arrays and prototype-inherited `active`/`tier` properties via `Object.hasOwn`.
   - Wrapped `readCurrentView`/`readLiveView` in `readViewAltM`, `obs.event` calls, and every teardown step inside `stop()` in `try/catch` so throwing callbacks never leak DOM or `<style>`.
   - Checked `if (stopped) return null` after `await copyText(url)` in `copyBookmarkUrl`.
   - Upgraded `createDialogEscapeGuardDoc` to use `querySelectorAll` for `[aria-modal="true"]` and guarded Escape & trigger focus restoration against `body.aw-clean`.
   - Updated `STARSHIP_HANGAR_CSS` to `100dvh`, `overscroll-behavior: contain`, `overflow-wrap: anywhere`, added `body.aw-clean` and `dialog.aw-hangar-dialog` Clean View rules, added `@media (max-width: 600px), (max-height: 560px)` responsive grids + `min-height: 36px` touch targets, and added `:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show))` dialog height yields (zero `!important`, `@media (forced-colors: active)` and Clean View preserved at the end).
3. **Tests:**
   - Added v2 unit tests in `apps/web/src/starship-hangar/starship-hangar.test.ts` and real Chromium assertions (`body.aw-clean` on host + dialog, `390×844` `0 px` horizontal overflow, `>= 36 px` mobile buttons, live `.aw-p-audio-captions` `max-height` yield) in `apps/web/src/starship-hangar/starship-hangar.browser.test.ts`.

## Verification

- `biome check apps/web/src/starship-hangar/`: 5 files, 0 issues
- `node tools/check/src/cli.ts`: 17/17 PASS
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`src/starship-hangar/ src/skeleton/bundle-diet.test.ts`): 2/2 files, 10/10 PASS (`861 ms`)
- `@arcward/web` real Chromium (`--project chromium-isolated src/starship-hangar/starship-hangar.browser.test.ts`): 1/1 PASS (`33 ms`)
- `vite build` (`apps/web`): PASS (`2,178` modules, `1.11 s`)
