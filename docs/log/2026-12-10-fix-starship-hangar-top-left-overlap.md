# 2026-12-10 — Fix Starship Hangar Top-Left Bare-`/` HUD Overlap

Tool/model: `[antigravity gemini-4-neon]` (`visual-qa`)

## Root Cause
During live Chrome Apple Metal 3 visual regression testing on `/?flags=starship-hangar,photo-studio&t=0.42` (`1440x900`), `.aw-hangar-host` (`apps/web/src/starship-hangar/boot.ts`) sat at fixed `left: 14px; top: 204px;` (yielding only to `.aw-sky-patrol-hud` at `224px`). On bare `/`, the expanded `.aw-p-ring-picker` panel (`top: 12..208`) and `.aw-p-controls-hint` (`top: 216..309`) occupy the top-left rail, causing `.aw-hangar-host` to overlap both panels (`ix = 264, iy = 4` on `ring-picker`; `ix = 264, iy = 46` on `controls-hint`, covering the "Look up" prompt).

## Fix
- **`apps/web/src/starship-hangar/boot.ts` (`STARSHIP_HANGAR_CSS`):**
  - Preserved the isolated `top: 204px;` base dock and `body:has(.aw-sky-patrol-hud:not([hidden])) .aw-hangar-host { top: 224px; }` behavior.
  - Added additive CSS custom-property `:has()` yield rules when `.aw-p-ring-picker:not([hidden]) > .aw-body:not([hidden])` is expanded (`top: min(calc(236px + var(--aw-hangar-controls-off, 0px) + var(--aw-hangar-tour-off, 0px) + var(--aw-hangar-orrery-off, 0px) + var(--aw-hangar-sky-off, 0px)), calc(100dvh - 72px))`), yielding cleanly below `.aw-p-ring-picker`, `.aw-p-controls-hint` (`+108px` -> `344px`), `.aw-sky-patrol-hud` (`+20px`), `[data-tour="bar"]` (`+120px`), and `[data-orrery="panel"]` (`+118px`).
- **`apps/web/src/starship-hangar/starship-hangar.test.ts`:**
  - Added CSS assertions verifying all bare-`/` left-rail `:has()` yield selectors exist in `STARSHIP_HANGAR_CSS`.
- **`apps/web/src/starship-hangar/starship-hangar.browser.test.ts`:**
  - Added real Chromium layout assertions verifying `.aw-hangar-host` shifts cleanly to `236px` (expanded `ring-picker`), `344px` (`+ controls-hint`), `364px` (`+ sky-patrol-hud`), `464px` (`+ Tour`), `462px` (`+ Orrery`), and returns to `204px` when `ring-picker > .aw-body` collapses.

## Verification
- `./node_modules/.bin/biome check apps/web/src/starship-hangar/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/starship-hangar/ src/skeleton/bundle-diet.test.ts`: **2/2 files, 10/10 PASS (`1.48 s`)**
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/starship-hangar/starship-hangar.browser.test.ts`: **1/1 file, 1/1 PASS (`26 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.19 s`)**
- **Live Chrome Apple Metal 3 (`1440x900`, `/?flags=starship-hangar,photo-studio&t=0.42`, verified by eye):**
  - `.aw-p-ring-picker`: `top 12..208`, `.aw-p-controls-hint`: `top 216..309`, `.aw-hangar-host`: `top 344..402` (`35 px` clean clearance)
  - **`overlaps = 0`**, **`console/page errors = 0`**, **`60 fps`**.
