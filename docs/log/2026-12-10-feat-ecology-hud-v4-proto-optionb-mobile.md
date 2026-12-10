# 2026-12-10 — Ecology HUD v4 (Option A `bands <= 1` / Open Ring fix, case-insensitive `Object.hasOwn` generator lookup, bare-`/` caption/toast upward clearance & `390x844` mobile clamp)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`, Milestone PR `#95`)
- **Branch:** `antigravity/feat-ecology-hud-v4-proto-optionb-mobile`
- **Scope (`6` files):**
  - `apps/web/src/ecology/flavor.ts`
  - `apps/web/src/ecology/migration-bridge.ts`
  - `apps/web/src/ecology/boot.ts`
  - `apps/web/src/ecology/migration-bridge.test.ts`
  - `apps/web/src/ecology/boot.browser.test.ts`
  - `docs/log/2026-12-10-feat-ecology-hud-v4-proto-optionb-mobile.md`

## What changed

1. **Option A `bands <= 1` & Open Ring Option B bypass fix (`flavor.ts`, `migration-bridge.ts`):**
   - Fixed `resolveEcologyOptionBPairCount` to require `spec?.ends === 'caps'` first (preventing open rings from ever falsely classifying as O'Neill Option B) and honor explicit finite `bands < 2` (`bands: 1` or `0` -> `0`, fixing the Option A bypass on `oneill-banded-v1`).
   - Only when `bands` is omitted or non-finite (`undefined`/`NaN`/`Infinity`) on `ends === 'caps'` does trimmed lowercase `spec.generator === 'oneill-banded-v1'` default to `3` pairs (`3L+3W`).
2. **Case-insensitive `26/26` curated lookup & `Object.hasOwn` prototype safety (`flavor.ts`, `migration-bridge.ts`):**
   - Exported `hasCuratedEcologyGenerator(raw)` (`Object.hasOwn(ECOLOGY_GENERATOR_FLAVORS, key)` with trimmed lowercase normalization) and normalized `resolveEcologyMigrationFlavor` lookups so uppercase/padded generator slugs match curated flavors cleanly while rejecting prototype keys (`toString`, `constructor`, `__proto__`, `valueOf`).
3. **Standalone bare-`/` caption/toast upward clearance, `390x844` mobile clamp & reduced-motion (`boot.ts`):**
   - Added `box-sizing: border-box` and `max-width: min(280px, calc(100vw - 24px))` on `.aw-eco-pill`.
   - Added uniform equal-specificity `:where(body:has(...)) > .aw-eco-pill` upward clearance (`bottom: 64 -> 116 -> 148 -> 168 -> 196px`) for bare-`/` `.aw-p-audio-captions` (1–2 rows) and `.aw-toast.aw-show` without disturbing `.aw-area .aw-eco-pill { position: static; bottom: auto; }`.
   - Added post-base `@media (max-width: 600px)` mobile clamp (`left: 12px; min-width: 0; max-width: calc(100vw - 24px);` + `>= 32px` `.aw-eco-btn` tap target height) and `@media (prefers-reduced-motion: reduce)` (zero `!important`, keeping `@media (forced-colors: active)` last).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/ecology`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/ecology/{boot,migration-bridge,render-bridge}.test.ts` + `src/skeleton/bundle-diet.test.ts`): **4/4 files, 17/17 PASS (`2.48 s`; `42.4 us/poll`, `sampleNow = 0.0362 ms` vs `0.50 ms` budget)**
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/ecology/boot.browser.test.ts`): **1/1 file, 5/5 PASS (`119 ms`, standalone bottom-left `64 -> 116 -> 196px` `0 px` overlap vs bare-`/` audio-captions & toast, `390x844` mobile `0 px` overflow & `>= 32px` button tap target height)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,166` modules, `1.27 s`)**
