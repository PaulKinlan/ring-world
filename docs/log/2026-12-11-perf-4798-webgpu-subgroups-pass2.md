# 2026-12-11 — WebGPU `subgroups` Pass 2: Zero-Barrier Compute Reductions across SSR, Clouds, Groundcover, and Post (Refs #4798)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/perf-4798-webgpu-subgroups-pass2`
**PR:** `#5022`
**Refs:** `#4798` (Chrome Capabilities WebGPU extensions — `subgroups`), follow-up to `PR #4803` (`8afa40e16`)

## Why

Following `PR #4803` (zero-barrier `subgroups` resolve -> bloom seed, `-32%` to `-40.5%` `gpu.post`), an audit of every `workgroupBarrier()` and `var<workgroup>` compute shader in `packages/render/src/` identified five every-frame High-tier compute reductions that still allocate workgroup shared memory, execute multiple `workgroupBarrier()` stalls, or suffer workgroup atomic contention / serial lane-0 loops:

1. **SSR 16×16 tile classifier (`reflections/ssr.ts`, `csClassifyTiles`):** runs `14,440` workgroups/frame at Retina `2429x1518` (`20,340` at `2880x1800`, `8,160` at `1080p`) inside `gpu.reflections`, using `@workgroup_size(8, 8, 1)` + `var<workgroup> wgFlags: atomic<u32>` + 64-way `atomicOr` + 2 `workgroupBarrier()`s.
2. **Clouds temporal reproject & sparse 32×32 tile classifier (`clouds/pass.ts`, `CLOUD_REPROJECT_WGSL`):** runs `3,648–5,130` workgroups/frame inside `gpu.clouds`, using `var<workgroup> wgTiles: array<atomic<u32>, 16>` (`64 B`) + up to 256 shared-memory `atomicOr`s/WG + 2 `workgroupBarrier()`s around the heavy `reprojPixel()` body.
3. **Groundcover clump stream compaction (`groundcover/scatter.wgsl` + `groundcover/pass.ts`):** holds 48-byte `ClumpInstance` (12 live registers) across 3 `workgroupBarrier()`s + 64-way `atomicAdd(&wgClumpCount, 1u)` every frame.
4. **Auto-exposure 64-bin percentile reduction (`post/exposure.ts`, `csReduce`):** runs every frame inside `gpu.post` with `sharedBins[64]` (`256 B`) + 2 serial 64-iteration loops on lane 0.
5. **Fused bloom downsample (`post/bloom.wgsl` + `post/bloom.ts`, `csDownFused`):** allocates `1,536 B` `var<workgroup> quadTile: array<vec3<f32>, 128>` + `workgroupBarrier()` to reduce `2x2` quarter-res quads into `1/8`-res on non-seeded / low-tier / reset frames.

## What changed

Strictly scoped inside `packages/render/src/{device,reflections,clouds,groundcover,post}/` plus this log (`0` edits to `packages/core/`, `apps/web/`, `hdr/`, `frame/{output,renderer}.ts`, `signal-fires/`, or `pnpm-lock.yaml`):

1. **`device/subgroups.ts` (+ `device/subgroups.test.ts`, `device/subgroups.browser.test.ts`):**
   - Adds `deviceHasSubgroups(device)` (any `subgroup_size`), `deviceSupportsSubgroup32(device)` (`subgroupMinSize >= 32` via `deviceSubgroupInfo`), and `setComputeSubgroupsEnabled(enabled)` / `isComputeSubgroupsEnabled()` global A/B toggle for paired real-GPU verification.
2. **`reflections/ssr.ts` (`buildSsrClassifyWgsl`, `SSR_CLASSIFY_SUBGROUP_WGSL`, `encodeClassifyIntoPass`):**
   - Gated on `deviceSupportsSubgroup32(device)` with synchronous `try/catch` fallback to `SSR_CLASSIFY_WGSL` (`usingSubgroupClassify` getter).
   - Packs **two independent 32-lane 16×16 tiles per `@workgroup_size(64, 1, 1)` workgroup** (`encodeClassifyIntoPass` dispatches `Math.ceil(tilesX / 2)` × `tilesY`, halving WG count from `14,440 -> 7,220` at Retina `2429x1518`), pipelines both vertical `textureGather` quads per lane (ILP=2), and reduces `localBits` via `subgroupOr(localBits)` on SIMD32 or 5-step `subgroupShuffleXor` on Wave64+: **`0 B` `var<workgroup>`, `0` `workgroupBarrier()`s (was 2), `0` WG atomics**, bit-for-bit identical output (including odd `tilesX`).
3. **`clouds/pass.ts` (`buildCloudReprojectWgsl`, `CLOUD_REPROJECT_SUBGROUP_WGSL`):**
   - Gated on `deviceHasSubgroups(device)` (subgroup-size-agnostic) with async `try/catch` fallback to `CLOUD_REPROJECT_WGSL` (`usingSubgroupReproj` getter).
   - Packs the `4x4` local tile footprint (`16` tiles × `2` bits) into a single `u32` register (`myTileBits`) and reduces via `subgroupOr(myTileBits)`, flushing set bits with `for (var i = sgId; i < 16u; i = i + sgSize)` into the already-idempotent `atomicOr(&tileFlags[tIdx], mask)` + `drawArgs[1]` deduplication: **`0 B` `var<workgroup>`, `0` `workgroupBarrier()`s (was 2), `0` WG atomics**, uniform empty-tile early exit.
4. **`groundcover/pass.ts` (`buildGroundCoverScatterShaderWgsl`, `GROUNDCOVER_SCATTER_SHADER[_F16]_SUBGROUP_WGSL`):**
   - Gated on `deviceHasSubgroups(device)` (subgroup-size-agnostic) with progressive async fallback `(f16+sg -> f16 -> sg -> base)` (`usingSubgroupScatter` getter).
   - Replaces `wgClumpCount` + `wgClumpBase` + 3 `workgroupBarrier()`s with `subgroupAdd`, `subgroupExclusiveAdd`, `subgroupElect`, and `subgroupBroadcastFirst`: **`0 B` `var<workgroup>`, `0` `workgroupBarrier()`s (was 3), `0` WG atomics**.
5. **`post/exposure.ts` (`buildExposureReduceWgsl`, `EXPOSURE_REDUCE_SUBGROUP_WGSL`):**
   - Gated on `deviceSupportsSubgroup32(device)` with synchronous `try/catch` fallback (`usingSubgroupReduce` getter).
   - Replaces `sharedBins[64]` (`256 B`) and both serial 64-iteration lane-0 loops with parallel integer `subgroupExclusiveAdd(binCount)` + `subgroupAdd` across both SIMD32 (2×32) and Wave64+ (1×64) using `subgroupBroadcastFirst(li)` for spec-safe bin ordering.
6. **`post/bloom.ts` (`buildBloomWgsl`, `BLOOM[_F16]_SUBGROUP_WGSL`):**
   - Gated on `deviceSupportsSubgroup32(device)` with synchronous `try/catch` fallback (`usingSubgroupFused` getter).
   - Eliminates `1,536 B` `var<workgroup> quadTile` and `workgroupBarrier()` in `csDownFused` (and its async `BL_USE_SPEC` specialized pipelines) via register-only `subgroupShuffleXor(cellCol, 1u)` + `subgroupShuffleXor(pairX, 16u)` over `16x2` 32-aligned tile strips.

## Real Apple Metal 3 Hardware Verification (`Chrome 159.0.8154.6`, `apple · metal-3`, `subgroupMinSize = 32`, `subgroupMaxSize = 32`)

### 1. Real-GPU Compilation & Bit/ULP Parity (`src/device/subgroups.browser.test.ts` + 4 subsystem suites)
- `vitest run --project chromium-isolated src/device/subgroups.browser.test.ts src/reflections/pass.browser.test.ts src/clouds/pass.browser.test.ts src/groundcover/pass.browser.test.ts src/post/pass.browser.test.ts`: **`5/5` files / `29/29` tests PASS in `7.81 s`** (`0` WebGPU validation errors):
  - All 7 Pass 2 subgroup WGSL shader variants compiled with **`0` errors/warnings**.
  - **SSR `csClassifyTiles` (`128x96` even & `101x73` odd `tilesX=7`):** `usingSubgroupClassify = true`, **exact bit-for-bit equality** on `indirect`, `tileState`, `waterTiles`, `clearWaterTiles`, `wetTiles`, `clearWetTiles`.
  - **Clouds `reproj` (`256x192 -> 64x48`):** `usingSubgroupReproj = true`, **exact bit-for-bit equality** on `drawArgs[1]`, `tileFlags`, and sorted `tileCoords`.
  - **Groundcover `scatter` (`256x144` High grass neighborhood):** `usingSubgroupScatter = true`, **exact equality** on `clumps` (`> 50`) and `rocks`.
  - **Exposure `csReduce` (3 histogram shapes incl. cross-subgroup & empty):** `usingSubgroupReduce = true`, **exact bit-for-bit equality** on `histogramSnapshot[0..63]` and **`< 1e-5`** on `state[0]`.
  - **Bloom `csDownFused` (`640x512` & `607x515` odd-Retina with `1200` HDR fireflies):** `usingSubgroupFused = true`, **`< 2e-3` rel** (`<= 1` fp16 ULP).

### 2. Why 2-Tile-per-WG `(64, 1, 1)` Beat `(8, 4, 1)` on SSR `csClassifyTiles`
Real Apple Metal 3 ablation (`16`-block Thue-Morse `ABBAABBA`, batched GPU hardware timestamps at Retina `2429x1518`) revealed:
- Initial `(8, 4, 1)` (`14,440` WGs, `subY` loop) regressed `+12.5%` on `p50` (`49.15 -> 55.30 µs`) due to halving per-WG thread occupancy while keeping `14,440` threadgroup launches and serializing the two `textureGather` fetches.
- Upgrading to **`@workgroup_size(64, 1, 1)` 2-tile-per-WG (`7,220` WGs — HALF threadgroup launches — with explicit unrolled ILP=2 `textureGather` + `subgroupOr` / `subgroupShuffleXor`)** turned it into a rock-solid **`-38.2%` p50 (`-17.75 µs`) / `-53.0%` mean (`-32.94 µs`) / `-35.3%` p95** win!
- Similarly, ablating Clouds `reproj` proved zero-barrier `B1` (`0 B` TG, `0` barriers) beat 1-barrier `B2` (`+3.4%` slower).

### 3. Official Balanced 16-Block Thue-Morse `ABBAABBA` Hardware-Timestamp Benchmark (`apple · metal-3`, Retina `2429x1518` High-tier dispatch sizes, `0` GPU errors)

| Kernel (Retina `2429x1518` High-tier dispatch) | TG Mem / Barriers (`A -> B`) | `A` `p50 / mean` (µs) | `B` `p50 / mean` (µs) | Delta `p50` | Delta `mean` |
| --- | --- | ---: | ---: | ---: | ---: |
| **1. SSR `csClassifyTiles`** (`14,440 -> 7,220` WGs, `48` reps/block) | `4 B` / `2` -> **`0 B` / `0`** | `46.42 / 62.12` | **`28.67 / 29.18`** | **`-17.75 µs` (`-38.2%`)** | **`-32.94 µs` (`-53.0%`)** |
| **2. Clouds `reproj`** (`608x380`, `3,648` WGs, `64` reps/block) | `64 B` / `2` -> **`0 B` / `0`** | `29.70 / 36.10` | **`29.70 / 33.28`** | `0.00 µs` (`0.0%`) | **`-2.82 µs` (`-7.8%`)** |
| **3. Groundcover `scatter cs`** (`180x180`, `529` WGs, quiet `64` / loaded `128` reps) | `8 B` / `3` -> **`0 B` / `0`** | `10.24 / 10.75` *(quiet)* · `9.73 / 14.98` | **`9.22 / 9.09`** *(quiet)* · `11.26 / 14.66` | **`-1.02 µs` (`-10.0%` quiet)** | **`-1.66 µs` (`-15.4%` quiet) / `-2.1%`** |
| **4. Exposure `csReduce`** (`64` bins, `1` WG, `512` reps/block) | `256 B` / `1` + 2×64 serial -> **`24 B` / parallel** | `2.05 / 2.06` | **`1.79 / 1.81`** | **`-0.26 µs` (`-12.7%`)** | **`-0.25 µs` (`-12.1%`)** |
| **5. Bloom `csDownFused`** (`2429x1518 -> 303x189`, `912` WGs, `128` reps/block) | `1,536 B` / `1` -> **`0 B` / `0`** | `19.97 / 20.16` *(run 1)* · `20.48 / 27.71` | **`18.94 / 19.20`** *(run 1)* · `20.48 / 22.53` | **`-1.03 µs` (`-5.2%`) / `0.0%`** | **`-0.96 µs` (`-4.8%`) / `-18.7%`** |

### 4. Real-Engine `1920x1080` Hardware Visual Parity (`pnpm bench --visual --hardware`, `apple · metal-3`, `0` errors)
- `ref-first-light`: **PASS** (`0.11%` changed, `mean Δ=0.07`)
- `ref-from-the-ridge`: **PASS** (`0.91%` changed, `mean Δ=0.51`)
- `ref-into-the-star`: **PASS** (`0.08%` changed, `mean Δ=0.09`)
- `ref-long-dusk`: **PASS** (`0.00%` changed, `mean Δ=0.02`)

## Checks
- `pnpm --filter @arcward/render typecheck` + `biome check .` (`1,149` files): PASS (`0` errors, `0` warnings).
- `vitest run --project node` on 6 suites × 5 repeats (`device/subgroups`, `reflections/ssr`, `clouds/lifecycle`, `groundcover/pass`, `post/exposure`, `post/bloom`): `6/6` files / `73/73` tests × 5 PASS.
- Real Apple Metal 3 browser suites (`subgroups`, `reflections/pass`, `clouds/pass`, `groundcover/pass`, `post/pass`): `5/5` files / `29/29` tests PASS (`7.81 s`, `0` GPU validation errors).
- Full uncached `[chromium-slot]` `pnpm check`: queued on final commit.
