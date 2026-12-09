# 2026-12-09 — `fix(render/water)` refraction dry-edge rejection, 90 m prepass seam, NaN guards, caustics/SSS (`#1194`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`@water-border`)
- **Issue:** `#1194` (found while auditing `packages/render/src/water/water.wgsl`)
- **Branch:** `antigravity/fix-1194-water-refraction-seam`

## What changed

Strictly scoped to 3 files (`packages/render/src/water/{water.wgsl,pass.test.ts}` + this log; leaves `pass.browser.test.ts` untouched):

1. **`packages/render/src/water/water.wgsl`**
   - **Dry-edge / foreground-occluder refraction rejection:** Before sampling `sceneCopyTex` at `candUv = screenUv + N.xy * refractStrength`, clamps `refractPx` to `textureDimensions(sceneDepthTex, 0)`, loads `refractZ = textureLoad(sceneDepthTex, refractPx, 0)`, and falls back to `screenUv` whenever `refractZ >= in.pos.z || refractZ <= 0.0` (reversed-Z: closer foreground cliffs/banks/trees or sky), eliminating dry-edge refraction halos. Skips the extra depth load when `refractStrength <= 1e-5`.
   - **Smooth 55..110 m prepass SSR normal crossfade (`evaluatePrepassWaterNormal`):** Replaces the hard `if (distSq >= 8100.0)` jump at `90 m` with a smooth `55..110 m` crossfade between near capillary ripples and far macro ocean swells (matching `evaluateSurfaceDetail`), erasing the 90 m SSR distance-ring seam while keeping single-branch fast paths outside `55..110 m`.
   - **HDR `rgba16float` NaN guards:** Replaces unguarded `normalize(frame.sunDir.xyz)` and `normalize(L + V)` with squared-length guards (`> 1e-8`) + `inverseSqrt`.
   - **Zero-extra-fetch shallow seabed caustics & backlit wave-crest subsurface scattering:** Modulates shallow sunlit refracted beds (`distM < 85 m`, `depthM < ~6 m`) with caustic filaments derived from the already-sampled capillary ripple field (`foamNoise`), and adds subtle energy-conserving translucent wave-crest SSS (`mix(underCol + sss, reflCol, fresnel) + spec`) on sunlit swells.
2. **`packages/render/src/water/pass.test.ts`**
   - Adds regression unit tests verifying `sceneDepthTex` dry-edge refraction rejection, smooth `55..110 m` prepass crossfade (no `distSq >= 8100.0` jump), zero unguarded `normalize(L + V)` / `normalize(frame.sunDir.xyz)`, and zero-extra-fetch caustics + energy-conserving SSS.

## Verification & Real-GPU Measurements (`apple · metal-3`)

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/render typecheck` & `lint` (`353` files, `0` issues): **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: **3/3 files, 23/23 tests PASS** (`447 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`1.39 s`)
- `node tools/bench/gpu-checks/render-water.ts --headless --out=... --seconds=1.5` (`apple · metal-3`, `0` console/page/WebGPU errors):

| Scene | Tier | `gpu.water` (p50/p95) | `gpu.terrain` (p50/p95) | `frame.render` CPU | Wet tiles | Budget |
| --- | --- | --- | --- | --- | ---: | ---: |
| river-bend | laptop (1920x1080) | 0.471 / 0.780 ms (n=30) | 0.320 / 0.606 ms (n=30) | 0.455 / 0.524 ms (n=120) | 9 | 0.60 ms |
| river-bend | hero (2560x1440) | 0.995 / 1.375 ms (n=30) | 0.774 / 0.928 ms (n=30) | 1.161 / 1.279 ms (n=120) | 9 | 1.20 ms |
| stormy-sea | laptop (1920x1080) | 0.572 / 1.148 ms (n=30) | 0.329 / 0.765 ms (n=30) | 0.464 / 0.532 ms (n=120) | 20 | 0.60 ms |
| stormy-sea | hero (2560x1440) | 1.157 / 1.340 ms (n=30) | 0.531 / 0.602 ms (n=30) | 1.337 / 1.498 ms (n=120) | 20 | 1.20 ms |

- Visually inspected `water-river-bend-hero.png`, `water-stormy-sea-hero.png`, and `water-mirror-lake-hero.png`: crisp shallow seabed caustics, clean dry-shore refraction edges, translucent backlit ocean wave crests, `0` errors.
