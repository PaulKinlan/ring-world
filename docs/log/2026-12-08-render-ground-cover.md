# Session log: render-ground-cover (#84)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08
- **Issue:** #84 (`docs/tasks/render-ground-cover.md`, Milestone M1.5, wave 4)
- **Branch:** `antigravity/render-ground-cover-84` (from `origin/main` `ee79020`)

## Plan

1. **Test-first TS mirror (`packages/render/src/groundcover/cell.ts` & `cell.test.ts`):**
   - Exact world-anchored `0.5 m` cell coordinate hashing (`hashCell2D`, bit-compatible between JS `Math.imul`/`>>> 0` and WGSL `u32`), periodic modulo `CIRC_QUANTUM_M / 0.5 = 524,288` along `s` so cells wrap cleanly on every ring and never jump on floating-origin rebases.
   - Outer-25% distance fade (`fadeStart = range * 0.75` to `range`: 30 m low, 60 m high), clumping modulation matching `species.densityPerHa / 40000` cell occupancy, material/slope/altitude eligibility, and speed cutoff (> 50 m/s).
2. **Groundcover GPU pass (`packages/render/src/groundcover/pass.ts`, `groundcover.wgsl`, `mesh.ts`, `species.ts`, `terrain-source.ts`):**
   - Discovered pass at order `240` (local mirror until `#80` lands `PASS_ORDER.groundcover`), gated behind `export const flag = 'render-ground-cover'`.
   - Consumes `@arcward/content` `groundcover` species (`meadow-bloom`, `rime-heather`, `salt-sedge`, `scarlet-fern`), floating-origin curved cylinder geometry (`sincSafe`), and shared light model (`FRAME_UNIFORMS_WGSL` + star/hemi + translucent backlit glow + depth write so `AtmospherePass` hazes blades seamlessly).
   - Accepts read-only `GroundCoverTerrainSource` (`setTerrainSource`, tracked in found issue #309 for `TerrainPass` wiring) plus an internal compact level-0/fallback `GpuTileCache` adapter via `setJobPool` / `preloadTile`.
3. **Workbench & real-GPU check:**
   - `packages/render/workbench/groundcover.html` (+ `workbench.ts`, `workbench.worker.ts`) running real `SkyPass` + `TerrainPass` + `GroundCoverPass` + `AtmospherePass` on synthetic worldgen with walking/flying speed controls and video/frame capture hooks.
   - `tools/bench/gpu-checks/render-ground-cover.ts` measuring low & high quality Apple Metal 3 GPU time (low budget <= 1.0 ms), walking stability, and > 50 m/s speed cutoff.

## Work in progress

- Claimed #84, filed #309 (`TerrainPass` read-only cache seam), starting tests & implementation.
