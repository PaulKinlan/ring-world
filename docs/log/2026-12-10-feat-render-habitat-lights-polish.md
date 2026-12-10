# 2026-12-10 — Habitat Lights Render Pass Polish (`?flags=habitat-lights`, order `292`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-habitat-lights-polish`
- **Scope (`6` files):** strictly `packages/render/src/habitat-lights/{habitat-lights.wgsl,placement.ts,pass.ts,pass.test.ts,pass.browser.test.ts}` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`.

## Summary of Changes

1. **Hue-Preserving `NaN`-Safe HDR Cap & Safe `shader-f16` Lifecycle (`habitat-lights.wgsl`, `pass.ts`):**
   - Added `HABITAT_LIGHTS_HDR_CAP = 2.4` and `NaN`-safe hue-preserving `clampHabitatLightHdr` replacing the hue-shifting per-channel `min(..., 2.4)` in `vsHabitatLight` (keeping `hlvec3` pre-cast values bounded `[0, 2.4]`) and capping the single `fsHabitatLight` exit (`core + halo` peak).
   - Exported `HABITAT_LIGHTS_SHADER_F16_WGSL`, `HABITAT_LIGHTS_HDR_CAP`, `HabitatLightsPassOptions`, and named `createHabitatLightsPass(options?)`; added race-free `usingF16` (committed strictly after both `#destroyed || token !== this.#initToken` guards and reset in `destroy()`), `enabled` getter, and `reducedMotion` getter.
2. **O'Neill Option B Defaulted `oneill-banded-v1` + Seam Margin & Multi-Tile Helper (`placement.ts`):**
   - Added `habitatLightsOneillBandPairCount(ring)` (normalizing explicit `bands >= 2` and omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` to `3` pairs, `0` on Option A `bands: 1` / open rings), `isHabitatLightSNormInOneillWindow(ring, sNorm)` (`0.015` structural seam margin), and multi-tile wrap-safe `isHabitatLightPosInOneillWindow(ring, pos, marginM = 28)` (`pos.ts0 * TILE_BASE_M + pos.s`), wired into `isExcludedWindowStrip`.
3. **Safe Numeric WebGPU Bitflags & Shared Software-Adapter Detection (`pass.ts`, `pass.browser.test.ts`):**
   - Replaced bare `GPUShaderStage.VERTEX` / `GPUBufferUsage.*` globals with safe numeric WebGPU bitflags so Node tests run cleanly without global stubs.
   - Switched `pass.browser.test.ts` to shared `isSoftwareWebGpuAdapter(adapter)` and pinned `pass.usingF16 === hasF16`.

## Verification

- `./node_modules/.bin/biome check packages/render/src/habitat-lights/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/habitat-lights/` + `src/frame/passes.test.ts`): **2/2 files, 8/8 PASS (`1.77 s`, CPU pack `0.1471 ms`, `factor = 1.00`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/habitat-lights/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`138 ms`, `0` GPU validation errors, `1080p high` `f16=true`, `sw=false`, `drawn=209`, `calls=1`, `p50=0.1008 ms`)**
