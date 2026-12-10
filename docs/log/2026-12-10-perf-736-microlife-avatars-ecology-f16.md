# 2026-12-10 — `perf-736-microlife-avatars-ecology-f16` (`Refs #736`)

- **Tool / Model:** Antigravity (`render-post`, `gemini-4-neon-high`)
- **Issue:** Refs `#736` (Apple Metal 3 `shader-f16` expansion for `micro-life`, `avatars`, and `ecology`)
- **Branch:** `antigravity/perf-736-microlife-avatars-ecology-f16` (off `origin/main` `6dcbafd07`)

## What Changed

1. **`packages/render/src/micro-life/{pass.ts,micro-life.wgsl,pass.test.ts}` (`gpu.micro-life`):**
   - Extended `buildMicroLifeShaderWgsl(useF16)` aliases with `mlvec2` and `mlvec4`, and added `#initToken`-fenced `f16 -> f32` pipeline compile-rejection fallback + `try/catch` uniform buffer cleanup in `init()`.
   - Packed `VOut` into half-precision (`@location(0) uv: mlvec2`, `@location(1) @interpolate(flat) color: mlvec3`, `@location(2) @interpolate(flat) shape: mlf16`), eliminating per-fragment `f32` RGB interpolation on every particle billboard and halving varying bandwidth on Apple TBDR tile memory.
   - Replaced `length(rel)` + `rel / max(dist, 1e-4)` with `inverseSqrt(max(dist2, 1e-8))`; added ordered hue-preserving `mlSafeF16Vec3(rgb, 64.0)` and ordered `mlClampHdr` (`(c32 >= 0) & (c32 <= 1e20)` in `f32`, zero `x == x`); moved vertex firefly/pollen/debris tint & pulse math (`gain <= 16.0`, worst-case `rawRgb <= 4506 << 65504`) and the entire fragment polynomial falloff + core `(1 - r2)^5 / (1 - r2)^4 + (1 - r2)^14` into `mlf16`/`mlvec2`/`mlvec3`, keeping torus drift/wrap, frustum/depth culling, billboarding, and fragment depth reads in `f32`/`i32`.
   - Added unit tests for `mlvec2`/`mlvec4`, packed flat `VOut`, zero bare `h`-suffix literals, `#initToken`-fenced `f16 -> f32` compile fallback, 51-radius IEEE binary16/FTZ falloff+core parity (`maxErr < 0.003`), and extreme red-star `[50000, 10000, 5000]` hue preservation `< 65504`.

2. **`packages/render/src/avatars/{pass.ts,avatars.wgsl,pass.test.ts}` (`gpu.explorer-avatars`):**
   - Extended `AVATAR_F32_ALIASES` / `AVATAR_F16_ALIASES` with `avvec2` and `avvec4`, and added `#initToken`-fenced `f16 -> f32` compile-rejection fallback for the `(depthless, ro-depth)` pipeline pair in `init()`.
   - Packed the entire `VOut` payload (`uv: avvec2`, `@interpolate(flat) color: avvec3`, `@interpolate(flat) info: avvec4`, wrapping `vsPhase` into `[0, 2*pi)` for both `f16` range safety and high-`timeS` trig accuracy), cutting varying payload by 50% (`36 -> 18` bytes).
   - Converted `avPalette` and ALL 4 fragment silhouette modes (`mode 0` explorer + scanline, `mode 1` flycycle, `mode 2` ship, `mode 3` AI-Agent diamond+halo) into native `avf16`/`avvec2`/`avvec3` with clamped Gaussian exponents `>= avf16(-20.0)` and `[-8, 8]` rim inputs (`<= 92.3 << 65504`), while keeping cylinder curvature (`cylinderCamRelPos`/`cylinderRotateNormal`), billboarding, reversed-Z `textureLoad(depthTex)`, and ordered `clampAvatarHdr` (`(rgb >= 0) & (rgb <= 1e20)`, zero `x == x`) in `f32`/`i32`.
   - Added unit tests for packed `VOut`, zero bare `h`-suffix literals, ordered `smoothstep` bounds (`lo < hi`), `f16 -> f32` compile fallback, 4-mode `11x11` grid IEEE binary16/FTZ parity (`maxErr < 0.02`), and `timeS = 1e6` phase-wrap range safety.

3. **`packages/render/src/ecology/{pass.ts,ecology.wgsl,pass.test.ts}` (`gpu.ecology`):**
   - Extended `buildEcologyShaderWgsl(useF16)` aliases with `ecovec2` and `ecovec4`.
   - Packed `VOut` (`@location(0) uv: ecovec2`, `@location(1) @interpolate(flat) color: ecovec3`, `@location(2) @interpolate(flat) shape: ecof16`), switched `sqrt(dist2)` + `/` to `inverseSqrt(max(dist2, 1e-8))`, added hue-preserving `ecoSafeF16Vec3(rgb, 64.0)`, and moved vertex seasonal/stress/bloom/spore/mist color ALU and fragment polynomial falloff + core into `ecof16`/`ecovec2`/`ecovec3` while keeping drift/wrap/culling/depth reads and ordered `ecoClampHdr` in `f32`/`i32`.
   - Added unit tests for `ecovec2`/`ecovec4`, packed flat `VOut`, zero bare `h`-suffix literals, 51-radius IEEE binary16/FTZ parity (`maxErr < 0.003`), and extreme red-star hue preservation `< 65504`.

## Verification

### Off-GPU Checks (draft push / Part-1 audit)
- `./node_modules/.bin/biome check packages/render/src/{micro-life,avatars,ecology}/`: **15 files, 0 fixes**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `--repeats 10` Node tests (`micro-life/{pass,config}.test.ts`, `avatars/pass.test.ts`, `ecology/{pass,workbench}.test.ts`): **`5/5` files, `32/32` tests x10 PASS in `452 ms`** (`[render-ecology] encode CPU: best=0.0041–0.0080 ms`, real budget `0.25 ms`)
- `pnpm check --browser=none`: **PASS in `24 s`** (`17/17` repo checks incl. `wgsl`; `@arcward/render:lint` `1,136` files clean; `@arcward/render:test:node` **`294/294` files / `2,063/2,063` tests**; `@arcward/web:test:node` **`263/263` files / `1,503/1,503` tests**; `@arcward/web:build` PASS); **`0` `#8544` IP hits**

### Real Apple Metal 3 GPU Verification (`[gpu-lock]` pending)
- Pending `[gpu-lock]` turn for `micro-life`, `avatars`, and `ecology` Chromium WebGPU `shader-f16` browser suites + full `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.
