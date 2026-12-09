---
id: perf-metal3-bare-slash-60fps
title: "Phase 2 Apple Metal 3 Bare-`/` 60fps+ Roadmap (Terrain, Reflections, Post/Resolve, GroundCover, Sky)"
milestone: M1.5
wave: 26
package: packages/render
owns:
  - packages/render/src/terrain/**
  - packages/render/src/reflections/**
  - packages/render/src/post/**
  - packages/render/src/groundcover/**
  - packages/render/src/sky/**
depends_on:
  - render-terrain
  - render-reflections
  - render-post
  - render-ground-cover
  - render-sky
  - perf-metal3-gpu-scoreboard-and-timer-fix
critical_path: false
size: M
design:
  - 04-rendering.md
  - 08-performance-and-observability.md
  - 34-rendering-pipeline.md
---

## Goal

Drive the default bare-`/` scene cleanly below tier GPU budgets (`<= 8.0 ms` `laptop 1080p low`, `<= 12.0 ms` `hero 1440p high` with wide 60fps headroom across steep canyon views) on Apple Metal 3 hardware, sharded one pass folder at a time:
1. **`GpuTimer.MAX_SEGMENTS = 32` truncation (`#1577`) & `PostPass` `autoExposure: false` TBDR timer hygiene (`#2280`):** prevent `gpu.resolve` / `gpu.post` omission when `34+` passes run concurrently and ensure paired single-pass-per-submit timestamp hygiene on Apple Metal 3 TBDR.
2. **`TerrainPass` (`#1579`, `great-noon-walk` `p50`: `0.844 ms` laptop / `2.098 ms` hero; `ref-into-the-ground` `1080p high`: `3.892 ms` `p50` / `4.927 ms` `p95`, prepass `2.192 ms`):** close Phase 2 overdraw, steep-slope triplanar/LOD ALU, and depth-prepass costs (`0.621 ms` laptop / `1.801 ms` hero vs `0.400 ms` `gpu.prepass` `#794`).
3. **`ReflectionsPass` (`hero 1440p`: `0.612 ms` vs `0.500 ms` budget):** cut unnecessary SSR march/resolve cost on dry/high-roughness pixels and tune workgroup/sampling bandwidth while preserving `< 1 LSB` parity.
4. **`PostPass` + `ResolvePass` (`laptop 1080p`: `0.784 ms` vs `0.700 ms`; `hero 1440p`: `1.143 ms` vs `0.600 ms`):** already ~`170–184 GB/s` on M4 Pro (`273 GB/s` peak); track motion-load/workgroup layout (`csResolve` `8x8` `-2.8%` bit-exact) and document any `packages/core` target-format follow-up if budgets demand lower memory traffic.
5. **`GroundCoverPass` & `SkyPass` (`SkyPass` `0.058–0.075 ms` @ `1080p`, `0.100–0.129 ms` @ `1440p`):** preserve conservative plate u-band/frustum culls (`scatter.wgsl`, `sky.wgsl`), verify shared-pass coalesced attribution, and track remaining prepass/shade reductions without visual regression.

## Consumes

- Hardware scoreboard baselines from `docs/log/2026-12-09-m2-m6-metal3-scoreboard.md`, `docs/log/2026-12-09-metal3-post-resolve-audit.md`, `docs/log/2026-12-09-perf-736-groundcover-metal3.md`, and `docs/log/2026-12-09-perf-736-sky-pass-metal3.md`.
- `tools/bench` Metal 3 Playwright runner under serialized `[gpu-lock]` FIFO ownership (`durationS: 4`, `--enable-dawn-features=disable_timestamp_query_quantization`, paired ABBA/BAAB single-pass-per-submit harness for micro-passes).

## Produces

- Independent single-folder performance PRs (`packages/render/src/terrain/`, `packages/render/src/reflections/`, `packages/render/src/post/`, `packages/render/src/groundcover/`, `packages/render/src/sky/`) each carrying measured before/after Metal 3 `p50`/`p95` histograms and bit-exact or `< 1 LSB` `rgba16float` parity checks.
- Isolated bug fix PRs for `#1577` (`GpuTimer` segment headroom), `#1579` (steep-face `TerrainPass` + prepass spike), and `#794` (`gpu.prepass`).

## Steps

1. Measure baseline ABBA/BAAB Metal 3 timings and `rgba16float` parity readbacks per target pass before any WGSL edit (using SwiftShader first for WGSL compilation sanity before claiming the Mac `[gpu-lock]`).
2. Land `PostPass` `autoExposure: false` TBDR timestamp fix (`#2280`) and `GpuTimer.MAX_SEGMENTS` headroom (`#1577`) so scoreboard telemetry cannot drop tail passes.
3. Optimize `TerrainPass` + prepass (`ref-into-the-ground` `3.892 -> <= 2.200 ms`) and `ReflectionsPass` (`hero 1440p` `0.612 -> <= 0.500 ms`), verifying `0` WebGPU validation errors and full Node + browser render tests on each PR.
4. Re-capture `docs/log/*metal3-scoreboard*` across `laptop`, `1080p high`, `1440p hero`, and `ref-into-the-ground` to verify every bare-`/` pass sits within `GPU_PASS_BUDGETS_MS`.

## Definition of done

- `great-noon-walk__laptop` stays `<= 2.8 ms` (`p95 <= 4.8 ms`), `great-noon-walk__hero` stays `<= 7.1 ms` (trending `<= 6.0 ms`), `ref-into-the-ground` `gpu.terrain` drops inside `<= 2.200 ms`, `gpu.reflections` at `1440p` hits `<= 0.500 ms`, and `gpu.prepass` improves toward `<= 0.400 ms` (`#794`).
- Zero parity regressions (`rgba16float` readback verified on Metal 3 for every shader change), zero `WebGPU` validation errors, and full `biome`, `tsc`, Node Vitest, Metal 3 `.browser.test.ts`, and `tools/check` pass on every pass PR.

## Needs a real GPU

- Paired Metal 3 ABBA/BAAB micro-benchmarks + `tools/bench` full-frame `laptop` / `hero` / `ref-into-the-ground` before-and-after runs under `[gpu-lock]` for every render pass optimization.

## Out of scope

- Changing `RENDER_TARGETS` pixel formats in `packages/core` inside a pass-optimization PR (must be proposed as an explicit `contract-*` change + decision record if pursued for `ResolvePass`/`PostPass` bandwidth limits).
