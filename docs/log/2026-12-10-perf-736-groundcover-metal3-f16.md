# 2026-12-10 — Groundcover Metal 3 `shader-f16` Optimization (`scatter.wgsl`, `rock.wgsl`, `pass.ts`, Refs #736)

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-taa`)
- **Branch:** `antigravity/perf-736-groundcover-metal3-f16`
- **Scope:** `packages/render/src/groundcover/{scatter.wgsl,rock.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and this log (`0` edits to `packages/core`, `apps/web`, `README.md`, or `pnpm-lock.yaml`).

## What Changed

1. **Unified `shader-f16` / `f32` alias preamble (`packages/render/src/groundcover/pass.ts`):**
   - Extended `GROUNDCOVER_F16_ALIASES_WGSL` and `GROUNDCOVER_F32_ALIASES_WGSL` with `gcvec2` (`vec2<f16>` / `vec2<f32>`) and `gcvec4` (`vec4<f16>` / `vec4<f32>`) alongside existing `gcf16` and `gcvec3`.
   - Added `buildGroundCoverScatterShaderWgsl(useF16 = false)`, `GROUNDCOVER_SCATTER_SHADER_WGSL`, and `GROUNDCOVER_SCATTER_SHADER_F16_WGSL`.
   - Updated `GroundCoverPass.#initInternal` to compile the compute scatter pipeline with `shader-f16` (`groundcover cull.f16`) when `device.features.has('shader-f16')` is true, falling back cleanly to `f32` (`groundcover cull`) on compilation rejection without aborting `init()`. `usingF16` / `lastUsedF16` report true only when both compute and draw pipelines compiled with `shader-f16`.
   - Moved grass blade diffuse, Blinn-Phong specular, and sunlit pollen radiance inside `GC_LIT_BLOCK_HOOKED` (outside `@gc-foliage-begin..end`) to `gcf16`/`gcvec3` using a hue-preserving `sunDirectH` cap (`<= 2048.0`), keeping worst-case `f16` radiance `<= 27,525 < 65,504` even under `[1e6, 1e5, 1e3]` star radiance.

2. **Compute scatter & cull `shader-f16` conversion (`packages/render/src/groundcover/scatter.wgsl`):**
   - Converted `classifyMaterial(matSample: gcvec4)` to `gcvec4`/`gcvec3`/`gcf16` (`bestDist = gcf16(65000.0)`).
   - Converted rock cluster/probability blends, mineral/dust/wet-pebble/mossy-stone tinting, grass species colony scoring (`moisturePrefH`, `altAffinityH`, `colonyH`, `wH`, `scoreH`), foliage `cosPairH` (FTZ-safe `inverseSqrt(max(dot(...), gcf16(1e-4)))`), and near-field reed/litter/pollen probability & color blending to `gcf16`/`gcvec3`.
   - Preserved strictly in `f32`/`i32`/`u32`: world/tile coordinates (`toRoot`, `tileCoord`, `atlasUv`, `matUv`), `dist2`/`dist3d`, `sampleTerrainHeight`, `sphereOutsideView`, `hashU32`/`hashCell2D`/`hashToUnit`/`cellClumpNoise`/`regionalPatchNoise`, slope/altitude eligibility comparisons, `altNorm` division, `rawSunVis` ordering checks, `pack4x8unorm` inputs, and `65535.0` angle quantization (never passed through `f16`).

3. **Procedural rock fragment PBR & packed varyings (`packages/render/src/groundcover/rock.wgsl`):**
   - Packed non-position inter-stage varyings in `RockVOut` (`nrm: gcvec3`, `rockCol: gcvec3`, `dustCol: gcvec3`, `shading: gcvec4`) and `RockPrepassVOut` (`nrm: gcvec3`), keeping `@invariant @builtin(position) pos`, `camRelPos`, `prevUvW`, and `evalRockVertex` strictly in `f32` so `depthCompare: 'equal'` prepass parity stays bit-exact.
   - Converted `fsRock` moss mottling, geological mineral strata (with `f32` `fract(... * ROCK_INV_TAU) * ROCK_TAU` phase wrapping before `f16` `sin`/`cos`), albedo blending, wet pebble mask, base AO, hemisphere fill, diffuse, Blinn-Phong `ndoth^24` specular, and direct radiance accumulation to `gcf16`/`gcvec3` with a hue-preserving `sunDirectH` cap (`<= 16384.0`, worst-case `directH <= 44,000 < 65,504`).
   - Kept all solar-opposition/zero-length `1e-8` guards (`vLen2`, `nLen2`, `sunLen2`, `hvLen2`), `shadowAt`, `ambientAt`, `nearDetail`, and `rockHdrClamp` ordered NaN/Inf guards strictly in `f32`.

4. **Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added unit tests for `buildGroundCoverScatterShaderWgsl(false|true)`, `gcvec2`/`gcvec4` aliases, compute `shader-f16` -> `f32` fallback, and IEEE-754 binary16 + FTZ numerical parity across `classifyMaterial`, `cosPairH` (including zero albedo), `fsRock` PBR (wet pebbles, mossy stones, alpine boulders, `[1e6, 1e5, 1e3]` star radiance: `< 0.005` linear HDR, `< 1/255` tone-mapped sRGB, `0` NaN/Inf), and `GC_LIT_BLOCK_HOOKED` pollen/grass radiance.
   - Extended `pass.browser.test.ts` `f16Supported` compilation check to include `groundcover cull.f16` and `groundcover rock prepass.f16`.

## Verification

- **Off-GPU checks (`cf196d2d8`):**
  - `biome check src/groundcover/`: `13` files, `0` issues.
  - `@arcward/render` `tsc --noEmit`: `0` errors.
  - `vitest run --project node --repeats 10 src/groundcover/{pass,cell,culling,species}.test.ts`: `4/4` files, `32/32` tests x10 PASS in `413 ms`.
  - `pnpm --filter @arcward/render run test:node`: `294/294` files, `2045/2045` tests PASS.
  - `node tools/check/src/cli.ts`: `17/17` repo checks PASS (including `wgsl`).
  - `pnpm check --browser=none --no-shared-browser`: `pnpm check passed on cf196d2d8 in 26 s` (`7/7` turbo tasks).
- **Real Apple Metal 3 verification (`apple · metal-3`, Chrome `159.0.8154.6`, `0` WebGPU/console errors):**
  - Targeted `src/groundcover/pass.browser.test.ts` (`--project chromium-isolated`): **`11/11` PASS in `6.41 s`** (`groundcover cull.f16`, `render.f16`, `rock render.f16`, `rock prepass.f16` all compiled cleanly with `usingF16 === true`; `rockCount=575`, `clumps=4991`, `pebbles=198`, `mossyStones=233`; `1080p high gpu.groundcover p50=1.4320 ms p95=1.4320 ms`; `depthCompare: 'equal'` & `[1e6, 1e5, 1e3]` star radiance PASS).
  - Paired ABA `pnpm bench` (`--headless --duration 4`, `after1 -> before [origin/main groundcover] -> after2`, `2880x1800 -> 2429x1518` settled, `0/0/0` errors):
    - `macbook-great-bare-high`: `gpu.prepass/gpu.resolve` DVFS-norm **p50 `-3.4%`** (`1.4263 -> 1.3781`), **p95 `-3.2%`** (`1.4497 -> 1.4035`); `gpu.terrain/gpu.resolve` DVFS-norm **p50 `-0.6%`** (`2.5064 -> 2.4924`); raw `gpu.prepass` p99 `1.948 -> 1.416 ms` (`-27.3%`), `gpu.terrain` p99 `3.099 -> 2.481 ms` (`-20.0%`), `gpu.frame` p95 `6.776 -> 6.693 ms` (`-1.2%`) / p99 `8.971 -> 7.094 ms` (`-20.9%`).
    - `macbook-coastal-high`: `gpu.terrain/gpu.resolve` DVFS-norm **p95 `-2.9%`** (`4.2326 -> 4.1102`); raw `gpu.terrain` p50 `4.061 -> 3.177 ms` (`-21.8%`), p95 `5.041 -> 3.527 ms` (`-30.0%`), `gpu.frame` p50 `8.691 -> 7.061 ms` (`-18.8%`), p95 `10.639 -> 8.044 ms` (`-24.4%`; unmodified `gpu.resolve` also scaled `-22.8%` from DVFS clock state).
    - `macbook-into-the-ground-high` (rocky hillside close-up): `gpu.terrain/gpu.resolve` DVFS-norm **p50 `-4.2%`** (`6.8857 -> 6.5954`); `gpu.prepass/gpu.resolve` DVFS-norm **p50 `-0.2%`**, **p95 `-2.4%`** (`2.4261 -> 2.3672`); settled A2 vs B `gpu.frame` p50 `7.916` vs `7.905 ms` / `gpu.prepass` p95 `1.621` vs `1.657 ms` (`-2.2%`).
  - Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check` executed on the committed SHA below.
