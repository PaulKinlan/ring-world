# 2026-12-08 — `render-post` (#155): Exposure, bloom, tone map and grade

- **Tool / model:** Antigravity (`gemini-pro-next` / `auto`, worker `@render-post`)
- **Issue:** #155 (`docs/tasks/render-post.md`)
- **Branch:** `antigravity/render-post-155` (branched from `main` `68c4b3f`)
- **Status:** In progress (staged behind isolated local contract mirror while `#151` PR #334 and `#152` `render-hifi-integration` land on `main`; PR stays draft until both merge).

## Plan

1. Match `contract-render-hifi` (PR #334) with a clearly marked local mirror inside `packages/render/src/post/contract-mirror.ts` (`PASS_ORDER.post = 850`, extended frame uniform layout / offsets, art dials, `QualityLevel` / `QUALITY_LEVEL_OF`, provisional `POST_BUDGET_MS`, and optional hand-over hooks matching `render-core` `PostToneMapHook`).
2. Write unit tests first (`exposure.test.ts`, `bloom.test.ts`, `tonemap.test.ts`, `pass.test.ts`):
   - 64-bin log2 luminance histogram binning, per-ring-class log2 EV range, star-disc exclusion, and target exposure from the 50th–90th percentile of synthetic histograms.
   - Asymmetric adaptation speeds (~1 s brightening / up, ~3 s darkening / down), frame-rate independence, zero-dt / reset handling, and star-glare stability (no pumping).
   - Dual-filter 6-level threshold-free energy-conserving bloom mip dimensions, upsample normalization (conserving energy on uniform fields instead of diverging), Karis/luma firefly suppression on level 0, and `bloom = 0` bypass semantics.
   - Hill/BakingLab ACES-fitted filmic tone map matching `demos/proof-of-look/src/wgsl-passes.js` (`POST`): monotonicity across HDR luminance range, matching demo default look within 2%, named dials (white balance from star class, lift/gamma/gain grade, vignette, grain, bloom, exposure, saturation).
   - Pass wiring: `order === 850`, zero per-frame allocations after warmup, post-tone-map flash-limit hook invoked last on output target.
3. Implement `packages/render/src/post/`:
   - `contract-mirror.ts` (temporary; removed when `#151` + `#152` merge)
   - `exposure.ts` + `exposure.wgsl` (64-bin log2 luminance histogram compute shader + reduction/adaptation compute shader + pure CPU reference functions)
   - `bloom.ts` + `bloom.wgsl` (6-level threshold-free dual-Kawase downsample with level-0 firefly suppression & energy-conserving weighted upsample pyramid)
   - `tonemap.ts` + `tonemap.wgsl` (ACES-fitted curve ported from `demos/proof-of-look` `POST`, star-class white balance, lift/gamma/gain grade, vignette, blue/hash grain, optional sRGB encode)
   - `pass.ts` (default-exports `RenderPassFactory`, order 850, encodes exposure -> bloom -> tone map/grade -> post-tone-map flash-limit hooks; guarded cleanly so it cooperates both with M1 `FrameContext` and `render-hifi-integration` output hand-over)
   - `workbench.ts` + `packages/render/workbench/post.html` (standalone synthetic HDR scene with star disc toggle, exposure/adaptation graph, and interactive art-dial sliders)
   - `tools/bench/gpu-checks/render-post.ts` (GPU check entry measuring post GPU time against laptop 0.3 ms / hero 0.25 ms budgets, reference views, and star turn-towards/away anti-pumping trace)
4. Add browser WebGPU tests (`pass.browser.test.ts`) verifying WGSL compilation, GPU histogram & adaptation, bloom energy conservation & firefly suppression, and tone map output parity with the CPU/demo reference.
5. Once `#151` and `#152` merge on `main`, merge `origin/main`, delete `contract-mirror.ts`, switch to `@arcward/core` and `frame/` hand-over contracts, update the integration tests, run `pnpm check`, and run headless Mac Metal 3 `--gpu-check render-post`.

## Session notes

- Claimed `#155` at `2026-12-08T12:18Z`.
- Checked `demos/proof-of-look/src/wgsl-passes.js` (`POST`, lines 942–1019) and `demos/proof-of-look/src/renderer.js` (lines 352–357, 620–635).
- Draft PR opened to hold the 30-minute lock per `AGENTS.md`.
