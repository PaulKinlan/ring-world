# 2026-12-09 — Metal 3 GPU Audit & Optimization of Cave Passes (`CavesLightingPass` & `UndergroundCavesPass`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-sky`)
- **Branch:** `antigravity/perf-736-caves-lighting`
- **Issue:** Closes `#2072` (`Refs #736, #1780, #1604`)
- **Owned files changed:**
  - `packages/render/src/caves-lighting/caves-lighting.wgsl`
  - `packages/render/src/caves-lighting/pass.ts`
  - `docs/log/2026-12-09-metal3-caves-audit.md`
- **Audited without edits (`0` edits needed):** `packages/render/src/underground-caves/{pass.ts,underground-caves.wgsl}` (`0.027–0.061 ms` on Apple Metal 3).

## What changed

### 1. `@vertex` Z=0 unprojection precomputation (`caves-lighting.wgsl`, `pass.ts`)
- Added `clip0: vec4<f32>` varying to `VOut` computed in `@vertex fn vs` as `frame.invViewProj * vec4<f32>(x, y, 0.0, 1.0)`, expanding bind-group binding `0` visibility to `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT`.
- Eliminated per-pixel `mat4x4<f32> * vec4<f32>` matrix multiplications across center pixel and neighbor normal taps: fragments evaluate `clipC = in.clip0 + frame.invViewProj[2] * sceneDepth` (sky rays add `* 0.5`).
- Rewrote `reconstructSurfaceNormal()` to use branchless clamped 4-neighbor `textureLoad()` and clip-space finite-difference vectors `(deltaX.xyz - pC * deltaX.w)` with scaled tolerance `1e-8 * (clipXw * clipYw)^2` so deep caves (`d <= 0.005`) do not underflow float32 thresholds.
- Preserved `#1497` / `#1773` `caves-lighting.test.ts` WGSL static guards (safe normalize, zero `clip.w` checks, clamped `shaftCount`/`pointCount`, and `clampShaftRadii()` helper invariants).

### 2. CPU pulse precompute, frustum culling, nearest-first sort & 4-wide SOA layout (`pass.ts`, `caves-lighting.wgsl`)
- Packed `CaveLightingUniforms` to `34 * vec4<f32>` (`544` bytes) in `4`-wide Structure-of-Arrays registers:
  - `ptX..ptMinDist` (`vec4<f32>` x 8) with CPU-precomputed WCAG ember pulse factors (`sin(timeS * maxPulseHz * 2pi + phase)`) and per-sphere minimum distance (`ptMinDist = max(0, ||pos|| - radiusM)`).
  - `b0: SoaShaftBatch` and `b1: SoaShaftBatch` (`12 * vec4<f32>` each) storing `ds, du, topH, bottomH, radiusM, invDecayM, invDecayLog2 (-LOG2E / decayM), beamGain, starwell, minSurfDist, maxSpotR2, maxBeamR2`.
- Added zero-allocation `#prepareGpuUniforms()` in `CavesLightingPass`:
  - Conservatively frustum-culls invisible point lights and shaft cylinders against camera planes (`> 0` and `<= 360 m`).
  - Sorts surviving point lights and shafts closest-first (`#orderScratch`, insertion sort for `<= 8` items) so GPU batches early-out on `surfDist < minSurfDist`.
  - Replaced per-fragment scalar `exp()` loops with `exp2(... * invDecayLog2)` over `vec4<f32>` batches and `any(...)` lane-group skips.
- Hardware ablation confirmed static `cl.b0`/`cl.b1` SOA fields beat dynamic `cl.batches[bi]` array indexing on Apple Metal 3 (`0.509/0.910/1.022 ms` vs `0.708/0.875/1.193 ms`), so static batch dispatch was retained.

## Apple Metal 3 GPU Benchmarks & Parity (`darwin arm64`, `apple metal-3`, headless Chromium, `GPUQuerySet`)

### `UndergroundCavesPass` audit (no edits required)
Measured via `probe-caves.mts` (`n=20` timed GPU samples, `d=0.18`):
- `1920x1080` (`low`): solo `0.028 ms` (`p95 0.054 ms`), coalesced `0.027 ms` (`p95 0.049 ms`), `0` WebGPU errors.
- `2560x1440` (`high`): solo `0.054 ms` (`p95 0.093 ms`), coalesced `0.061 ms` (`p95 0.172 ms`), `0` WebGPU errors.

### `CavesLightingPass` paired A/B (`probe-caves.mts`, full stress scene at `absS = 80`: `8` close shafts `ds=8..75 m`, `4` point lights `0.35..50 m`, `enclosure=0.92`, `n=20`)
Visual parity vs `origin/main` WGSL (`1920x1080` PNG readback after `Renderer` tonemap, same `absS(ctx.view)`):
- Shallow cave (`d=0.18`, `~0.27 m` walls + open sinkhole/starwell sky oval): **`maxD = 1`**, **`meanD = 0.2133`**, **`pctGt1 = 0.00%`**, **`pctGt4 = 0.00%`**.
- Deep cavern (`d=0.0025`, `~20 m` cavern walls + open sky oval): **`maxD = 47`**, **`meanD = 0.0344`**, **`pctGt1 = 0.18%`**, **`pctGt4 = 0.14%`**.

Pass timings (`p50 / p95 ms`, `err = 0`):
- **`d=0.18` `1920x1080` (`low`):**
  - `coal-carrier`: `0.086 / 0.320 ms`
  - `coal-orig` (`origin/main`): `0.750 / 1.289 ms` (net `+0.664 ms`)
  - `coal-cl` (SOA): **`0.618 / 1.022 ms`** (net **`+0.532 ms`**, **`-19.9%` net**) | `solo-cl`: `0.579 / 1.626 ms`
- **`d=0.18` `2560x1440` (`high`):**
  - `coal-carrier`: `0.172 / 0.750 ms`
  - `coal-orig` (`origin/main`): `1.347 / 2.215 ms` (net `+1.175 ms`)
  - `coal-cl` (SOA): **`0.946 / 1.393 ms`** (net **`+0.774 ms`**, **`-34.1%` net**) | `solo-cl`: `0.983 / 1.505 ms`
- **`d=0.0025` `1920x1080` (`low`):**
  - `coal-carrier`: `0.073 / 0.471 ms`
  - `coal-orig` (`origin/main`): `0.875 / 1.289 ms` (net `+0.802 ms`)
  - `coal-cl` (SOA): **`0.694 / 1.289 ms`** (net **`+0.621 ms`**, **`-22.6%` net**) | `solo-cl`: `0.790 / 1.340 ms`
- **`d=0.0025` `2560x1440` (`high`):**
  - `coal-carrier`: `0.167 / 0.471 ms`
  - `coal-orig` (`origin/main`): `1.505 / 2.215 ms` (net `+1.338 ms`)
  - `coal-cl` (SOA): **`1.193 / 1.973 ms`** (net **`+1.026 ms`**, **`-23.3%` net**) | `solo-cl`: `1.148 / 1.973 ms`

### Sparse underground scene (`ablate-soa.mts`, `s=16`: distant shafts `ds=72..139 m`, `1` nearby headlamp, `V8_soa_4` vs `V0_orig`, `n=10`)
- `d=0.18` `1920x1080`: `V0_orig 0.550` (net `+0.462`) -> `V8_soa_4 0.320 ms` (net **`+0.232 ms`**, `-49.8%` net)
- `d=0.18` `2560x1440`: `V0_orig 0.875` (net `+0.703`) -> `V8_soa_4 0.471 ms` (net **`+0.299 ms <= 0.35 ms`**, `-57.5%` net)
- `d=0.0025` `1920x1080`: `V0_orig 0.642` (net `+0.542`) -> `V8_soa_4 0.355 ms` (net **`+0.255 ms`**, `-53.0%` net)
- `d=0.0025` `2560x1440`: `V0_orig 1.022` (net `+0.889`) -> `V8_soa_4 0.484 ms` (net **`+0.351 ms`**, `-60.5%` net)

Note: Under worst-case full-screen saturation (`8` overlapping close shafts at `ds=8..75 m` + `4` active point lights at `2560x1440`), `CavesLightingPass` net cost drops by `23–34%` (down to `0.532–0.621 ms` `1080p` / `0.774–1.026 ms` `1440p`), while sparse scenes drop `50–60.5%` down to `+0.232–0.299 ms`. Going significantly below `~0.5–1.0 ms` under 8-overlapping-shaft full-screen coverage would require half-resolution bilateral lighting or clustered tiled culling (deferred as future architectural work; out of scope for `#2072`).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts src/underground-caves/pass.browser.test.ts`: **2/2 files, 5/5 passed** (`1.59s`; `[caves-lighting] warm frame encode best=0.200 ms`; `[underground-caves] warm frame CPU best=0.130 ms`).
- `pnpm exec biome check packages/render/src/caves-lighting/`: **Checked 4 files in 31ms. No fixes applied.**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/render exec vitest run --project node`: **126/126 files, 830/830 tests passed** (`5.13s`).
- `pnpm turbo run typecheck lint --affected`: **4/4 passed**.
- `pnpm --filter @arcward/web run build`: **PASS** (`1.42s`).
