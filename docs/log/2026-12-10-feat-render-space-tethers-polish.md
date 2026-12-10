# 2026-12-10 — Space Tethers Render Pass Polish (`?flags=space-tethers`, order `352`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-space-tethers-polish`
- **Scope (`6` files):** strictly `packages/render/src/space-tethers/{space-tethers.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`.

## Summary of Changes

1. **Hue-Preserving `NaN`-Safe HDR Cap & Safe `shader-f16` Pre-Cast Clamps (`space-tethers.wgsl`, `pass.ts`):**
   - Replaced all 3 hue-shifting per-channel `clamp(..., stvec3(maxHdr))` clamps in `fsSpaceTether` with a single `NaN`-safe hue-preserving `clampSpaceTetherHdr(rgb, maxHdr)` at a single unified `fsSpaceTether` exit (zero `pow()`, zero derivatives).
   - Clamped `ribbonCol`, `anchorCol`, and `podCol` to `[0, 64]` before casting to `stvec3` (`f16`) in `vsSpaceTether`.
   - Exported `SPACE_TETHERS_SHADER_F16_WGSL` and added `usingF16` alias alongside `useF16` (both reset cleanly in `destroy()`).
2. **O'Neill Option B Defaulted `oneill-banded-v1` + Seam Margin & Multi-Tile Helper (`placement.ts`):**
   - Added `spaceTethersOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` to `3` pairs, `0` on Option A `bands: 1` / open rings), `isSpaceTetherSNormInOneillWindow(ring, sNorm)` (`0.015` structural seam margin), and multi-tile wrap-safe `isSpaceTetherPosInOneillWindow(ring, pos, marginM = SPACE_TETHER_WINDOW_MARGIN_M)` (`pos.ts0 * TILE_BASE_M + pos.s`), wired cleanly into `isExcludedSpaceTetherWindow`.
3. **Safe Numeric WebGPU Bitflags (`pass.ts`, `pass.browser.test.ts`):**
   - Replaced bare `GPUShaderStage.*` and `GPUBufferUsage.*` globals with safe numeric WebGPU bitflags so Node tests run cleanly without global stubs.
   - Preserved unified 5-arg `applySharedColorViewport` on both coalesced and standalone paths inside nested `try / finally` view cleanup, and pinned `pass.usingF16 === hasF16` on Apple Metal 3.

## Verification

- `./node_modules/.bin/biome check packages/render/src/space-tethers/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/space-tethers/` + `src/frame/passes.test.ts`): **2/2 files, 10/10 PASS (`1.09 s`, `200x encode()` `perFrame = 0.0169 ms`, `factor = 1.00`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/space-tethers/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`153 ms`, `0` GPU validation errors, `1080p high` `f16=true`, `sw=false`, `visible=24`, `p50=0.1053 ms`, `p95=0.1196 ms`)**
