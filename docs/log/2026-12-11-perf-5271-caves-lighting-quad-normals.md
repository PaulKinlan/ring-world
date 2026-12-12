# 2026-12-11 — `CavesLightingPass` Phase 3 Optimization (`Closes #5271`, `Refs #4853`)

- **Agent:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-5271-caves-lighting-quad-normals` (from `origin/main` at `e593f73d1`)
- **Owned Scope:** `packages/render/src/caves-lighting/{caves-lighting.wgsl,pass.ts,caves-lighting.test.ts}` and this log (`0` edits outside `caves-lighting/`).

## Summary of Optimizations

Targets the `0.5238 ms` (`wall_mixed_1440p`) / `0.5932 ms` (`shafts_6_nostarwell_1440p`) Metal 3 worst-case flagged in the M3 Exit Gate (`docs/reviews/2026-12-11-m3-living-ring-exit-gate.md`) vs the `<= 0.35 ms` hero M3 budget:

1. **Hybrid quad-derivative surface normal reconstruction (`resolveSurfaceNormal` in `caves-lighting.wgsl`):**
   - Computes `clipC`, `pCQuad`, `abs(dpdxFine(sceneDepth))`, `abs(dpdyFine(sceneDepth))`, `dpdxFine(pCQuad)`, and `dpdyFine(pCQuad)` once in uniform control flow whenever any surface-normal consumer (`hasPoints || hasShafts || hasBounce`) is active (and reuses `clipC` on sky rays via `unprojectSkyRay(clipC)`).
   - On smooth cave interiors (`dxDepth <= 0.04 * depthC && dyDepth <= 0.04 * depthC` with a scale-invariant collinearity guard `nLen2 > 1e-8 * span2 && nLen2 > 1e-28 && nLen2 <= 1e20`), computes the exact geometric normal from `cross(ddxP, ddyP)` with **zero extra `textureLoad(depthTex)` calls** (`5 -> 1` depth loads per pixel = `-80%` depth texture bandwidth, saving `~14.7M` depth texture loads per `2560x1440` frame).
   - Across silhouette edges, sky borders, or degenerate screen-edge quads, falls back cleanly to the exact 4-tap edge-preserving `reconstructSurfaceNormal()`.
2. **Lossless `evalShaftBatch()` ALU & occlusion trim (`caves-lighting.wgsl`):**
   - Intersects per-lane `distMask = (surfDist >= b.minSurfDist)` and exact half-space visibility `fwdOrInside = (rayDotShaft > 0) | ((b.ds*b.ds + b.du*b.du) <= b.maxSpotR2)` into `hitSpotMask` (reusing hoisted `rayDotShaft`), culling occluded far shafts and behind-camera rays before beam/spot math.
   - Replaces 4 dynamic `vec4<f32>` `smoothstep` denominators (`16` scalar divisions + `16` muls per batch) with scale-normalized `uBeam = sqrt(beamPerp2) / b.radiusM` and `uSpot = sqrt(horiz2) / expandR` using compile-time constant `smoothstep` edges (`< 1e-6` exact mathematical parity).
   - Reuses `dz = b.topH - pC.z` and `horiz2` in `blen2 = horiz2 + dz * dz`.
   - Guards both starwell beam and spot blocks with `any(bMask & (b.starwell > 0))` / `any(sMask & (b.starwell > 0))` so sinkhole/mouth pixels never execute starwell ALU even when `CL_HAS_STARWELL` is enabled.
3. **Uniform hoisting & CPU culling (`caves-lighting.wgsl`, `pass.ts`):**
   - Hoists `shaftSky = caveSafeF16Vec3(cl.skyRgb.xyz)` once per fragment (reused across shafts and bounce), pre-combines uniform `bounceBase`, skips headlamp spotlight `smoothstep` cone math when `cl.lampFwd.w <= 0.5`, and skips `farVeil` `smoothstep` when `encDeep == 0`.
   - In `pass.ts` `#prepareGpuUniforms`, skips zero-gain shafts (`!(gain > 0)`) and tightens shaft `minSurfDist` to the exact 3D bounding-cylinder distance `Math.hypot(dHoriz, dVert)`.
4. **Invariants preserved:** Exact `148`-float (`592`-byte) uniform buffer layout, all 5 specialization overrides, `shader-f16` path (`0` `h`-suffixes), Metal-3 ordered finite guards (`0` self-equality), and `reducedMotion` 0-px freeze.

## Verification (Off-GPU Part-1)

- Unit tests (`packages/render/src/caves-lighting/caves-lighting.test.ts`): verified `resolveSurfaceNormal`, `dpdxFine`/`dpdyFine`, normalized `uBeam`/`uSpot` `< 1e-6` mathematical parity, starwell & headlamp guards, and 3D `minDist` tightening.
- Full off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none`: run after commit (recorded on PR).

## Needs a Real GPU (`needs-gpu-check`)

- Run `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts` and an Apple Metal 3 ABBA timing + `rgba16float` parity run (`wall_mixed_1440p`, `wall_mixed_1080p`, `shafts_6_nostarwell_1440p`, `sky_shafts_1440p`, `headlamp_only_1440p`) on `[chromium-slot]` before marking Ready.
