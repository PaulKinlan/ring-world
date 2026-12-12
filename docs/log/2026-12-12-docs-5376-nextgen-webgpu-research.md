# 2026-12-12 — Deep Sweep Workstream 8: Next-Gen WebGPU Rendering Research (`Refs #5374, Refs #5376`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/docs-5376-nextgen-webgpu-research` (off `origin/main` `94ee790d5`)
- **Issues:** `Refs #5374`, `Refs #5376` (Deep Sweep Workstream 8 — Next-Gen WebGPU Rendering Research)

## Summary

Authored `docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md`, strictly grounded in Arcward's `packages/render/src/` architecture and directly observed Apple Metal 3 (`2880x1800 -> 2429x1518 high`) benchmark logs:

1. **Verified Current Baseline & Gaps:**
   - Audited `device/{device.ts,capabilities.ts,subgroups.ts}`, `frame/{renderer.ts,coalesce.ts}`, `prepass/pass.ts`, `terrain/{pass.ts,cache.ts,terrain-material.wgsl,materials/library.ts}`, `trees/{pass.ts,cull.wgsl,shadow-caster.ts}`, `groundcover/{pass.ts,scatter.wgsl}`, `clouds/{pass.ts,noise.ts,shadowmap.ts}`, `reflections/{hiz.wgsl,ssr.wgsl}`, `atmosphere-hifi/{pass.ts,froxel.wgsl}`, and `resolve/{pass.ts,resolve.wgsl,resolve-seed.wgsl,dynres.ts}` alongside `docs/design/34-rendering-pipeline.md` and Apple Metal 3 logs (`metal3-scoreboard-v6`, `terrain-prepass-lean2`, `terrain-frag-diet`, `webgpu-subgroups-pass2`, `resolve-diet`, `resolve-subgroups-bloom-seed`, `clouds-retina-metal3`, `trees-cull-metal3-f16`, `fauna-gpu-budget`).
2. **Evaluated All 7 Modern WebGPU Techniques (Fidelity + Retina/Mobile `60 fps`):**
   - **T1:** Visibility Buffer / Deferred Material Pass (`r32uint` hardware raster + wave-uniform compute resolve).
   - **T2:** GPU-Driven Indirect Culling & Reversed-Z `min` Multi-Mip Hi-Z Depth Pyramid.
   - **T3:** Compute-Driven Foliage / Groundcover / Scenery Instancing & 2.5D Octahedral Impostors.
   - **T4:** Hardware Subgroups (`subgroupBallot`/`subgroupAdd` wave compaction in `cull.wgsl` + single-pass Hi-Z SPD; documenting empirical Metal 3 anti-patterns from `resolve-diet` and `resolve-subgroups-bloom-seed`).
   - **T5:** Temporal Upscaling (TAAU) with `r8unorm` Reactive Mask + Fused PostPass RCAS.
   - **T6:** Sparse Virtual Texturing / Toroidal Terrain Clipmap Caching (`evaluateTerrainSurfaceGrad` amortization).
   - **T7:** Unified Volumetric Aerial-Perspective Froxels (temporal ping-pong + live CSM & cloud shadows + mist).
3. **Ranked Top-3 Flagged Prototype Roadmap:**
   - **#1:** `?flags=terrain-clipmap` (`T6` — attacks the `2.61–2.94 ms` `gpu.terrain` #1 bottleneck).
   - **#2:** `?flags=hiz-cull` (`T2 + T4` — extends `trees/cull.wgsl` & `groundcover/scatter.wgsl` with current-frame terrain `min` Hi-Z culling).
   - **#3:** `?flags=taau-reactive` + `?flags=froxel-volumetrics` (`T5 + T7` — sharp `0.65–0.75x` Retina/mobile upscaling without ghosting + real cloud-shadow crepuscular rays).

## Checks

- Strictly docs-only (`2` new markdown files, zero absolute home-directory paths, `0` code edits).
- `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict` recorded on PR commit comment.
