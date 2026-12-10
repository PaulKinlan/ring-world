# 2026-12-10 — Soaring HUD v6: Prototype-Safe Biome Lookup, Option B/Extreme-Tile Hardening, `.aw-p-tool-dock` Yield & `390×844` Mobile Clamp

**Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-soaring-hud-v6-proto-optionb-tooldock-mobile`
**Scope:** Strictly `apps/web/src/soaring-hud/{biome-thermals.ts,model.ts,boot.ts,soaring-hud.test.ts,soaring-hud.browser.test.ts}` + this log. Zero edits to `packages/core`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **Prototype-key safety & case-insensitive biome lookup (`apps/web/src/soaring-hud/biome-thermals.ts`)**
   - Exported `hasCuratedSoaringBiomeGenerator(slug)` using `Object.hasOwn(SOARING_BIOME_THERMALS, key)`.
   - Normalized `spec.generator` via `.trim().toLowerCase()` and switched `resolveSoaringBiomeThermalContext` to `Object.hasOwn` lookup, closing `'toString'` / `'constructor'` / `'__proto__'` prototype-key leaks and matching mixed-case generator slugs cleanly.

2. **`NaN` Option B normalization, overflow-safe `ts0` wrap & event-payload prototype guards (`apps/web/src/soaring-hud/model.ts`)**
   - Updated `resolveSoaringOneillBandPairs` so omitted or non-finite (`NaN`) `bands` on `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` resolves to `3` pairs (`3L+3W`), while explicit Option A (`bands < 2`, e.g. `bands: 1`) and open rings (`ends !== 'caps'`) always return `0`.
   - Added overflow-safe `wrapSoaringAbsS(pos, circ)` in `resolveSoaringOneillStrip` so extreme tile indices (`ts0 = 1e305`) wrap cleanly via `TILE_BASE_M` instead of overflowing to `"Glass Window Strip NaN/3"`.
   - Hardened both `parseCraftEnvelopeEventDetail` and `parseSystemSpaceRenderDetail` with `Object.hasOwn` reads across every field so inherited prototype properties cannot spoof live flight-envelope or system-space HUD banners.

3. **`.aw-p-tool-dock` bottom yield, `390×844` mobile clamp & CSS cascade hygiene (`apps/web/src/soaring-hud/boot.ts`)**
   - Added `.aw-p-tool-dock:not([hidden])` to the monotonic equal-specificity `body:where(:has(...)) .aw-sh-root` bottom yield stack (`68px` alone, `112px` with toast/captions, `162px` with 1 caption pill, `198px` with 2 caption pills, `242px` with toast + 2 caption pills) while preserving all 8 existing bottom-center states (`14..198px`).
   - Added `box-sizing: border-box`, pill ellipsis clamping (`max-width: calc(100vw - 24px)`), `overflow-wrap: anywhere`, and post-base `@media (max-width: 600px)` clamp (`width/max-width: calc(100vw - 24px); max-height: calc(100dvh - 180px); padding: 9px 10px;`).
   - Kept Clean View 5-selector hide intact and moved `@media (forced-colors: active)` last with zero `!important` and zero hex/rgba literals.

4. **Unit & Real Chromium Verification (`soaring-hud.test.ts`, `soaring-hud.browser.test.ts`)**
   - Added Node tests for prototype keys (`'toString'`, `'constructor'`, `'__proto__'`, `'valueOf'`), mixed-case generator slugs, `NaN` `bands` + uppercase `' ONEILL-BANDED-V1 '`, `ts0 = 1e305` finite strip resolution, prototype-spoofed craft/system-space payloads, and CSS cascade invariants.
   - Added real Chromium `390×844` test verifying `.aw-p-tool-dock` yield (`68px` alone, `112px` with toast, `0 px` overlap), `0 px` horizontal overflow of expanded panel & pill, and `body.aw-clean` hiding.

## Verification

- `biome check apps/web/src/soaring-hud/`: **5 files, 0 errors, 0 warnings**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/soaring-hud/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 13/13 PASS (`926 ms`)**
- `@arcward/web` Chromium Vitest (`src/soaring-hud/soaring-hud.browser.test.ts`): **1/1 file, 5/5 PASS (`30 ms`)** (`1440×900` + `390×844` mobile `.aw-p-tool-dock` yield & `0 px` overflow)
- `vite build` (`apps/web`): **PASS (`2,166` modules, `1.18 s`)**
