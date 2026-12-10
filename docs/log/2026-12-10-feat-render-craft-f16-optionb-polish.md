# Session log: 2026-12-10 — Core Bare-`/` Personal Craft & Cockpit Canopy Render Pass Polish (`packages/render/src/craft/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-craft-polish`
- **Scope:** Strictly inside `packages/render/src/craft/**` (`craft.wgsl`, `pass.ts`, `craft.test.ts`, `pass.browser.test.ts`) + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, any other render pass, prior logs, or `pnpm-lock.yaml`.

## What was fixed and polished

1. **Real Apple Metal 3 `shader-f16` HDR & star-radiance overflow fix (`craft.wgsl`):**
   - Previously `vsFrame` multiplied unsanitized `frame.sunColor.rgb` / `frame.sunDir.w`, `shadeCraftMetal` cast `sunKey`, `skyFill`, `groundBounce`, and `baseAlbedo` directly to `cvec3` (`f16`, max `65504`), and `hdrClampCraft` computed `(+Inf) * (2.6 / +Inf) = NaN` and failed to sanitize `NaN`.
   - Added explicit `NaN` (`x == x`) & `[0, 1e20]` sanitization on `frame.sunDir.w` and `frame.sunColor.rgb` in `vsFrame`.
   - Upgraded `hdrClampCraft(rgb: vec3<f32>) -> vec3<f32>` (`const CRAFT_HDR_CAP: f32 = 2.6`) with `NaN` sanitization, `[0, 1e20]` finite clamping, and hue-preserving `CRAFT_HDR_CAP / peak` normalization.
   - Pre-clamped `baseH` (`[0, 4]`) and `sunKeyH`/`skyFillH`/`groundH` (`[0, 64]`) before `cvec3(...)` casts in `shadeCraftMetal` so Apple Metal 3 `shader-f16` catchlights and bevels never overflow `65504` (zero `pow()`, zero derivatives, ordered `smoothstep`).
2. **O'Neill Option B glass-bay ground-wash & spray suppression (`pass.ts`):**
   - Exported `CRAFT_ONEILL_SEAM_MARGIN = 0.015`, zero-alloc `craftOneillBandPairCount(ring)` (normalizing explicit `>= 2` and omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` to `3` pairs / `3L + 3W`, while keeping open rings & Option A `bands <= 1` at `0`), and multi-tile `isCraftPosInOneillWindow(ring, pos)` (`absS(pos)` + `floorMod`, seam margin).
   - Wired glass-bay checks into `CraftPass.encode()` so flying low over O'Neill Option B structural glass suppresses phantom `overWater` spray, ground-wash dust, and positive-alpha dust/spray puffs while preserving canopy framing, Mach glow, orbital wake, and negative-alpha aerodynamic slipstream ribbons.
3. **Zero-byte steady-state / `reducedMotion` GPU upload deduplication & safe WebGPU bitflags (`pass.ts`):**
   - Replaced all 5 bare `GPUShaderStage.*` / `GPUBufferUsage.*` globals in `pass.ts` with safe numeric WebGPU bitflag fallbacks so Node/SSR unit tests run with zero global WebGPU enum stubs.
   - Added zero-allocation `#lastUploadedUniforms` / `#lastUploadedTrails` deduplication and `get lastUploadedBytes(): number` so steady-state `reducedMotion` frames upload **`0` bytes** (`writeBuffer` skipped).
   - Added `get lastUsedF16(): boolean` mirror alongside `usingF16` (committed after async `initGen` guard and reset cleanly in `destroy()`) and upgraded `createCraftPass(opts?: CraftPassOptions)` to accept pass options while keeping default `RenderPassFactory` compatibility.

## Verification & measurements

- **Static checks & linting:**
  - `./node_modules/.bin/biome check packages/render/src/craft/`: **13 files, 0 issues**
  - `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
  - `node tools/check/src/cli.ts`: **17/17 PASS**
- **Node unit tests (`vitest --project node src/craft/ src/frame/passes.test.ts`):**
  - **5/5 files, 27/27 tests PASS** (`2.41 s`, zero WebGPU global stubs on `CraftPass` test, `craft-particles-wasm = 0.53 us`, `craft-lookahead = 6.24 us`).
- **Real Apple Metal 3 WebGPU browser tests (`vitest --project chromium-isolated src/craft/pass.browser.test.ts`):**
  - **1/1 file, 4/4 tests PASS** (`894 ms`, `usingF16 = true`, `lastUsedF16 = true`, `sw = false`, `0` GPU validation errors):
    - Extreme `1e6` star radiance (`[1e6, 5e5, 2.5e5]`) & poisoned `NaN`/`+Inf`/`-100` `sunColor` + `NaN` `sunVis` on `rgba16float` with `shader-f16`: `100%` finite non-negative pixels `<= 2.65`, `lastUploadedBytes === 0` on steady-state `reducedMotion`.
    - Worst-case 60-instance ship encode: **`best = 0.0250 ms`, `normalised = 0.0250 ms`** (budget `< 0.250 ms`).
