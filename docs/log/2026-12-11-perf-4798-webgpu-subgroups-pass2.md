# 2026-12-11 — WebGPU `subgroups` Pass 2: Zero-Barrier Compute Reductions across SSR, Clouds, Groundcover, and Post (Refs #4798)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/perf-4798-webgpu-subgroups-pass2`
**Refs:** `#4798` (Chrome Capabilities WebGPU extensions — `subgroups`), follow-up to `PR #4803` (`8afa40e16`)

## Why

Following `PR #4803` (zero-barrier `subgroups` resolve -> bloom seed, `-32%` to `-40.5%` `gpu.post`), an audit of every `workgroupBarrier()` and `var<workgroup>` compute shader in `packages/render/src/` identified five every-frame High-tier compute reductions that still allocate workgroup shared memory, execute multiple `workgroupBarrier()` stalls, or suffer workgroup atomic contention / serial lane-0 loops:

1. **SSR 16×16 tile classifier (`reflections/ssr.ts`, `csClassifyTiles`):** runs `14,440` workgroups/frame at Retina `2429x1518` (`20,340` at `2880x1800`, `8,160` at `1080p`) inside `gpu.reflections` (`0.21–0.39 ms p50`), using `@workgroup_size(8, 8, 1)` + `var<workgroup> wgFlags: atomic<u32>` + 64-way `atomicOr` + 2 `workgroupBarrier()`s.
2. **Clouds temporal reproject & sparse 32×32 tile classifier (`clouds/pass.ts`, `CLOUD_REPROJECT_WGSL`):** runs `3,648–5,130` workgroups/frame inside `gpu.clouds` (`0.28–0.55 ms p50`), using `var<workgroup> wgTiles: array<atomic<u32>, 16>` (`64 B`) + up to 256 shared-memory `atomicOr`s/WG + 2 `workgroupBarrier()`s around the heavy `reprojPixel()` body.
3. **Groundcover clump stream compaction (`groundcover/scatter.wgsl` + `groundcover/pass.ts`):** holds 48-byte `ClumpInstance` (12 live registers) across 3 `workgroupBarrier()`s + 64-way `atomicAdd(&wgClumpCount, 1u)` every frame.
4. **Auto-exposure 64-bin percentile reduction (`post/exposure.ts`, `csReduce`):** runs every frame inside `gpu.post` with `sharedBins[64]` (`256 B`) + 2 serial 64-iteration loops on lane 0.
5. **Fused bloom downsample (`post/bloom.wgsl` + `post/bloom.ts`, `csDownFused`):** allocates `1,536 B` `var<workgroup> quadTile: array<vec3<f32>, 128>` + `workgroupBarrier()` to reduce `2x2` quarter-res quads into `1/8`-res on non-seeded / low-tier / reset frames.

## What changed

Strictly scoped inside `packages/render/src/{device,reflections,clouds,groundcover,post}/` plus this log (`0` edits to `packages/core/`, `apps/web/`, `hdr/`, `frame/{output,renderer}.ts`, `signal-fires/`, or `pnpm-lock.yaml`):

1. **`device/subgroups.ts` (+ `device/subgroups.test.ts`, `device/subgroups.browser.test.ts`):**
   - Adds `deviceHasSubgroups(device)` (any `subgroup_size`), `deviceSupportsSubgroup32(device)` (`subgroupMinSize >= 32` via `deviceSubgroupInfo`), and `setComputeSubgroupsEnabled(enabled)` / `isComputeSubgroupsEnabled()` global A/B toggle for paired real-GPU verification.
2. **`reflections/ssr.ts` (`buildSsrClassifyWgsl`, `SSR_CLASSIFY_SUBGROUP_WGSL`):**
   - Gated on `deviceSupportsSubgroup32(device)` with synchronous `try/catch` fallback to `SSR_CLASSIFY_WGSL` (`usingSubgroupClassify` getter).
   - Runs a single 32-lane `@workgroup_size(8, 4, 1)` subgroup per `16x16` tile (`subY = 0..1` covering all 8 rows with monotone `||` accumulation) and reduces `localBits` via `subgroupOr(localBits)`: **`0 B` `var<workgroup>`, `0` `workgroupBarrier()`s (was 2), `0` WG atomics**, bit-for-bit identical output.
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

## Verification

### Off-GPU Checks
- `pnpm --filter @arcward/render typecheck` + `biome check .` (`1,149` files): PASS (`0` errors, `0` warnings).
- `vitest run --project node src/device/subgroups.test.ts src/reflections/ssr.test.ts src/clouds/lifecycle.test.ts src/groundcover/pass.test.ts src/post/exposure.test.ts src/post/bloom.test.ts --repeats 5`: `6/6` files / `73/73` tests × 5 PASS (`694 ms`).
- `pnpm check --browser=none`: PASS in `27 s` (`19/19` repo checks `6.7 s`, `7/7` Turbo tasks `16.7 s`: `@arcward/render:test:node` `299/299` files / `2,118/2,118` tests, `@arcward/web:test:node` `303/303` files / `1,752/1,752` tests, `biome` `1,149` files, `tsc`, `vite build`).

### Real Apple Metal 3 Hardware Verification (Pending `[gpu-lock]` / `[chromium-slot]`)
- `src/device/subgroups.browser.test.ts` real Metal 3 shader compile + bit/ULP A-vs-B parity across all 5 kernels.
- Paired balanced `ABBAABBA` Apple Metal 3 benchmark (`setComputeSubgroupsEnabled(false)` vs `true`) across flagship High-tier scenes.
- Full uncached `pnpm check` on the final committed SHA.
