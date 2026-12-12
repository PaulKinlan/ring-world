# 2026-12-12 — Track B GPU Hill-Climbing Iteration #4: `packages/render/src/ambient/**` (`Refs #5376, Refs #4722`)

- **Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-4-ambient` (off `origin/main` `a5f443d63`)
- **Author:** `[antigravity render-taa]`
- **Files owned:** `packages/render/src/ambient/{gtao-shader.ts,gtao.wgsl,pass.ts,gtao.test.ts,pass.browser.test.ts}` and this log (`100%` disjoint from `terrain/`, `water/`, `shadows/`, `frame/`, `groundcover/`, `atmosphere-hifi/`, `terrain-clipmap/`, `apps/web/`).
- **Method:** `docs/design/64-perf-dashboard-and-hill-climbing.md` + `docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md` paired `ABBAABBA` Metal 3 GPU timestamp evaluation (`gpu.ambient` / `gpu.frame` + DVFS `/ gpu.resolve`) + `17/17` `@arcward/tool-bench` visual parity.

## 1. Static Shader & Occupancy Audit (`origin/main`)

1. **`csGtao` (`gtao.wgsl`):**
   - When `slices == 1u` (`DEFAULT_GTAO_CONFIG`), the slice accumulation loop still computed `projNLen = projNLen2 * invProjN`, accumulated `visSum` / `weightSum`, and divided `visSum / max(weightSum, 1e-4)`, where `projNLen` cancels identically.
   - Eager `select(0.0, exp2(log2(max(rawAo, 1e-6)) * ...), rawAo > 1e-6)` evaluated `log2()`, `exp2()`, and `smoothstep(fadeStart, fadeEndSafe, linZ)` on every non-sky thread, including the `~70%` of open surface pixels with `rawAo >= 0.9999`.
   - `evalGtaoTap` ran a redundant `max(0.0, ...)` inside `clamp(1.0 - ..., 0.0, 1.0)`.
2. **`csTemporalBilateral` (`gtao.wgsl`):**
   - Always performed a `180`-texel cooperative load into `var<workgroup> tileAoZ` + `workgroupBarrier()` across `4` SIMD32 subgroups even on 100% sky/far workgroups.
   - Ran `8` `abs()`, `8` `exp2()`, `dot`, `m1/m2`, and division on completely unoccluded `3x3` neighborhoods (`min9 >= 0.9999`) before line 443 skipped `motionTex`/`historyPrev`.
3. **Subgroups (`deviceHasSubgroups`):**
   - Added uniform-control-flow `subgroupAll` early-outs (`enable subgroups;` with graceful fallback to non-subgroup pipelines) so whole 32-lane Metal SIMD groups retire cleanly on uniform sky/far tiles.

## 2. Structural Refactor & Hypotheses Staged

- Extracted WGSL composition and shader variant builders into `packages/render/src/ambient/gtao-shader.ts` (`<= 600` LOC), reducing `packages/render/src/ambient/pass.ts` from `1516` to `~1412` LOC.
- **`H1` (`gtao.wgsl`):** `slices == 1u` algebraic elimination + `rawAo < 0.9999` gating of `smoothstep`/`log2`/`exp2` + `allClear` (`min9 >= 0.9999`) bypass in `csTemporalBilateral` + `evalGtaoTap` clamp cleanup.
- **`H2` (`gtao-shader.ts` `directBilateral`):** Lock-free L1-cached `csTemporalBilateral` removing `tileAoZ` shared memory and `workgroupBarrier()` so sky/far pixels exit after 1 `textureLoad`.
- **`H3` (`gtao-shader.ts` + `pass.ts` `enableSubgroups`):** `deviceHasSubgroups`-gated `subgroupAll` wave-uniform early-out in `csGtao` and `csTemporalBilateral`.

## 3. Verification

- **Ambient Node suite (`vitest run --project node src/ambient/`):** pending Part-1 strict check below.
- **Metal 3 Paired `ABBAABBA` Benchmark & Visual Parity (`[chromium-slot]`):** queued behind Part-1 audit.
