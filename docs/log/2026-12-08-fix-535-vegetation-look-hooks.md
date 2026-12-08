# 2026-12-08 — Fix #535: Groundcover & tree vegetation-look hooks (`sunVis` attenuation, wrapped world wind origins, blade-height wind scaling)

**Tool / model:** Antigravity (`gemini-4-neon`)
**Issue:** #535 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-535-vegetation-look-hooks`

## Changes made

1. **Gate ground-cover foliage scattering by star visibility (`packages/render/src/groundcover/pass.ts`)**
   - Updated `GC_LIT_HOOKED` to pass `sunCol * sunVis` into `shadeFoliage(baseLit, alb, N, V, L, sunCol * sunVis, 0.35, sh)`, matching `shadeFoliage`'s contract in `foliage.wgsl` and `trees/pass.ts:170` so full shadow-plate eclipses (`sunVis == 0`) inject zero direct foliage scatter/back-lighting.
2. **Pass CPU-wrapped periodic world wind origins into both passes (`packages/render/src/groundcover/pass.ts`, `packages/render/src/trees/pass.ts`)**
   - `GroundCoverPass`: extended `GroundCoverParams` with `windOrigin: vec4<f32>` (`PARAMS_FLOATS` 260 -> 264, `PARAMS_BYTES` 1040 -> 1056) populated via reusable `wrapWindOriginSU(ctx.origin.absS, ctx.origin.u, this.#windOrigin)`. Both current- and previous-frame blade wind calls now evaluate at `windWorldSU = params.windOrigin.xy + vec2<f32>(bladeS, bladeU)`.
   - `TreePass`: extended `TreeParams` with `windOrigin: vec4<f32>` (`TREE_PARAMS_BYTES` 16 -> 32, `#treeParamsData` 4 -> 8 floats) populated via reusable `wrapWindOriginSU(floorMod(ctx.view.ts0, TILES_PER_WIND_PERIOD) * TILE_BASE_M + ctx.view.s, ctx.view.u, this.#windOrigin)` (exact modulo `WIND_PERIOD_M = 1024 m` even on great rings). Both current- and previous-frame mesh and impostor wind hooks now evaluate `windOffset` at `vec3<f32>(treeParams.windOrigin.x + ds, treeParams.windOrigin.y + du, baseH)`.
   - Keeps wind gust lookup and spatial phase world-locked across camera translations and 1,000 m floating-origin rebases, and coherent between trees and ground cover.
3. **Height-aware ground-cover wind displacement (`packages/render/src/groundcover/pass.ts`)**
   - Switched current- and previous-frame ground-cover wind calls in `GC_WIND_HOOKED` from raw `windOffset(rootPos, 1.0 - lv * lv, angleU, ...)` to `windBladeDisplacement(windWorldSU, bladeHeight, lv, 1.0, angleU, ...)` so short/fading/shoreline-thinned blades taper displacement linearly toward `0` without sinking below the terrain surface.
4. **WebGPU browser regression tests (`packages/render/src/groundcover/pass.browser.test.ts`, `packages/render/src/trees/pass.browser.test.ts`)**
   - Ground cover: verifies `sunVis = 0` produces byte-identical output for bright vs black `sunColor` (`diffPixels === 0`), floating-origin rebases (`r.stats.rebases >= 2`) produce byte-identical output under strong `frame.wind` (`diffPixels === 0`), and short blades (`heightM: 0.08 m`) stay visible above flat terrain under strong wind with `< 50%` the pixel shift of tall (`0.9 m`) blades.
   - Trees: verifies a stationary isolated tree's upper-crown lateral wind shift (`> 1.0 px`) stays invariant (`< 0.25 px` delta) when the camera translates `+8 m` laterally along `+u` under strong cross-wind (`[0, 20, 1.0, 1.7]`).

## Verification & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `biome check packages/render/src/groundcover packages/render/src/trees`: PASS (28 files, 0 issues)
- `tsc --noEmit -p packages/render/tsconfig.json`: PASS
- `@arcward/render` targeted WebGPU tests (`groundcover/pass.browser.test.ts`, `trees/pass.browser.test.ts`, `vegetation-look/`): PASS (`4/4` files, `23/23` tests in 2.28 s; `render-trees` warm encode CPU max `0.085 ms` vs `3 ms` budget)
- Full `pnpm check` (`TURBO_SCM_BASE=origin/main`): verified before marking PR ready.

## Left unfinished

Draft PR opened while sibling PR `#527` (live `ShadowResources` hook wiring in `terrain/pass.ts`, `groundcover/pass.ts`, and `trees/pass.ts`) is still open; will merge `origin/main` cleanly once `#527` lands (or mark ready once `#527` and `main-red` `#549` clear).
