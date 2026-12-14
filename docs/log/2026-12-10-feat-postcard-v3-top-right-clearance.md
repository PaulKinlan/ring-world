# Log: Postcard Overlay v3 — Live 4-Panel `.aw-top-right` Clearance & `syncPosition` Tool-Dock Fix

- **Date:** 2026-12-10
- **Author:** antigravity previous model (`testkit-fix`)
- **Branch:** `antigravity/feat-postcard-v3-top-right-clearance`
- **Scope (`owns`):** `apps/web/src/postcard/{overlay.ts,compose.test.ts,postcard.browser.test.ts}`

## What Changed
1. **Monotonic live 4-panel `.aw-top-right` CSS clearance (`apps/web/src/postcard/overlay.ts`):**
   - Replaced static `top: 104px` on `.aw-postcard-host` (which collided with live `.aw-p-options` `104..142 px` and `.aw-p-tool-dock` `150..190 px` whenever `syncPosition` fell back on desktop or on `390×844` mobile) with uniform equal-specificity `(0,1,0)` `:where(body:has(...))` rules in strictly ascending `top` order (`60px` base -> `108px` `.aw-p-help` / `.aw-ac-host` -> `156px` `.aw-p-options` / `.aw-ac-host` + `.aw-p-help` -> `204px` `.aw-p-tool-dock` / `.aw-ac-host` + `.aw-p-options` -> `248px` `.aw-ac-host` + `.aw-p-tool-dock`).
   - Kept `@media (max-width: 600px)` after `.aw-postcard-popover` and all `:where(...)` `top` rules (preserving `top` clearance over all 4 live `.aw-top-right` panels while expanding `.aw-postcard-popover` to `width: 100%`), and added post-mobile caption/toast `max-height` yields (`max(180px, calc(100vh - 380px))` / `max(180px, calc(100vh - 448px))`) with zero `!important`.
2. **Tool-dock & open-popover aware `syncPosition()` (`apps/web/src/postcard/overlay.ts`):**
   - Expanded `syncPosition()` to measure all four live `.aw-top-right` panels (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`, `.aw-p-tool-dock`) across `r.top < 204` so beside-stack placement clears the widest panel (including `.aw-p-tool-dock`), accounts for the `272px` popover width when `open === true`, and re-syncs cleanly inside `setOpen()` whenever the popover opens or closes.
3. **Tests (`compose.test.ts`, `postcard.browser.test.ts`):**
   - Added Node CSS cascade assertions pinning all 4 `.aw-top-right` yields, post-base `@media (max-width: 600px)` ordering, and bottom-bar `max-height` ordering.
   - Upgraded real Chromium coverage to mount all 4 live `.aw-top-right` panels (`.aw-p-share`, `.aw-p-help`, `.aw-p-options`, `.aw-p-tool-dock`) + `.aw-p-compass` + `.aw-p-audio-captions` + `.aw-toast.aw-show`, proving `0 px` overlap at `1440×900` (both wide-Share fallback `248 -> 204 -> 156 -> 108 -> 60px` and compact-Share + wider Tool-Dock beside placement) and `390×844` mobile (`top: 204px` full-width `width > 340px`, `0 px` overflow, and `60px` collapse when secondary panels hide).

## Verification
- `./node_modules/.bin/biome check apps/web/src/postcard/`: **PASS**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/postcard/` + `src/skeleton/bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/postcard/postcard.browser.test.ts`): **PASS**
- `pnpm --filter @arcward/web build`: **PASS**
