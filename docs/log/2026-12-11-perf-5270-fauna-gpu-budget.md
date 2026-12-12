# 2026-12-11 — Lossless `gpu.fauna` optimization (`#5270`, `Refs #4853`)

- **Tool / model:** Antigravity (`gemini-4-neon-high`), worker `render-taa`.
- **Issue:** `#5270` (`Refs #4853` — M3 exit gate borderline `gpu.fauna`: `0.1629 ms` @ 1080p vs `< 0.15 ms`, `0.2478 ms` @ 1440p hero vs `<= 0.25 ms`).
- **Status:** Real Apple Metal 3 timestamps verified below M3 budgets (`0.1356 ms` 1080p laptop, `0.2117 ms` 1440p hero; `0` WebGPU validation errors).

## Real-GPU Apple Metal 3 Measurements (`src/fauna/pass.browser.test.ts`, `f16=true`, `software=false`, `n=16`)

| Metric | Before (`#5229`) | After (`#5270`) | Delta | Budget |
| --- | ---: | ---: | ---: | --- |
| `gpu.fauna` laptop `1920×1080` p50 | `0.1629 ms` (`264` drawn, `13` calls) | **`0.1356 ms`** (`171` drawn, `11` calls) | **-16.8%** | `< 0.15 ms` (target `< 0.14 ms`) |
| `gpu.fauna` laptop `1920×1080` p95 / max | `0.1667 / 0.1667 ms` | **`0.1412 / 0.1412 ms`** | **-15.3%** | `< 0.15 ms` |
| `gpu.fauna` hero `2560×1440` p50 | `0.2478 ms` (`517` drawn, `13` calls) | **`0.2117 ms`** (`317` drawn, `11` calls) | **-14.6%** | `<= 0.25 ms` (target `< 0.22 ms`) |
| `gpu.fauna` hero `2560×1440` p95 / max | `0.2550 / 0.2550 ms` | **`0.2154 / 0.2154 ms`** | **-15.5%** | `<= 0.25 ms` |
| `512 fauna render.frame` CPU | `0.2350 ms` (`269` drawn, `14` calls) | **`0.2150 ms`** (`174` drawn, `12` calls) | **-8.5%** | `< 8.0 ms` |

- `src/fauna/pass.browser.test.ts`: `3/3` PASS (`665 ms`, `f16=true`, `software=false`, `0` WebGPU errors).
- `src/fauna/` Node suites: `4/4` files, `25/25` tests PASS (`301 ms`).

## Root Causes & Lossless Optimizations

1. **Conservative horizontal FOV frustum culling (`batch.ts`, `pass.ts`):**
   - `packFaunaBatchInto` (and its `<= 4 KiB` WAT/WASM kernel, untouched) only culled behind the camera (180° half-plane), uploading and vertex-shading `35–38%` off-screen left/right creatures (`264 -> 173` on laptop `512 @ 320 m`, `517 -> 320` on hero `1024 @ 320 m`).
   - Added zero-allocation `FaunaHorizontalFrustum` filtering to `partitionFaunaInstancesByLod` using a generous `1.22× * (1 / max(0.55, cos(pitch)))` FOV margin + `max(14 m, 4 * bodyLengthM)` close-by pad (automatically disabled at steep `|pitch| > 0.85` rad).
2. **LOD0+LOD1 contact-shadow gating & quad corner skip (`pass.ts`, `fauna.wgsl`):**
   - `FAUNA_CONTACT_SHADOW_DIST_M = 85 m` already rejected 100% of `LOD2` (`>= 90 m`) instances inside `vsFaunaShadow` (`95–98%` of shadow instances in a 320 m herd).
   - Under automatic LOD (`forcedLod === null`), `FaunaPass` now submits only `lod0Len + lod1Len` contact-shadow instances per grounded plan (`grazer`, `burrower`, `construct`) and skips `setPipeline(#shadowPipeline)` when `0` near/mid shadows exist.
   - `fsFaunaShadow` returns early when `r2 >= 1.0` (skipping `smoothstep`/`exp` on the 21.5% quad corners) and uses native `exp2`.
3. **Pipeline-specialized `override FAUNA_IS_FAR: bool = false;` (`#farPipeline`, `pass.ts`, `fauna.wgsl`):**
   - Compiled in parallel with `#pipeline` and `#shadowPipeline` from the same `GPUShaderModule` and `GPUPipelineLayout`.
   - Under automatic LOD, `LOD2` (`>= 90 m`, well past the `58 m` `detailFade` cutoff) batches cleanly into `#farPipeline` (at most one pipeline switch per frame), letting Metal dead-code-eliminate all 5 procedural surface detail blocks (`faunaNoise2`, stripes, feather barbs, scales, chitin seams, brushed alloy), the sub-pixel `MAT_EYE` `pow(128)` catchlight, the screen-space `ambientAt` GTAO texture fetch, and fine multi-joint vertex trig while keeping silhouette motion and lighting consistent.
4. **Native `shader-f16` (`ff16` / `fvec3`) fragment ALU + `shadowAtWgsl(1, useF16)` (`pass.ts`, `fauna.wgsl`):**
   - Wired `shadowAtWgsl(1, useF16)` in `buildFaunaShaderWgsl(useF16)` and kept `fsFauna` color/normal/hemisphere/environment/rim/SSS/emissive math in `ff16`/`fvec3` (keeping `camRelPos`, `distM`, `uv`, `faunaNoise2`, `shadowAt`, and `ggxSpec` denominators safely in `f32`).
5. **Dead-branch guards across all LODs (`fauna.wgsl`):**
   - Moved `H = normalize(L + V)` and `ggxSpec` inside `if (sh > 0.0 && rawNdotL > -0.35)` / `if (ndotl > 0.0)`; guarded `envReflect`, `subsurface`, `sunRim`, and midday `bioEmissive` (`twilight > 0.001 && bioMask > 0.001`).

## Verification

- `src/fauna/pass.browser.test.ts`: `3/3` Metal 3 PASS (`665 ms`, `f16=true`, `software=false`, `0` validation errors).
- Uncached `TURBO_FORCE=true pnpm check --strict` run on final commit before marking `PR #5274` Ready.
