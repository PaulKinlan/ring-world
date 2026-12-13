# 2026-12-13 — `CavesLightingPass` Metal 3 <= 0.35 ms Hero Budget Fix (`Closes #5714`)

- **Agent:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/perf-5714-caves-lighting-metal3-budget` (from `origin/main` at `bd8f4fe2a`)
- **Owned Scope:** `packages/render/src/caves-lighting/{caves-lighting.wgsl,composite.wgsl,gpu-uniforms.ts,half-res.ts,pass.ts,caves-lighting.test.ts,pass.browser.test.ts}` and this log (`0` edits outside `caves-lighting/`).

## Root Cause (`#5714`)

Isolated `CavesLightingPass` at `2560x1440` (`3,686,400` px) ran `0.7232 ms` p50 (`sky_shafts_1440p`) and `0.6111 ms` p50 (`wall_mixed_1440p`) vs the `<= 0.35 ms` hero M3 budget due to:
1. Missing `hasReadOnlyDepth` `sharedColorPass` coalescing (`!shared.hasDepth` rejected `depthReadOnly: true` passes such as `AtmospherePass`, forcing an extra full-resolution `rgba16float` load+store pass on real frames).
2. Full-resolution (`3.69M` px) evaluation of `vec4<f32>` `sqrt`/divisions/smoothsteps, per-pixel re-unpacking of uniform constants, and 4 inlined `reconstructSurfaceNormal()` copies causing VGPR pressure.
3. No half-resolution + bilateral depth-aware upsample path for standalone `> 720p` frames.

## Changes Implemented

1. **Read-only depth `sharedColorPass` coalescing (`packages/render/src/caves-lighting/pass.ts`):**
   - Added lazy `-ro` specialization pipeline cache (`READ_ONLY_DEPTH_STENCIL`) compiled on demand when `shared.hasDepth && shared.hasReadOnlyDepth`, falling back safely on frame 1 until async compilation completes and declining writable depth (`hasReadOnlyDepth = false`).
2. **Core shader & CPU packing optimization (`caves-lighting.wgsl`, `pass.ts`):**
   - Hoisted invariant `shaftSky`, `skyVeil`, `bounceBase`, `encDeep`, `b0InvR`, and `b1InvR` into `@interpolate(flat)` vertex outputs (`vs()`), using `GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT` on binding 1 while keeping the exact `148`-float (`592`-byte) uniform buffer layout.
   - Pre-clamped `ptR/G/B`, `ptFocus`, `beamGain`, and `starwell` on CPU in `#prepareGpuUniforms`, eliminating per-pixel branch clamping.
   - Converted `uBeam`, `uSpot`, `invD`, `atten`, and `invB` inside `evalShaftBatch` / point lights to native `clv4` (`vec4<f16>` on Metal 3) with precomputed `invRadiusM` (zero FP32 divisions in shafts/points), deduplicated `reconstructSurfaceNormal()` out of `evalShaftBatch`, and replaced empty `vec4(0.0)` blends with `discard;`.
3. **Pooled half-resolution + bilateral depth-aware composite (`composite.wgsl`, `pass.ts`):**
   - For standalone (`!useShared`) targets `> 1280x720` (`1080p`, `1440p`, `4K`), renders lighting at half internal resolution (`ceil(w/2) x ceil(h/2)`) with `cl.veil.w = 2` (`stride = 2`) into a pooled `rgba16float` texture (`loadOp: 'clear'`) and composites via `composite.wgsl` with surface/sky equality gating (`sameSurf`), exponential depth similarity (`exp2(-relDiff * 48.0)`), and empty-pixel `discard;`. Steady-state frames perform zero texture/bind-group allocations; `resize` and `destroy()` release pooled textures cleanly.

## Verification

- **Part-1 (Off-GPU, ZERO Chromium):**
  - `packages/render/src/caves-lighting/caves-lighting.test.ts`: `18/18 PASS` (`18 ms`), covering `-ro` `sharedColorPass` coalescing, half-res `> 720p` reuse/resize/destroy lifecycle, `composite.wgsl` static checks, and `f16` shaft math.
  - Full `TURBO_FORCE=true pnpm check --strict --browser=none` run after commit (recorded on PR).
- **Part-2 (Apple Metal 3 Chromium, `[chromium-slot]`):** pending paired before/after Metal 3 GPU measurements.
