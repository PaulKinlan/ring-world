# 2026-12-10 — Fix Scale Guide Top-Center Overlap with Habitat Telemetry & Ring Atlas Pills

Tool/model: `[antigravity gemini-4-neon]` (`visual-qa`)

## Root Cause
During live Chrome Apple Metal 3 visual regression testing on `/?flags=habitat-telemetry,soaring-hud,scale-guide&t=0.42` (`1440x900`), `.aw-scale-guide-bar` (`apps/web/src/scale-guide/overlay.ts`) sat at `top: 64px; left: 50%;`, overlapping `.aw-ht-pill` (`habitat-telemetry`, `top: 64..94`, `ix = 350, iy = 30`). Its `:has()` yield stack covered `.aw-oneill-pill`, `.aw-first-light`, `.aw-live-presence`, and `.aw-mcpc-trigger`, but omitted `.aw-ht-pill` (`habitat-telemetry`) and `.aw-ra-pill` (`ring-atlas`).

## Fix
- **`apps/web/src/scale-guide/overlay.ts` (`SCALE_GUIDE_CSS`):**
  - Replaced the 14 hardcoded 1/2/3-pill combinations with additive `:has()` custom-property offsets (`--aw-sg-oneill`, `--aw-sg-first-light`, `--aw-sg-live-presence`, `--aw-sg-mcpc`, `--aw-sg-ht`, `--aw-sg-ra`, each `44px`) inside `top: min(calc(64px + ...), calc(100dvh - 56px))`, while keeping `:where(...)` fallback declarations for `108px`/`152px`/`196px` and zero `!important`.
- **`apps/web/src/scale-guide/boot.test.ts`:**
  - Added CSS assertions verifying `body:has(.aw-ht-pill:not([hidden])) .aw-scale-guide-bar` and `body:has(.aw-ra-pill:not([hidden])) .aw-scale-guide-bar`.
- **`apps/web/src/scale-guide/overlay.browser.test.ts`:**
  - Added real Chromium `1440x900` layout assertions verifying `.aw-scale-guide-bar` shifts cleanly from `64px -> 108px` under `.aw-ht-pill` and `108px -> 152px` under `.aw-ht-pill` + `.aw-ra-pill` with `0 px` overlap and returns to `64px` on removal.

## Verification
- `./node_modules/.bin/biome check apps/web/src/scale-guide/`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/scale-guide/ src/skeleton/bundle-diet.test.ts`): **3/3 files, 13/13 PASS (`1.04 s`)**
- Real Chromium Vitest (`--project chromium-isolated src/scale-guide/overlay.browser.test.ts`): **1/1 file, 3/3 PASS (`29 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.67 s`)**
- **Live Chrome Apple Metal 3 (`1440x900`, `/?flags=habitat-telemetry,soaring-hud,scale-guide&t=0.42`, verified by eye):**
  - `.aw-p-compass`: `top 12..53`, `.aw-ht-pill`: `top 64..94`, `.aw-scale-guide-bar`: `top 108..142` (`14 px` clean gap)
  - **`overlaps = 0`**, **`console/page errors = 0`**, **`60 fps`**.
