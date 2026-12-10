# 2026-12-10 — Habitat Telemetry v4 (`26/26` live generators, defaulted Option B `3L+3W`, 3-tier top-center yield stack & `390x844` mobile clamp)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`, PR `#92`)
- **Branch:** `antigravity/feat-habitat-telemetry-v4-26gen-mobile`
- **Scope (`5` files):**
  - `apps/web/src/habitat-telemetry/model.ts`
  - `apps/web/src/habitat-telemetry/boot.ts`
  - `apps/web/src/habitat-telemetry/habitat-telemetry.test.ts`
  - `apps/web/src/habitat-telemetry/habitat-telemetry.browser.test.ts`
  - `docs/log/2026-12-10-feat-habitat-telemetry-v4-26gen-mobile.md`

## What changed

1. **`26/26` live world generator parity & prototype-pollution fix (`model.ts`):**
   - Exported `HABITAT_GENERATOR_LABELS` covering all 26 registered generators (`listWorldGenerators()`, adding `badlands-hoodoos-v1`, `bioluminescent-fjords-v1`, `glacial-lagoons-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, `redwood-calderas-v1`, and `sea-stacks-v1` while retaining legacy aliases `oneill-valley-v1` and `rama-sea-v1`).
   - Replaced bare bracket lookup in `formatGeneratorLabel` with `Object.hasOwn(HABITAT_GENERATOR_LABELS, clean)` and exported `hasCuratedHabitatGenerator`, closing the prototype-key leak (`toString`, `constructor`, `__proto__`, `valueOf`) while preserving deterministic `27+` fallback formatting.
2. **Defaulted Option B `3L+3W` (`model.ts`):**
   - Updated `cylinderBandPairs` (and widened `resolveHabitatModeLabel`, `resolveStripBadge`, `computeStripSeamProximityM`) so omitted or non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` (case-insensitive) resolves to `3` pairs (`3L+3W`), while honoring explicit Option A (`bands <= 1 -> 0`) and open rings (`0`).
3. **3-tier top-center yield stack, 4-selector Clean View, `390x844` mobile clamp & `forced-colors` parity (`boot.ts`, `model.ts`):**
   - Extended top-center yield CSS with strictly increasing bare `body:has(...) .aw-ht-root` tiers (`(0,3,1)` `108px` -> `(0,5,1)` `152px` -> `(0,7,1)` `196px`) covering `.aw-oneill-pill`, `.aw-first-light`, `.aw-live-presence`, and `.aw-mcpc-trigger` (zero `!important`).
   - Added `body.aw-clean .aw-ht-root` to CSS and `doc.body?.classList?.contains('aw-clean')` / `doc.documentElement?.classList?.contains('aw-clean')` guards to both `isHtCleanViewActive` and `shouldToggleHabitatTelemetry`.
   - Added `box-sizing: border-box` on `.aw-ht-root`, `.aw-ht-pill`, and `.aw-ht-strip`, plus post-base `@media (max-width: 600px)` mobile clamp (`max-width: calc(100vw - 16px)` wrapping pill, `calc(100vw - 20px)` scrollable strip, `>= 32px` tap targets) and state-matched `@media (forced-colors: active)` (`Canvas`/`CanvasText`/`ButtonFace`/`ButtonText`/`Highlight`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/habitat-telemetry`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/habitat-telemetry/habitat-telemetry.test.ts` 7/7 + `src/skeleton/bundle-diet.test.ts` 3/3): **2/2 files, 10/10 PASS**
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/habitat-telemetry/habitat-telemetry.browser.test.ts`): **1/1 file, 2/2 PASS (`21 ms`, 3-tier `64 -> 108 -> 152 -> 196px` `0 px` overlap vs Compass + wide `340px` Share/`? Help`/`⚙ Options`, `390x844` mobile `0 px` overflow & `>= 32px` pill height, `body.aw-clean` hide & hotkey block)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,159` modules, `1.27 s`)**
