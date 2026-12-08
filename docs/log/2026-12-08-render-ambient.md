# 2026-12-08 — `render-ambient` (`#158`)

- **Tool / model:** Antigravity (`gemini-pro-next` / `@render-trees`)
- **Branch:** `antigravity/render-ambient-158` (branched from `origin/main` `49cf21a`)
- **Task spec:** [docs/tasks/render-ambient.md](../tasks/render-ambient.md)
- **Issue:** `#158` (`render-ambient`: Ambient occlusion: baked horizon plus screen-space GTAO)

## Status

In progress — draft PR opened to lock `#158`. Staging cleanly inside `owns` with a small, isolated local mirror (`packages/render/src/ambient/contract-mirror.ts`) matching `#151` (`PR #334`) while upstream `#151` (`contract-render-hifi`), `#152` (`render-hifi-integration`), and `#157` (`render-taa`) land.

## Planned deliverables

- `packages/render/src/ambient/contract-mirror.ts` — temporary isolated mirror of `PASS_ORDER.ambient = 160`, `QualityLevel` / `QUALITY_LEVEL_OF`, `AMBIENT_TARGET_FORMAT = 'r8unorm'`, `AMBIENT_TARGET_SCALE = { laptop: 0, hero: 0.5 }`, and `FrameTargetsMirror` (deleted once `#151` + `#152` merge).
- `packages/render/src/ambient/horizon.ts` + `horizon.wgsl` + `horizon.test.ts` — 8-direction terrain horizon occlusion matching `demos/proof-of-look` `MAP_DERIVE` (both pure CPU bake + WGSL compute shader baking into an `r8unorm` texture / layer alongside terrain heights), tested against flat plane (`= 1.0`) and analytic hemispherical/parabolic bowls.
- `packages/render/src/ambient/gtao.ts` + `gtao.wgsl` + `gtao.test.ts` — Jimenez (2016) Practical Realtime Strategies for Accurate Indirect Occlusion (half-resolution multi-slice screen-space horizon integration with distance falloff to prevent halos around tree trunks, normal-projected analytic cosine integral, spatial-temporal rotated direction offset), temporal reprojection & variance-guided neighbourhood clamping via `motion`, and depth+normal-aware bilateral upsample/denoise — all fused into a **single `GPUComputePassEncoder`** (for minimal Apple Metal 3 pass overhead, hero budget `0.6 ms`).
- `packages/render/src/ambient/ambient-at.wgsl` — `ambientAt(...)` + `applyAmbientOcclusion(...)` include scaling **only** the indirect ambient term (never direct light), returning baked horizon AO on `laptop` and combining baked horizon AO with depth-aware bilateral half-res GTAO on `hero`.
- `packages/render/src/ambient/pass.ts` + `pass.browser.test.ts` — default-exported `RenderPassFactory` at `PASS_ORDER.ambient = 160`, gated behind `flag = 'render-ambient'`, skipping GTAO on `laptop` tier (`low` quality, leaving baked horizon occlusion only), reading prepass `depthView`, `normalRoughness`, and `motion` and writing `ambient` (`r8unorm` half-res via `storage` + render/copy helper or `render` pass targeting `r8unorm` since WebGPU core `r8unorm` is not `STORAGE_BINDING` unless checked — using `rgba16float`/`r32float` ping-pong history inside the single compute pass and finalizing cleanly into `r8unorm` `ambient`!), zero steady-state allocations, clean device-loss recovery.
- `packages/render/workbench/ambient.html` + `src/ambient/workbench.ts` — interactive forest-floor scene with trunks over a rolling bowl valley, displaying side-by-side / toggled: Lit (AO on), Lit (AO off — showing direct light is strictly untouched), Raw GTAO, Baked Horizon AO, and Combined AO, plus trunk-halo inspection stop.
- `tools/bench/gpu-checks/render-ambient.ts` — headless-by-default macOS Metal WebGPU benchmark (hero `0.6 ms` budget at `1440p` internal half-res + `1080p` reference) and forest-floor with/without AO captures.
