# 2026-12-10 — Scale Guide v2 (Compass `+8 px` clearance, 3-tier top-center yield stack, 4-selector Clean View, `390x844` mobile clamp, `forced-colors` & O'Neill Option B `3L+3W` honesty)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`, PR `#94`)
- **Branch:** `antigravity/feat-scale-guide-v2-yield-clean-optionb-mobile`
- **Scope (`7` files):**
  - `apps/web/src/scale-guide/math.ts`
  - `apps/web/src/scale-guide/overlay.ts`
  - `apps/web/src/scale-guide/boot.ts`
  - `apps/web/src/scale-guide/math.test.ts`
  - `apps/web/src/scale-guide/boot.test.ts`
  - `apps/web/src/scale-guide/overlay.browser.test.ts`
  - `docs/log/2026-12-10-feat-scale-guide-v2-yield-clean-optionb-mobile.md`

## What changed

1. **Compass overlap fix & 3-tier top-center yield stack (`overlay.ts`):**
   - Moved standalone `.aw-scale-guide-bar` from `top: 52px` (which overlapped bare-`/` Compass `12..56px` by `4 px`) to `top: 64px` (`+8 px` clear).
   - Added strictly increasing bare `body:has(...) .aw-scale-guide-bar` yield tiers (`(0,3,1)` `108px` -> `(0,5,1)` `152px` -> `(0,7,1)` `196px`) covering `.aw-oneill-pill`, `.aw-first-light`, `.aw-live-presence`, and `.aw-mcpc-trigger`.
2. **4-selector Clean View, `390x844` mobile clamp, `forced-colors` & IME guard (`overlay.ts`, `boot.ts`):**
   - Exported `SCALE_GUIDE_CSS` and added 4-selector Clean View CSS (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`) hiding both `.aw-scale-guide-svg` and `.aw-scale-guide-bar` immediately without waiting for `rAF`.
   - Added `doc.body?.classList?.contains('aw-clean')` to both `syncVisibility()` and `shouldIgnoreScaleGuideHotkey`, plus `keyCode === 229` IME composition guard.
   - Added `box-sizing: border-box`, post-base `@media (max-width: 600px)` clamp (`max-width: calc(100vw - 16px)`, `>= 32px` button tap target), `@media (prefers-reduced-motion: reduce)`, and state-matched `@media (forced-colors: active)` (`Canvas`/`CanvasText`/`ButtonFace`/`ButtonText`/`Highlight`/`HighlightText`, zero `!important`).
3. **`26/26` live generators (`Object.hasOwn`-safe) & O'Neill Option B `3L+3W` honesty (`math.ts`):**
   - Exported `SCALE_GUIDE_GENERATOR_LABELS` covering all 26 live registered generators (`listWorldGenerators()`), `Object.hasOwn`-safe `hasCuratedScaleGuideGenerator`, and `formatScaleGuideGeneratorLabel` (closing prototype-key leaks with deterministic `27+` fallback).
   - Exported `resolveScaleGuideOptionBPairs` resolving even `bands: 6`, odd `bands: 3`, and omitted/non-finite `bands` on `ends === 'caps'` + case-insensitive `oneill-banded-v1` to `3` pairs (`3L+3W`), while honoring explicit Option A (`bands <= 1 -> 0`) and open rings (`0`).
   - Added `optionBBandPairs` and `habitableLandFraction` (`0.5` on Option B vs `1` otherwise) to `RingScaleSummary` so Option B habitable area honestly reflects the 50% solid Land Strips and prefixes `O'Neill 3L+3W · ` in the headline.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/scale-guide`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/scale-guide/{math,boot}.test.ts` 8/8 + `src/skeleton/bundle-diet.test.ts` 3/3): **3/3 files, 11/11 PASS (`1.15 s`)**
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/scale-guide/overlay.browser.test.ts`): **1/1 file, 3/3 PASS (`26 ms`, `1440x900` 3-tier `64 -> 108 -> 152 -> 196px` `0 px` overlap vs Compass + Share/`? Help`/`⚙ Options`, `390x844` mobile `0 px` overflow & `>= 32px` button height, `body.aw-clean` immediate CSS hide on bar & SVG)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,165` modules, `1.41 s`)**
