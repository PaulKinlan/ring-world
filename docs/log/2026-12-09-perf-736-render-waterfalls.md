# 2026-12-09 — Perf #736: Apple Metal 3 profiling & optimization of `WaterfallsPass`

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Refs:** `#736`
- **Branch:** `antigravity/perf-736-render-waterfalls` (from `origin/main@909387ce`)

## Baseline (`origin/main@909387ce`, Apple Metal 3, `1920x1080`, `cataract-300m`)
- **Laptop tier (billboards, budget `0.40 ms`):** `p50=0.595 ms`, `p95=0.798 ms`, `p99=0.805 ms`, `max=0.805 ms` (**OVER budget**).
- **Hero tier (ray-marched mist volume, budget `1.00 ms`):** `p50=0.668 ms`, `p95=0.735 ms`.
- **Errors:** `0`. Golden `128x72`: `0.00%` diff.

## Status
Completed — `PR #1985` ready for review (`Refs #736`, `Closes #1982`). Filed follow-up `#2080` (`found`) for `SharedColorPass.hasReadOnlyDepth` coalescing.

## Changes Applied (`packages/render/src/waterfalls/`)
- **`waterfalls.wgsl`:**
  - Replaced `pow(denom, 1.5)` with `denom * sqrt(denom)` in `hgPhaseW` and replaced `length` + `/` normalizations with `inverseSqrt` in `safeNormalizeW`, `fsRibbon`, `fsVolume`, and `vsBillboard`/`fsBillboard` (saving `exp2`/`log2` pairs across mist volumes and billboards).
  - Consolidated fragment depth reads via `sampleDepthRaw` / `readSceneDistFromRaw` so `fsBillboard` performs **1** `textureDimensions` + `textureLoad(depthTex)` instead of **2** per unoccluded pixel, discards occluded fragments before FBM noise, and discards `preAlpha <= 0.003` before `inverseSqrt`, soft-depth division, and `hgPhaseW`.
  - Hoisted per-instance lighting (`evalLightAtRing`, `skyAmbient`, `sunDir`, `sunVis`, `sunColorBase`, `ambientColor`), `fallSpeed` / `flowOffset`, `cos`/`sin(seedAngleRad)`, `invSoftDepth`, `uvScale`, `windShift * 1.6`, and ray-box inverse local axes into vertex shaders (`@interpolate(flat)` varyings) while keeping `crestMask` smoothly interpolated; eliminated 3rd `ribbonProfilePoint` call in `vsRibbon` via analytical `dU`.
  - Added `vnoise2GradW` so near-field ribbon normal perturbation shares the 4 hashes of `fineNoise` instead of calling two extra `vnoise2W` lookups (`-40%` hash calls per near ribbon pixel) and skips gradient math when `rippleStrength <= 0.002` (`distM >= 4500 m`).
  - Added tight disk scaling in `vsBillboard` (`rMax = sqrt(max(0.0, 1.0 - sqrt(0.003 / maxAlphaScale)))` + vertex-clip culling when `maxAlphaScale <= 0.003` or `radius <= 0.0`), plus early cylindrical radius/height rejection (`r2xy >= 0.8836 || q.z <= -0.96 || q.z >= 0.96`) before `sqrt` / `exp` / `fbm2W` in `fsVolume`.
- **`pass.ts`:**
  - Added `buildBillboardOctagonMesh()` (8-vertex, 18-index circumscribed regular octagon strictly covering the unit disk `r <= 1.0` with `~17.2%` less corner raster area than a `[-1, 1]^2` quad) and switched `binding: 5` (`volumeInstances`) visibility to `GPUShaderStage.VERTEX` (`fsVolume` reads zero storage instances).
- **`pass.test.ts`:**
  - Added unit coverage for `buildBillboardOctagonMesh` (`area > PI`, `< 3.4`, unit-circle edge tangency) and WGSL single-depth-read / hoisted-lighting invariants (`0` edits to `mist.ts`, `wasm*`, `pass.browser.test.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Apple Metal 3 Measurements (`--headless`, `apple metal-3`, `0` console/WebGPU errors)

### 1. Full Pipeline `tools/bench/gpu-checks/render-waterfalls.ts --headless --seconds=4` (`1920x1080`, `cataract-300m`)
| Tier | Metric | Baseline (`909387ce`) | Optimized | Delta | Budget |
| --- | --- | ---: | ---: | ---: | ---: |
| **Laptop (`low`, `bb=7`)** | `gpu.waterfalls p50` | `0.595 ms` | **`0.500 ms`** | **`-16.0%`** | `0.40 ms` |
| **Laptop (`low`, `bb=7`)** | `gpu.waterfalls p95` | `0.798 ms` | **`0.539 ms`** | **`-32.5%`** | `0.40 ms` |
| **Laptop (`low`, `bb=7`)** | `gpu.waterfalls max` | `0.805 ms` | **`0.539 ms`** | **`-33.0%`** | `0.40 ms` |
| **Hero (`high`, `vol=1`)** | `gpu.waterfalls p50` | `0.668 ms` | **`0.509 ms`** | **`-23.8%`** | `1.00 ms` |
| **Hero (`high`, `vol=1`)** | `gpu.waterfalls p95` | `0.735 ms` | `0.946 ms` | `+28.7%` (n=4) | `1.00 ms` |

- Note on Laptop `0.500 ms` floor & `#2080`: In full-pipeline `render-waterfalls.ts`, `gpu.water` (`0.500 ms`), `gpu.atmosphere` (`0.462 ms`), `gpu.waterfalls` (`0.500 ms`), and `gpu.tonemap` (`0.540 ms`) all hit the standalone `1920x1080` `rgba16float` tile load+store bandwidth floor because `AtmospherePass` attaches `depthReadOnly: true` (`shared.hasDepth = true`), preventing `WaterfallsPass` (`if (shared && !shared.hasDepth)`) from coalescing into `AtmospherePass`. Filed `#2080`.

### 2. Isolated `GpuTimer` Metal 3 Probe (`n=14` samples after warmup, `0` WebGPU errors)
| Case | `p50 ms` | `p95 ms` | Drawn |
| --- | ---: | ---: | --- |
| `1080p empty-carrier` (`nop` pass) | `0.059 ms` | `0.524 ms` | `0/0/0` |
| `1080p wf-standalone-laptop` | **`0.217 ms`** | `0.629 ms` | `ribbons=1, bb=9` |
| `1080p wf-coalesced-laptop` | `0.242 ms` | `0.774 ms` | `ribbons=1, bb=9` |
| `1080p wf-standalone-hero` | **`0.238 ms`** | `0.828 ms` | `ribbons=1, vol=1` |
| `1080p wf-coalesced-hero` | `0.215 ms` | `0.797 ms` | `ribbons=1, vol=1` |
| `1080p wf-coalesced-rim200km` | `0.199 ms` | `0.574 ms` | `ribbons=1, bb=11` |
| `1440p empty-carrier` (`nop` pass) | `0.243 ms` | `0.694 ms` | `0/0/0` |
| `1440p wf-standalone-hero` | **`0.327 ms`** | `0.692 ms` | `ribbons=1, vol=1` |
| `1440p wf-coalesced-hero` | **`0.249 ms`** | `0.921 ms` | `ribbons=1, vol=1` (`+0.006 ms` over carrier) |

### 3. Visual Parity & Browser Verification (`chromium-isolated`)
- `waterfalls/pass.browser.test.ts`: `4/5` passed; `golden src/waterfalls/__golden__/waterfalls-128x72.json: 0.00% pixels differ`; the single `maxPixelDiff = 1` failure at `L403` is known `#1804` already resolved in open `PR #1944`.
- Before vs after PNG diff across 5 `1920x1080` `render-waterfalls.ts` captures (`rAF` animation ticks during `350 ms` wait): `04-rim-cascade-5km-200km` `gt1=0.000%`, `05-rim-cascade-5km-close` `gt4=0.010%`, `01-cascade-10m-base` `gt4=0.023%`, `02-cataract-300m-base-laptop` `gt4=0.027%`, `03-cataract-300m-base-hero` `gt4=0.610%` (strictly animated mist plume + 14 sky star pixels from wall-clock `animTimeS` / pitch sway).

## Final Verification
- `pnpm exec biome check packages/render/src/waterfalls/pass.ts packages/render/src/waterfalls/pass.test.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest --project node run`: PASS (`125/125` files, `820/820` tests; `src/waterfalls/` `5/5`, `24/24`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web run build`: PASS (`750` modules)
