# Log: Ring Mini-Map v5 — Mobile/Tablet 4-Panel `.aw-top-right` Clearance & Option A `bands: 1` Fix

- **Date:** 2026-12-10
- **Author:** antigravity previous model (`testkit-fix`)
- **Branch:** `antigravity/feat-ring-minimap-v5-mobile-optionb`
- **Scope (`owns`):** `apps/web/src/ring-minimap/{boot.ts,diagram.ts,ring-minimap.test.ts,ring-minimap.browser.test.ts}`

## What Changed
1. **Fixed `-196 px` mobile off-screen placement & tablet `.aw-top-right` collision (`apps/web/src/ring-minimap/boot.ts`):**
   - Exported `RING_MINIMAP_CSS` and preserved desktop (`> 980px`) placement (`top: 112px; right: 372px;` clear to the left of wide Share/Help/Options/Tool-Dock).
   - Added `@media (max-width: 980px)` switching `.aw-rm-root` to `right: 12px; top: 60px;` with monotonic equal-specificity `(0,1,0)` `:where(body:has(...))` downward clearance (`108px` `.aw-p-help` / single center pill -> `152px` dual center pills -> `156px` `.aw-p-options` -> `204px` `.aw-p-tool-dock`) so tablet (`820×820`) never collides with center pills or `.aw-top-right`.
   - Added post-base `@media (max-width: 600px)` full-width layout (`left: 12px; right: 12px; max-width: calc(100vw - 24px);`, `.aw-rm-card { width: 100%; }`) preserving all monotonic `top` yields so `390×844` mobile stays 100% on-screen (`0 px` overflow, fixing the prior `-196 px` off-screen shift!) and clears all 4 live `.aw-top-right` panels.
   - Moved caption/toast `max-height` yields (`max(180px, calc(100vh - 380px))` / `max(180px, calc(100vh - 448px))`) after `@media (max-width: 600px)` so open cards stay clear of `.aw-toast.aw-show` and `.aw-p-audio-captions` at `top: 204px`, and added `.aw-ui.aw-clean .aw-rm-root` to the Clean View selector block (zero `!important`).
2. **Fixed explicit Option A `bands: 1` bypass & case-insensitive generator lookup (`apps/web/src/ring-minimap/diagram.ts`):**
   - `resolveCylinderBandPairs` previously fell through `raw >= 2` to `if (spec.generator === 'oneill-banded-v1') return 3`, falsely reporting Option B `3L+3W` when an explicit Option A `bands: 1` (or `bands: 0`) was provided on `oneill-banded-v1`. It now returns `0` for any finite `bands < 2` and defaults to `3` pairs only when `bands` is omitted/non-finite on `ends === 'caps'` + case-insensitive trimmed `oneill-banded-v1`.
   - Updated `resolveGeneratorDisplayName` to match `listWorldGenerators()` case-insensitively across all `26/26` live generators.
3. **Tests (`ring-minimap.test.ts`, `ring-minimap.browser.test.ts`):**
   - Pinned CSS cascade invariants, explicit Option A `bands: 1`/`0`, case-insensitive `oneill-banded-v1`, open-ring `0`, and case-insensitive generator display name in Node unit tests.
   - Extended the real Chromium test across `1440×900`, `820×820`, and `390×844` mounting all 4 live `.aw-top-right` panels (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`, `.aw-p-tool-dock`) + `.aw-p-compass` + `.aw-p-audio-captions` + `.aw-toast.aw-show` (`0 px` overlap throughout).

## Verification
- `./node_modules/.bin/biome check apps/web/src/ring-minimap/`: **PASS**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/ring-minimap/ring-minimap.test.ts` + `src/skeleton/bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/ring-minimap/ring-minimap.browser.test.ts`): **PASS**
- `pnpm --filter @arcward/web build`: **PASS**
