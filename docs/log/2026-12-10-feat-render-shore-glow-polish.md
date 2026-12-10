# 2026-12-10 — M3 Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow Polish (`?flags=shore-glow`, order `290`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `@waterfalls`
- **Branch:** `antigravity/feat-render-shore-glow-polish`
- **Scope (`7` files, strictly inside `packages/render/src/shore-glow/**` + this log):**
  - `packages/render/src/shore-glow/types.ts`
  - `packages/render/src/shore-glow/model.ts`
  - `packages/render/src/shore-glow/shore-glow.wgsl`
  - `packages/render/src/shore-glow/pass.ts`
  - `packages/render/src/shore-glow/pass.test.ts`
  - `packages/render/src/shore-glow/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-shore-glow-polish.md`

## Summary of Changes

1. **Hardware `shader-f16` (`sgf16`/`sgvec3`) + Automatic `f32` Fallback (`shore-glow.wgsl`, `pass.ts`, `types.ts`):**
   - Added `buildShoreGlowShaderWgsl(useF16)`, `SHORE_GLOW_SHADER_WGSL`, and `SHORE_GLOW_SHADER_F16_WGSL`, selecting `shader-f16` automatically via `deviceHasShaderF16(device)` and exposing `usingF16` / `lastUsedF16` (both reset cleanly in `destroy()`).
   - Replaced global `GPUShaderStage`/`GPUBufferUsage` lookups with safe numeric WebGPU bitflags (`GPU_STAGE_VERTEX`, `GPU_STAGE_FRAGMENT`, `GPU_BUF_UNIFORM`, `GPU_BUF_COPY_DST`).
   - Kept vertex frustum projection, depth reconstruction (`unprojectReversedZ`), ring curvature (`ringCurvH`, `worldH`), distance (`dist2`, `distM`), procedural noise/hash coordinates (`wx`, `wy`, `sgHash21`, `sgVnoise2`), and wave phases strictly in `f32`, scoping `sgf16`/`sgvec3` strictly to bounded final color blending and HDR capping.
2. **Hue-Preserving HDR Cap & WGSL Safety (`shore-glow.wgsl`, `types.ts`, `pass.test.ts`):**
   - Exported `SHORE_GLOW_HDR_CAP = SHORE_GLOW_MAX_LUMA` (`0.42`) and replaced channel-clipping `min()` in `shore-glow.wgsl` with `sgClampHdr(rawCol, cap)` so bright breaking crests preserve cyan-teal chroma instead of desaturating toward white.
   - Guarded every dynamic `smoothstep` upper bound (`max(maxDistM, 241.0)`, `min(minH, -0.06)`, `max(maxH, 0.46)`) and pinned zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), zero `meta:`, and strictly ordered `smoothstep(lo < hi)` across both `f32` and `f16` WGSL variants.
3. **O'Neill Option B Multi-Tile `absS(pos)` Glass-Bay Honesty (`model.ts`, `pass.ts`):**
   - Added `shoreGlowOneillBandPairCount(ring)` (normalizing even `bands: 6`, odd `bands: 3`, and omitted `bands` on `generator: 'oneill-banded-v1'` -> `3` pairs; `0` on open rings and Option A) and `isShoreGlowOnOneillWindow(ring, pos)` using multi-tile `absS(pos)` + `floorMod` + `isOneillWindowStrip`.
   - Wired `ctx.view` into `shouldSkipShoreGlow(..., ctx.view)` so Option B structural glass window strips fast-skip with `0` GPU draws while Option B land strips and Option A / open-ring coastlines remain active.
4. **Real Apple Metal 3 Browser Test Hardening (`pass.browser.test.ts`):**
   - Added `await terrainPass.waitForPendingPipelines()` before exact `0`-byte `reducedMotion` capture to eliminate the `#3014` `TerrainPass` specialized-pipeline swap race.
   - Wrapped both WebGPU tests with `device.pushErrorScope('validation')` / `expect(await device.popErrorScope()).toBeNull()`, asserted `usingF16` / `lastUsedF16` parity, added live Option B multi-tile glass-bay skip + land-strip active draw coverage, and guarded the `1080p high` frame budget with `isSoftwareWebGpuAdapter(adapter)`.

## Verification & Measurements

- `pnpm biome check packages/render/src/shore-glow/`: **5 files, 0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/shore-glow/pass.test.ts`): **1/1 file, 7/7 PASS** (`ShoreGlowPass CPU pack: 181 ns/frame (norm)`, budget `< 1,500 ns/frame`, 10x CI cap `15,000 ns`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/shore-glow/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`990 ms`)**
  - `litPixels = 10,668`, `sumRGB = (234487, 1652374, 1677921)` (cyan-teal `G + B >> R`), zero highland leak (`0`), exact `0`-byte `reducedMotion` freeze across `+40 s`, Option B glass-bay `0`-draw skip + land-strip draw, `0` WebGPU validation errors
  - `1080p high` (`TerrainPass` + `ShoreGlowPass`): `frameMs = 0.940 ms`, `normalisedMs = 0.940 ms`, `f16 = true`, `sw = false`
