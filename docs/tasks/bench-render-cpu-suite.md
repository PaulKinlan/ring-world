---
id: bench-render-cpu-suite
title: "Pure JS/TS-first and WASM-vs-TS render CPU encode, culling, geometry & 29-WASM residency benchmark suite in @arcward/render"
milestone: M4
wave: 38
package: packages/render
owns:
  - packages/render/src/**/*.bench.ts
  - packages/render/package.json
depends_on: []
critical_path: false
size: M
design:
  - 04-rendering.md
  - 08-performance-and-observability.md
  - 34-rendering-pipeline.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Benchmark the entire CPU side of `@arcward/render` (`287,500` runtime TS LOC, `29` checked-in `.wasm` modules reserving `9.69 MiB` in the render worker, `0` `.bench.ts` files today) against `FRAME_BUDGET_MS.renderCpu <= 3.0 ms/frame`. Put pure JS/TS CPU work FIRST — uniform packing, pass orchestration, frustum culling, terrain LOD selection, foliage/model/structure instance staging, geometry building, atlas generation, and `GpuTimer` readback (`#5608`) — alongside apples-to-apples pure-TS vs. WASM comparisons across all `29` render WASM kernels (especially heavy-memory cold builders like `cull-pack-kernel` `27 pg`, `world-markings/atlas-kernel` `22 pg`, `building-kernel` `16 pg`, `models/glb-kernel` `16 pg`, `inscriptions/atlas-kernel` `8 pg`, and `shadows/cascades-kernel`) so we have a complete CPU-side companion to the Apple Metal 3 GPU scoreboard.

## Consumes

- Existing `@arcward/render` CPU-side modules (running headlessly in Node via mock/null WebGPU encoders where needed, plus pure math/geometry/cull/pack functions directly).
- Existing `FRAME_BUDGET_MS.renderCpu` (`3.0 ms`), `BUDGETS.modelLoadMs` (`8 ms`), `BUDGETS.modelSitesMs` (`1 ms`) from `@arcward/core`.
- Existing pure-TS fallback toggles across `packages/render/src/**/wasm/`.

## Produces

- `packages/render/src/encode-and-cull.bench.ts`: pure-JS/TS vs. WASM benchmarks for per-frame CPU hot paths — `terrain/select` (`select-kernel`, `11 pg`), `models/cull-pack` (`cull-pack-kernel`, `27 pg`), `shadows/cascades` (`cascades-kernel`, SIMD), `atmosphere-hifi/luts` (`luts-kernel`, SIMD), `frame` uniform packing, pass scheduling, and frustum math (pure TS).
- `packages/render/src/geometry-and-atlases.bench.ts`: pure-JS/TS vs. WASM benchmarks for geometry/mesh builders & intermittent cold builders — `digging/surface-nets`, `building-kernel` (`16 pg`), `models/glb-kernel` (`979 B` / `16 pg`), `world-markings/atlas-kernel` (`22 pg`), `inscriptions/atlas-kernel` (`8 pg`), `ambient/horizon-kernel` (`663 B` / `2 pg`), `atmosphere/lut-kernel` (`12 pg`, tree-shaken!), and procedural foliage/water/cloud CPU prep.
- `packages/render/src/particles-and-wildlife.bench.ts`: pure-JS/TS vs. WASM benchmarks for ambient CPU placement/packing kernels (`canopy-spores`, `canyon-swifts`, `migration-flocks`, `rim-wall-plumes`, `cloud-virga`, and remaining render WASM modules) measuring per-frame savings vs. permanent linear memory residency.
- `packages/render/package.json`: additive `"bench": "vitest bench --run"` script.

## Steps

1. Inventory all CPU-side `@arcward/render` hot loops (both zero-WASM pure-TS modules and all `29` WASM-backed modules) and confirm Node-runnable entrypoints with zero GPU device requirement.
2. Write the three `.bench.ts` suites measuring pure JS/TS FIRST, then WASM comparisons on identical deterministic camera/world inputs with checksum sinks.
3. Compute and print `p50`/`p95` ms, speedup ratio, cold compile/instantiate ms, linear memory pages, `N_amortize`, and `renderCpu <= 3.0 ms` budget share for every measured path — explicitly evaluating whether cold one-shot kernels (`glb-kernel`, `world-markings/atlas`, `inscriptions/atlas`, `horizon-kernel`) pass or fail the Design 70 lifecycle gate.
4. Add `"bench"` to `packages/render/package.json` without changing dependencies or `pnpm-lock.yaml`.
5. Run `pnpm --filter @arcward/render bench`, `tsc --noEmit`, `biome check`, and `@arcward/render` Node tests; record full CPU table + tie-in notes to Metal 3 GPU scoreboard (`tools/bench/src/scoreboard.ts`) in `docs/log/YYYY-MM-DD-bench-render-cpu-suite.md`.

## Definition of done

- `pnpm --filter @arcward/render bench` executes cleanly in Node (`< 60 s`, zero Chromium/GPU required) and reports pure-JS/TS and WASM-vs-TS metrics across all major CPU render paths and all `29` render WASM kernels.
- Explicitly produces objective lifecycle verdicts for high-residency render kernels (`cull-pack`, `world-markings/atlas`, `building`, `glb-kernel`, `inscriptions/atlas`, `select-kernel`, `luts-kernel`).
- Zero edits outside `packages/render/src/**/*.bench.ts` and `packages/render/package.json` (plus work log).
- `pnpm check --strict` passes on the PR head.

## Needs a real GPU

- None strictly required for pure-Node CPU benchmarks; optionally cross-reference one existing Metal 3 `render.encode` histogram from `docs/log/gpu/` in the work log to validate Node CPU ranking against real-browser `render.encode` share.

## Out of scope

- Modifying shaders, WebGPU pipelines, `GpuTimer` (`#5608`), or `.wat`/`.wasm` runtime loaders (owned by `perf-wasm-residency-and-consolidation`).
- Editing `packages/core` or `tools/bench`.
