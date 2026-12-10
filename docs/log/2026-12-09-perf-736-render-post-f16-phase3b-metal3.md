# 2026-12-09 — `PostPass` Apple Metal 3 Phase 3b Optimization (`Refs #736, #2280`)

- **Agent:** `[antigravity auto]` (`@render-post`)
- **Branch:** `antigravity/perf-736-render-post-f16-phase3-metal3`
- **Scope (`owns`):** `packages/render/src/post/{bloom.wgsl,bloom.ts,bloom.test.ts,tonemap.wgsl,tonemap.ts,tonemap.test.ts,pass.test.ts}` + this new session log (`docs/log/2026-12-09-perf-736-render-post-f16-phase3-metal3.md` from `#2549` left untouched per `AGENTS.md` Rule 3).

## 1. Root-Cause Metal 3 X-Ray & Ablation Progression (R1 → R3)

Building on top of `#2549` (which added conditional `f16` to `bloom.wgsl` and lazy specialization to `PostToneMapStage`), clock-locked Apple Metal 3 `timestamp-query` A-B-B-A / B-A-A-B ablations (`batch = 4` separate frames, `selfCheck <= 0.31%`, synthetic HDR scene with `120,000`-radiance sun disc + `1,800`-radiance specular fireflies) revealed **two major untouched bottlenecks** in `PostPass`:

1. **`PostToneMapStage` (~79% of true per-frame `PostPass` time: `0.182 ms` of `0.230 ms` at `1440p`):**
   - **6 `@interpolate(flat)` `vec4` varyings (`96 B/tri`):** Passing screen-constant exposure/grade uniforms from `vsFull` to `fsTonemap` via 6 flat `vec4` varyings defeated Apple Metal 3's hardware preamble shader and forced 6 interpolator reads per pixel. Stripping all 6 flat varyings (`VertexOut` keeps only `pos` + `uv`) cut `PostToneMapStage` by **`-34.25%` (`1440p rgba8unorm`) / `-34.10%` (`1440p -srgb`) / `-33.01%` (`1080p`)** with **`0` bit differences**!
   - **Clamped integer `textureLoad` vs hardware TMU `textureSampleLevel`:** Replacing `textureLoad(sceneTex, clamp(vec2<i32>(pos.xy), 0, sceneMax), 0)` with `textureSampleLevel(sceneTex, linSampler, in.uv, 0.0)` gained an **additional `-8.6%` to `-9.2%`** across `1440p` & `1080p` (`0` extra bit diffs at 1:1 pixel centers, smooth under dynamic resolution scaling, and halved pipeline specialization slots from `256` to `128` by retiring `TM_DIRECT_LOAD`).
   - **Pre-computed `dGrade = highlightGrade - shadowGrade` + `fma(dGrade, splitT, shadowGrade)`:** Saved an **additional `-2.1%`** (`0` `gt1Byte`).
   - **Conditional `shader-f16` post-ACES (`tf16`/`tvec3`) + `exp2(log2(x) * tf16(1.0 / 2.4))`:** After `acesFitted` (and optional lift/gain/gamma) clamps `c` strictly to `[0, 1]`, executing saturation, vignette, IEC 61966-2-1 sRGB EOTF (`exp2(log2(max(x, 0.0031308)) * (1/2.4))`), and dithering grain in `f16` (`buildTonemapWgsl(hasF16)` with pure-`f32` fallback) unlocked Apple Silicon dual-issue FP16 ALU/SFU throughput for an **additional `-4.7%` to `-6.0%`** (`maxByte = 1`, `gt1Byte = 0` across 100% of pixels, `0` NaNs).

2. **`BloomPyramid` (`0.0299 ms` direct / `0.0423 ms` GPU-gated at `1440p` + `1.84 MB` intermediate VRAM):**
   - Live `PostPass` requests `maxQuarterLevels = 2` on all viewports `>= 512 px`, producing `down0` (`640x360` at `1440p`, `480x270` at `1080p`) followed by `down1` (`320x180` / `240x135`) with `up0 = null`.
   - **Fused 1-dispatch `csDownFused` (`@workgroup_size(16, 8, 1)` + `var<workgroup> quadTile: array<vec3<f32>, 128>`):** Whenever `quarterMode && sizes.length === 2 && sz0.width === sz1.width * 2 && sz0.height === sz1.height * 2` (all standard 16:9 & square viewports: `4K`, `1440p`, `1080p`, `720p`, `512x512`), fuses `csDownFirst` + `csDown` into a single compute dispatch that writes `down1` directly from `2x2` shared-memory quad reductions:
     - **`-25.1%` to `-28.4%`** faster compute bloom direct (`-29.7%` when GPU-gated via `csGateBloom` because indirect dispatches drop from `2` to `1`).
     - Eliminates `down0` completely (**`-1.84 MB` VRAM at `1440p`**, **`-1.04 MB` at `1080p`**, **`-4.15 MB` at `4K`**), eliminates its uniform buffer, and eliminates the full-GPU compute barrier between `down0` and `down1`.
     - `maxRel = 0.000976` (`<= 1e-3` on `100.0000%` of pixels, `gt1e3 = 0`, `nans = 0` including the `65504` sun disc).
     - Odd quarter dimensions (e.g. `1004x604` → `251x151` → `125x75`) and `< 512 px` viewports (`256x256`) fall back cleanly to the existing 2-dispatch / 11-texture pyramid paths.

### Rejected Hypotheses (Measured & Dropped)

- **`linearToSrgb` single-`sqrt` `(3,2)` minimax rational:** **Regressed `+7.43%`** on Metal 3 (`pow`/`exp2`/`log2` hardware SFU beats division + `sqrt`). Dropped.
- **Render-pass fragment bloom (`F3_render`, `320x180` `RENDER_ATTACHMENT`):** Appeared faster when batched inside one render pass (`-63%`), but true per-frame multi-pass measurement proved an extra TBDR render-pass boundary **regressed `+18.6%` (`1440p`) / `+78.8%` (`1080p`)** and slowed end-to-end `PostPass` vs fused compute `csDownFused`. Dropped.
- **`f16` `quadTile` shared memory & `f16` Karis weighting in `csDownFused`:** Caused `348` `+Inf` pixels on the `65504` sun disc without pre-scaling, and even pre-scaled (`* 0.25`) produced `55–60` `gt1e3` errors with no speed edge over `16x8` `vec3<f32>` shared memory (`-28.0%`, `0` `gt1e3`, `0` NaNs). Kept `vec3<f32>` shared memory (`16x8`).
- **`workgroup_size(8, 4, 1)` (1 SIMDgroup) and `1`-thread-per-output (`F2`):** Both trailed `16x8` (`-20.7%` and `-18.9%` vs `-29.1%` at `1440p`). Kept `16x8`.
- **Splitting `grainHash(pos + seed)` into `dot(pos, k) + dot(seed, k)`:** Shifted `fract()` wrap boundaries (`maxByte = 2`, `gt1Byte = 125`). Dropped.

## 2. Final Real Apple Metal 3 Measurements (Live `HEAD` vs `origin/main` V0)

Measured via `verify-post-p4-final.mjs` (clock-locked `batch = 4` separate full frames, `6` warmups, `12` ABBA/BAAB quartets, `pass[0].beginningOfPass` → `pass[last].endOfPass`, `0` WebGPU validation errors, `0` page errors):

| Case (`device` mode) | Stage | `origin/main` (ms) | Live `HEAD` (ms) | Median Δ | Paired Δ | Full-Frame Parity |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| **`1440p rgba8unorm`** (`shader-f16`) | `BloomPyramid` | `0.0299` | `0.0224` | **`-25.13%`** | **`-26.57%`** | `maxRel 0.000976`, `gt1e3 = 0`, `nans = 0`, `-1.84 MB` VRAM |
| **`1440p rgba8unorm`** (`shader-f16`) | `PostToneMapStage` | `0.1824` | `0.1009` | **`-44.66%`** | **`-45.33%`** | `maxByte = 1`, `gt1Byte = 0` |
| **`1440p rgba8unorm`** (`shader-f16`) | **End-to-End `PostPass`** | **`0.2305`** | **`0.1378`** | **`-40.24%`** | **`-39.98%`** | `3,686,400 px`: `maxByte = 1`, **`gt1Byte = 0`** |
| **`1440p rgba8unorm-srgb`** (`shader-f16`) | `BloomPyramid` | `0.0294` | `0.0211` | **`-28.38%`** | **`-25.60%`** | `maxRel 0.000976`, `gt1e3 = 0`, `nans = 0` |
| **`1440p rgba8unorm-srgb`** (`shader-f16`) | `PostToneMapStage` | `0.1802` | `0.0963` | **`-46.55%`** | **`-46.17%`** | `maxByte = 1`, `gt1Byte = 0` |
| **`1440p rgba8unorm-srgb`** (`shader-f16`) | **End-to-End `PostPass`** | **`0.2279`** | **`0.1365`** | **`-40.11%`** | **`-40.09%`** | `3,686,400 px`: `maxByte = 1`, **`gt1Byte = 0`** |
| **`1080p rgba8unorm`** (`shader-f16`) | `BloomPyramid` | `0.0159` | `0.0117` | **`-26.74%`** | **`-26.92%`** | `maxRel 0.000976`, `gt1e3 = 0`, `nans = 0`, `-1.04 MB` VRAM |
| **`1080p rgba8unorm`** (`shader-f16`) | `PostToneMapStage` | `0.1048` | `0.0579` | **`-44.74%`** | **`-44.70%`** | `maxByte = 1`, `gt1Byte = 0` |
| **`1080p rgba8unorm`** (`shader-f16`) | **End-to-End `PostPass`** | **`0.1353`** | **`0.0837`** | **`-38.11%`** | **`-37.89%`** | `2,073,600 px`: `maxByte = 1`, **`gt1Byte = 0`** |
| **`1440p rgba8unorm`** (**forced pure-`f32`**) | `BloomPyramid` | `0.0291` | `0.0210` | **`-27.85%`** | **`-27.92%`** | `0` validation errors |
| **`1440p rgba8unorm`** (**forced pure-`f32`**) | `PostToneMapStage` | `0.1818` | `0.1078` | **`-40.67%`** | **`-40.68%`** | `0` validation errors |
| **`1440p rgba8unorm`** (**forced pure-`f32`**) | **End-to-End `PostPass`** | **`0.2314`** | **`0.1483`** | **`-35.88%`** | **`-36.02%`** | `3,686,400 px`: `maxByte = 1`, `0.103%` 1-LSB, **`gt1Byte = 0`** |

- GPU-gated (`artDials === undefined`) end-to-end R3 ABBA: **`-39.24%`** (`1440p rgba8unorm`: `0.2497 → 0.1517 ms`), **`-40.36%`** (`1440p -srgb`: `0.2513 → 0.1499 ms`), **`-39.17%`** (`1080p`: `0.1489 → 0.0906 ms`).
- Real Metal 3 fallback smoke checks (`odd_1004x604`, `small_256x256`, `manual_1280x720`): all `ok` with `0` WebGPU validation errors on both `shader-f16` and forced pure-`f32` devices.

## 3. Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/post/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: **`2/2` files, `7/7` Metal 3 tests PASS (`1.75s`)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/post/`: **`4/4` files, `49/49` tests PASS**.
- `pnpm exec biome check packages/render/src/post/`: `0` issues.
- `pnpm --filter @arcward/render exec tsc --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: all repo checks PASS.
- `pnpm --filter @arcward/web run build`: PASS.
