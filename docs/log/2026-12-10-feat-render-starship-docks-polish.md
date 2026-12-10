# 2026-12-10 — Starship Docks Render Pass Polish (`?flags=starship-docks`, order `232`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-starship-docks-polish`
- **Scope (`6` files):** strictly `packages/render/src/starship-docks/{starship-docks.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`.

## Summary of Changes

1. **Finite Hue-Preserving HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`starship-docks.wgsl`, `pass.ts`):**
   - Added `STARSHIP_DOCKS_HDR_CAP = 8.0` and `NaN`-safe hue-preserving `clampStarshipDockHdr` at the single `fsStarshipDock` exit so bright approach holograms, beacon strobes, night boost, and metallic specular remain bounded and finite.
   - Clamped `albedo` and `emissive` to `[0, 64]` before casting to `sd_v3` (`f16`) in `vsStarshipDock`.
   - Exported `STARSHIP_DOCKS_SHADER_F16_WGSL`, `STARSHIP_DOCKS_HDR_CAP`, `StarshipDocksPassOptions`, and named `createStarshipDocksPass(options?)`; added `usingF16` alias alongside `usesShaderF16` (both reset in `destroy()`), `enabled` getter, and `reducedMotion` getter.
2. **O'Neill Option B Defaulted `oneill-banded-v1` + Seam Margin & Multi-Tile Helper (`placement.ts`):**
   - Added `starshipDocksOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` to `3` pairs, `0` on Option A `bands: 1` and open rings), `isStarshipDockSNormInOneillWindow(ring, sNorm)` (`0.015` structural seam margin), and multi-tile wrap-safe `isStarshipDockPosInOneillWindow(ring, pos, marginM = 28)` (`pos.ts0 * TILE_BASE_M + pos.s`).
   - Wired `isStarshipDockSNormInOneillWindow` into `packStarshipDocksInto` so landing pads and their `±winMarginM` footprint stay strictly off O'Neill Option B glass window strips.
3. **Unified 5-Arg `applySharedColorViewport` on Standalone & Coalesced Paths + Safe Bitflags (`pass.ts`):**
   - Moved 5-arg `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` outside the `coalesced` branch so BOTH coalesced and standalone (`prepassRan === true`) HiFi-TAA dynamic-resolution passes size cleanly to the internal sub-rect inside nested `try / finally` view cleanup.
   - Replaced bare `GPUShaderStage.*` and `GPUBufferUsage.*` globals with safe numeric WebGPU bitflags so Node tests run cleanly without global stubs.

## Verification

- `./node_modules/.bin/biome check packages/render/src/starship-docks/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/starship-docks/` + `src/frame/passes.test.ts`): **2/2 files, 8/8 PASS (`4.60 s`, CPU pack `0.0714 ms`, `factor = 1.00`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/starship-docks/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`172 ms`, `0` GPU validation errors, `1080p high` `f16=true`, `sw=false`, `drawn=6`, `approaching=1`, `calls=1`, `p50=0.1302 ms`, `p95=0.1344 ms`)**
