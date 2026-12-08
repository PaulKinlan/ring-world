# Session log — Issue #736: Apple Metal 3 GPU optimization for `packages/render/src/clouds`

- **Tool / model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-08
- **Branch:** `antigravity/perf-736-render-clouds`
- **Refs:** #736

## Diagnosis

Per-sub-pass WebGPU `timestampWrites` profiling of `CloudsPass` on real Apple Metal 3 (`Chrome 159.0.8154.6`, `apple · metal-3`) identified three concrete hotspots across `shadowmap.ts` and `pass.ts`:

1. **Volumetric raymarch (`CLOUD_MARCH_WGSL`, `pass.ts`):**
   - `shapeTex` (`128³` 3D trilinear fetch) was sampled unconditionally at every step even where `cloudHeightProfile(hf, cov) <= 1 - cov * 0.9` (where `shapeVal ∈ [0, 1]` guarantees `cloudCoverageRemap == 0`).
   - `hero` tier marched all `96` steps even on short overhead shell segments (`3.7–6 km`, `dt = 38–62 m`, oversampling the `68.75 m` shape texel width despite 16-frame temporal jitter accumulation) and on far hazed horizon segments (`> 20 km`).
   - `weatherTex` (`1.25 km/texel`) was re-sampled at every `~100 m` march step; empty-space striding waited 4 empty steps before accelerating; light marching always executed full `6` steps + `2` detail 3D fetches even for distant or deeply attenuated samples (`T < 0.30`) and without optical-depth saturation early-out.
2. **Top-down cloud shadow map (`CLOUD_SHADOW_COMPUTE_WGSL` + `CloudShadowMap.encode`, `shadowmap.ts`):**
   - Dispatched `128²`/`256²` × `16` slant samples every single frame even when wind/camera/sun moved by `< 1/10th` of a `156 m` hero shadow texel, and sampled `weatherTex` + `shapeTex` unconditionally on all 16 slant steps.
3. **Temporal reprojection & full-res composite (`CLOUD_REPROJECT_WGSL`, `CLOUD_COMPOSITE_WGSL`, `pass.ts`):**
   - `CLOUD_REPROJECT_WGSL` ran a 3×3 box (18 `textureLoad`s) per cloudy pixel.
   - `CLOUD_COMPOSITE_WGSL` ran a full-screen triangle over below-horizon foreground tiles, loaded full-res `depthTex` (`depth32float`) before checking the 16× smaller L2-resident quarter-res `cloudColorTex`, evaluated full `cloudShellSegment` roots on foreground terrain, loaded 4 `cloudDepthTex` texels on open sky, and carried 4 unrolled bilateral blocks + 4 `exp()` calls (raising fragment register pressure).
   - Note: an A/B experiment adding `depthStencilAttachment: { depthReadOnly: true }` regressed Metal 3 frame time due to full-screen `depth32float` TBDR tile load/transition (matching `#757`), so `clouds composite` intentionally keeps `depthTex` as a sampled `texture_depth_2d` without a depth attachment.

## Changes

- `packages/render/src/clouds/pass.ts`:
  - **`CLOUD_MARCH_WGSL`:**
    - Bit-exact `hp <= threshold` skip before 3D `shapeTex` fetches in both the main raymarch and `sampleDensityWithWeather` (light march).
    - Distance-adaptive `effectiveSteps = clamp(ceil(segLen / max(200, t0 * 0.055)), min(CLOUD_STEPS, 24), CLOUD_STEPS)`.
    - Reuses `weatherTex` bilinear samples within `300 m` along the ray (reset on rewind), accelerates empty-space striding (`fastSkip` -> `CLOUD_MAX_EMPTY_STRIDE`, `emptyRun >= 2/5` -> stride `2/3` with exact rewind), skips detail erosion for `t >= 18 km || T <= 0.08`, and scales hero light steps (`6 -> 4 -> 3` by distance/transmittance, `detailInLight` capped to `k == 0` when `t < 10 km && T > 0.20`, early `break` when `od > 650`).
  - **`CLOUD_REPROJECT_WGSL`:** replaced 3×3 box variance clamp (18 loads) with a 5-tap cross reusing `rawC` at center (8 loads, 2.25× fewer texture reads).
  - **`CLOUD_COMPOSITE_WGSL` & `CloudsPass.encode`:**
    - Switched fullscreen triangle (`draw(3)`) to horizon-clipped `triangle-strip` quad (`draw(4)`, `cu.hifi.y = bottomClipY` when `camHM < baseM && !shadowOverlay`, skipping composite pass entirely when `scissorH === 0`).
    - Samples L2-resident `cloudColorTex` first and discards clear-sky / cloud-free tiles before touching full-res `depthTex`.
    - Single bilinear `cloudDepthTex` check on open sky reuses `lin` already in register (~98% of sky pixels).
    - Replaced `cloudShellSegment` on foreground terrain with 4-op parabolic peak height check and compacted the 4-tap bilateral edge fallback into a 4-iteration loop with rational falloff `1 / (1 + 6 * rel^2)`.
- `packages/render/src/clouds/shadowmap.ts`:
  - **`CLOUD_SHADOW_COMPUTE_WGSL`:** bit-exact `hp <= threshold` 3D `shapeTex` skip, hoisted slant-ray constants, and `~300 m` weather sample striding (`1..4`).
  - **`CloudShadowMap.encode`:** dirty-tracks snapped grid origin, wrapped `shapeOffset` drift (`>= 16 m` ≈ 0.1 hero texel), sun direction (`>= 5e-4`), altitude (`>= 2 m`), layer dials, size, active state, and `noise.weatherUpdates`, while still publishing exact per-frame `cloudShadowMatrix` every frame for zero-lag sub-texel camera tracking.

## Real Apple Metal 3 GPU measurements (`Chrome 159.0.8154.6`, `apple · metal-3`, 0 errors)

### 1. Full 12-flag M1.5 `hifi` + M2 live stack (`ref-high-day`, `1280×720`, 5 s, full GPU clock)

| Scene | Before (`18ec21f`, `#736`) `gpu.clouds` p50 / p95 | After `gpu.clouds` p50 / p95 | Delta | Errors |
| --- | ---: | ---: | ---: | ---: |
| `m15-m2-all-flags-high` (`high`) | `2.13 / 3.93 ms` | **`1.45–1.59 / 2.34–2.60 ms`** | **`-31.9%` p50 / `-40.5%` p95** | `0` |
| `m15-m2-all-flags-low` (`low`) | `1.31 / 1.55 ms` | **`0.67–1.10 / 1.32–1.39 ms`** | **`-48.9%` p50 / `-14.8%` p95** | `0` |

### 2. Standalone `render-clouds.ts` (`ref-high-day`, moving weather 12×)

| Tier | Before (`cef28cc`) p50 / p95 (`tonemap` p50) | After p50 / p95 (`tonemap` p50) | Compute excess over TBDR floor (`clouds - tonemap`) |
| --- | ---: | ---: | ---: |
| `hero 1920×1080` (`480×270`, `256²`) | `2.267 / 3.882 ms` (`1.740 ms`) | **`2.003 / 2.570 ms`** (`1.582 ms`) | `0.527 -> 0.421 ms` (**`-33.8%` p95**, `-50.9%` max) |
| `hero 2560×1440` (`640×360`, `256²`) | `3.562 / 5.260 ms` (`2.506 ms`) | **`2.931 / 4.170 ms`** (`2.446 ms`) | `1.056 -> 0.485 ms` (**`-54.1%`**) |

Visual screenshots (`01-high-day-noon.jpg`, `03-high-day-shadow-map.jpg`, `04-first-light-trees.jpg`, `05-into-star-silver.jpg`, `07-great-ring-noon.jpg`) inspected on Metal 3 with zero regressions (clean cumulus billows, crisp near-tree silhouettes with zero halo bleed, ground shadows, silver linings, great-ring horizon).

## Checks run

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render run typecheck` & `lint`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/`: PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts`: PASS (`shadowRelErr=0.17%`, `0` WebGPU validation errors)
