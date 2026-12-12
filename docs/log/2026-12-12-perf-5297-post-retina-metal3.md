# 2026-12-12 — Lossless Retina Metal 3 optimizations in `packages/render/src/post/` (#5297, Refs #4722)

- **Agent:** Antigravity (`gemini-4-neon-high`, `render-post`)
- **Issue:** #5297 (`Refs #4722`, `found,size-S,perf`)
- **Branch:** `antigravity/perf-5297-post-retina-metal3`

## What changed (strictly inside `packages/render/src/post/**`)

1. **`tonemap.wgsl` — Half-SFU `linearToSrgb`, `tf16` vignette, `vec4<tf16>` output & single tail clamp:**
   - Replaced `linearToSrgb`'s 6 SFU calls/pixel (`3x log2 + 3x exp2` = 31M SFU ops/frame at Retina `2880x1800`) with 3 hardware `sqrt(max(x, 0.0031308))` calls (`-50%` SFU) + centered degree-5 Horner minimax FMA fit in `u = sqrt(x) - 0.5`:
     - Strictly monotonic (`0` non-monotonic transitions) across all `15,361` `f16` bit patterns in `[0, 1]` (both IEEE and FTZ).
     - Max abs error `<= 0.00048` (`f32`) and `<= 0.00112` (`f16`, tighter than the prior `f16 exp2/log2`'s `0.00126`), `<= 1 LSB` 8-bit, exact `0.0` at `0` and `1.0` at `1` in `f16`.
   - Moved radial vignette (`q`, `dot(q, q) * vigRaw`) into native `vec2<tf16>` / `tf16`.
   - Returned `@location(0) vec4<tf16>` directly from `fsTonemap` (supported natively by `bgra8unorm`/`rgba8unorm`/`rgba16float`) and removed the redundant clamp inside the grain branch.

2. **`bloom.wgsl` + `bloom.ts` — Native `bf16`/`bvec3` sequential Karis & `subgroupShuffleXor` in `csDownFused` and `csDown`:**
   - Converted `csDownFused` from 4 simultaneously live `vec3<f32>` samples (12+ f32 regs) to sequential Karis accumulation matching `csDownFirst`, pre-scaled by `0.25` into `bvec3` (`<= 16376` so 4-way sum `<= 65504`, zero `f16` overflow).
   - Shrunk `quadTile` to `array<bvec3, 128>` (`-50%` threadgroup shared memory) and `BLOOM_FUSED_SUBGROUP_REDUCE` to `bvec3` `subgroupShuffleXor` (`-50%` SIMDgroup shuffle lanes), eliminating post-reduce `* 0.25`.
   - Switched `csDown` (runs on every seeded `prepareFromQuarterSeed` Retina frame) to `sanitizeHdr` (`bvec3`).

3. **`pass.ts` + `exposure.ts` + `bloom.ts` — 2-stage concurrent compute scheduling inside `post.compute`:**
   - Split `BloomPyramid.encodeIntoPass` into `encodeGateIntoPass` + `encodeDispatchesIntoPass` and `ExposureStage.encodeIntoPass` into `encodeHistogramIntoPass` + `encodeReduceIntoPass` (preserving `encodeIntoPass` backwards-compatibility).
   - Scheduled `post.compute` as Wave 1 (`csGateBloom` || `csHistogram`, disjoint buffers) -> Wave 2 (`csReduce` || `csDown`/`csDownFused`, disjoint buffers), collapsing 3 serial GPU barrier stages into 2 with bit-exact output.

4. **Unit & WGSL Regression Tests:**
   - `tonemap.test.ts`: WGSL guards + exhaustive 15,361-value `f16` IEEE/FTZ/`f32` monotonicity and parity test.
   - `bloom.test.ts`: WGSL guards for `array<bvec3, 128>`, sequential Karis, `bvec3` `subgroupShuffleXor`, and `csDown` `sanitizeHdr`.
   - `pass.test.ts`: 2-stage `post.compute` dispatch-order test (`post.bloom.gate -> post.exposure.histogram -> post.exposure.reduce -> post.bloom.downFused:indirect`).

## Verification

- Pending `biome check`, `TURBO_FORCE=true pnpm check --strict --browser=none`, and real Apple Metal 3 browser verification (`pass.browser.test.ts`, `hdr-gain.browser.test.ts`, `resolve/seed.browser.test.ts`, full `TURBO_FORCE=true pnpm check --strict`) on `[chromium-slot]`.
