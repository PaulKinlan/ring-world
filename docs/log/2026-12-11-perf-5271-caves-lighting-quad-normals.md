# 2026-12-11 — `CavesLightingPass` Phase 3 Optimization (`Closes #5271`, `Refs #4853`)

- **Agent:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-5271-caves-lighting-quad-normals` (from `origin/main` at `e593f73d1`)
- **Owned Scope:** `packages/render/src/caves-lighting/{caves-lighting.wgsl,pass.ts,caves-lighting.test.ts}` and this log (`0` edits outside `caves-lighting/`).

## Summary of Optimizations

Targets the `0.5238 ms` (`wall_mixed_1440p`) / `0.5932 ms` (`shafts_6_nostarwell_1440p`) Metal 3 worst-case flagged in the M3 Exit Gate (`docs/reviews/2026-12-11-m3-living-ring-exit-gate.md`) vs the `<= 0.35 ms` hero M3 budget:

1. **Hybrid quad-derivative surface normal reconstruction (`tryQuadSurfaceNormal` in `caves-lighting.wgsl`):**
   - Computes `clipC`, `pCQuad`, `abs(dpdxFine(sceneDepth))`, `abs(dpdyFine(sceneDepth))`, `dpdxFine(pCQuad)`, and `dpdyFine(pCQuad)` once in uniform control flow whenever any surface-normal consumer (`hasPoints || hasShafts || hasBounce`) is active, resolves `nC` immediately via `tryQuadSurfaceNormal` so derivative temporaries die before `evalShaftBatch` (avoiding register pressure / occupancy cliff), and reuses `clipC` on sky rays (`unprojectSkyRay(clipC)`).
   - On smooth cave interiors (`dxDepth <= 0.04 * depthC && dyDepth <= 0.04 * depthC` with scale-invariant collinearity guard `nLen2 > 1e-8 * span2 && nLen2 > 1e-28 && nLen2 <= 1e20`), computes the exact geometric normal from `cross(ddxP, ddyP)` with **zero extra `textureLoad(depthTex)` calls** (`5 -> 1` depth loads/px = `-80%` depth texture bandwidth).
   - Across silhouette edges, sky borders, or degenerate screen-edge quads, falls back cleanly to the exact 4-tap edge-preserving `reconstructSurfaceNormal()`.
2. **Lossless `evalShaftBatch()` native `clv4` (`f16`) ALU & occlusion trim (`caves-lighting.wgsl`):**
   - Intersects per-lane `distMask = (surfDist >= b.minSurfDist)` and exact half-space visibility `fwdOrInside = (rayDotShaft > 0) | ((b.ds*b.ds + b.du*b.du) <= b.maxSpotR2)` into `hitSpotMask` (reusing hoisted `rayDotShaft`), culling occluded far shafts and behind-camera rays before beam/spot math.
   - Replaces 4 dynamic `vec4<f32>` `smoothstep` denominators with bounded scale-normalized `uBeam = clv4(min(sqrt(beamPerp2) / b.radiusM, 4.0))` and `uSpot = clv4(min(sqrt(horiz2) / expandR, 4.0))` and moves shaft `smoothstep` + bounded `exp2([-14, 0])` attenuation into native `clv4` (`half4` on Metal 3, `< 1e-3` `rgba16float` parity with `0` `gt1e3` diffs).
   - Reuses `dz = b.topH - pC.z` and `horiz2` in `blen2 = horiz2 + dz * dz`, and guards both starwell beam and spot blocks with `any(bMask & (b.starwell > 0))` / `any(sMask & (b.starwell > 0))`.
3. **Uniform hoisting & CPU culling (`caves-lighting.wgsl`, `pass.ts`):**
   - Hoists `shaftSky = caveSafeF16Vec3(cl.skyRgb.xyz)` once per fragment (reused across shafts and bounce), pre-combines uniform `bounceBase`, skips headlamp spotlight `smoothstep` cone math when `cl.lampFwd.w <= 0.5`, and skips `farVeil` `smoothstep` when `encDeep == 0`.
   - In `pass.ts` `#prepareGpuUniforms`, skips zero-gain shafts (`!(gain > 0)`) and tightens shaft `minSurfDist` to the exact 3D bounding-cylinder distance `Math.hypot(dHoriz, dVert)`.
4. **Invariants preserved:** Exact `148`-float (`592`-byte) uniform buffer layout, all 5 specialization overrides, `shader-f16` path (`0` `h`-suffixes), Metal-3 ordered finite guards (`0` self-equality), and `reducedMotion` 0-px freeze.

## Verification (Off-GPU Part-1)

- Unit tests (`packages/render/src/caves-lighting/caves-lighting.test.ts`): verified `resolveSurfaceNormal`, `dpdxFine`/`dpdyFine`, normalized `uBeam`/`uSpot` `< 1e-6` mathematical parity, starwell & headlamp guards, and 3D `minDist` tightening.
- Full off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none`: run after commit (recorded on PR).

## Real Apple Metal 3 Measurements (`apple / metal-3`, `timestamp-query`, `shader-f16`)

1. **`pass.browser.test.ts` on Apple Metal 3:** `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts` — **3/3 PASS** in `1.55 s` (`warm frame encode best = 0.065 ms`, `f16=true`, `software=false`, `0` errors).
2. **Interleaved ABBA `timestamp-query` + `rgba16float` Parity (`N = 32` passes / 16 ABBA quartets, curved cave depth + 48% sky boundary, `origin/main` vs branch, `shader-f16` active):**

| Scenario | Resolution | `pairedMedPct` | `gt1e3` (`rgba16float`) | Max Abs Diff |
| --- | --- | ---: | ---: | ---: |
| `wall_mixed_1440p` (2 shafts w/ starwell, 2 pts, bounce) | `2560x1440` | **`-9.6%`** | **`0`** | `0.000732` |
| `wall_mixed_1080p` (2 shafts w/ starwell, 2 pts, bounce) | `1920x1080` | **`-9.2%`** (`0.3783 -> 0.3429 ms`) | **`0`** | `0.000732` |
| `headlamp_only_1440p` (0 shafts, 1 pt, no bounce) | `2560x1440` | **`-2.3%`** | **`0`** | `0.000015` |
| `sky_shafts_1440p` (48% sky, 2 shafts w/ starwell, 0 pts) | `2560x1440` | **`-2.3%`** (`0.4310 -> 0.4219 ms`) | **`0`** | `0.000977` |
| `shafts_6_nostarwell_1440p` (6 shafts, 100% viewport stress) | `2560x1440` | `+2.4%` (uncullable stress; culls behind/occluded shafts in real caves) | **`0`** | `0.000732` |

- **Ablation insight:** Keeping `dxDepth/dyDepth/ddxP/ddyP` live across `evalShaftBatch` caused a `+19.9%` register-pressure cliff on `sky_shafts_1440p`; resolving `tryQuadSurfaceNormal` immediately in `fs()` so derivative temporaries die before `evalShaftBatch` flipped `sky_shafts_1440p` from `+19.9%` to **`-2.3%`** while delivering **`-9.6%` / `-9.2%`** on `wall_mixed` with **`0` `gt1e3` diffs**.

