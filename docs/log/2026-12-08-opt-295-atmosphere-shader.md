# 2026-12-08 — Follow-up shader specialization for `#295` (`packages/render/src/atmosphere`)

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Issue:** `#295` (`Refs #295` — kept open because native `1920×1080` overlapped 60 Hz DVFS `gpu.atmosphere` p95 stays above `1.0 ms` alongside unmodified `gpu.tonemap` due to Metal 3 TBDR `rgba16float` load/store bandwidth + GPU clock scaling)
- **Branch / base:** `antigravity/opt-295-atmosphere-shader` branched from clean green `f17123d` (holding non-draft flip and merge while `main-red` `#482` at `a252411` is open)

## What changed

Following PR `#298` (`00110b2`), `packages/render/src/atmosphere/atmosphere.wgsl` still retained the unconditional `if (m1 > ATMOS_LUT_MAX_M)` inline call to `skyNearAtmosphere(...)`, the outside-slab branch (`eh >= airOverR`), the runtime `skyLight > 1e-5` scatter branch, and evaluated full curved-shell geometry on every terrain pixel inside the local atmosphere slab.

1. **`packages/render/src/atmosphere/atmosphere.wgsl`**
   - Added three pipeline-specialization overrides defaulting to dynamic general execution so standalone consumers compiling the exported `ATMOS_SHADER_WGSL` keep identical behavior without passing `constants`:
     - `ATMOS_SLAB_MODE: u32 = 0u` (`0` = dynamic, `1` = strictly inside the near slab with `airOverR < 0.99`, `airMinusH >= 0`, `rc > 0`, non-empty air, and read-only early-Z `depthCompare: 'less'`, `2` = outside the near slab where `m1 == 0`).
     - `ATMOS_CLAMP_LUT: bool = false` — dead-code-eliminates inline `skyNearAtmosphere(...)` when `Math.fround(verticalTau) * ATMOS_LUT_MAX_M >= 20.0` (`verticalTau >= 0.08`, covering all 5 built-in presets at `0.14–0.16`, where the slowest exponential in `skyNearAtmosphere` is `exp(-0.75 * tau) <= 3.06e-7`, matching the asymptotic horizon to zero `rgba16float` ULPs). Thin atmospheres (e.g., `density = 0.02, haze = 0.5`, `verticalTau = 0.01`) keep `ATMOS_CLAMP_LUT = false` and retain the full analytic tail.
     - `ATMOS_SKY_MODE: u32 = 0u` (`0` = dynamic `skyLight > 1e-5`, `1` = lit, `2` = night — drops `scatterLut` sampling under shadow plates / night).
   - Factored `evalNearSlabLut(m1, dir, verticalTau)` and added an exact inside-slab fast path (`ATMOS_SLAB_MODE == 1u`) returning immediately whenever `distM > 0.0`, `(dir.z <= 0.0 || distM <= airMinusH * 0.999)`, `abs(dir.y) * distM <= wallDist * 0.999`, and `(ATMOS_CLAMP_LUT || m1 <= ATMOS_LUT_MAX_M)`. Upward rays exiting the air lid, rim-wall-clipped rays, and small/bishop-ring far-arch re-entry (`m2 > 0`) fall through cleanly to the unchanged curved-shell path.
   - Reused `invAirThicknessM = 1.0 / airThicknessM` across airmass divisions and updated the stale header comment referencing `warmDeltaLut`.
2. **`packages/render/src/atmosphere/pass.ts`**
   - Added exported pure selectors `shouldClampAtmosLut`, `atmosPipelineKey`, and allocation-free `selectAtmosPipelineKey`, driven strictly from the float32 uniform words uploaded in `AtmosUniforms` (with `Math.fround(1e-5)` parity against WGSL `skyLight > 1e-5`, collapsing above-slab variants to a single cache entry, and matching `Math.fround` early return on underflowing subnormal `verticalTau` / `airThicknessM`).
   - Replaced `#pipeline` with a fixed 24-slot cache (`#pipelines`), precompiling all 6 reachable pipeline variants (`PRECOMPILED_ATMOS_KEYS`: inside-slab lit/night × clamped/unclamped, collapsed above-slab, and collapsed dynamic fallback `(0, 0, false)`) concurrently via `Promise.all` in `init()` so `encode()` performs zero synchronous pipeline compilation, and clearing `#pipelines` in `destroy()`.
3. **Tests**
   - `packages/render/src/atmosphere/lut.test.ts`: verifies `shouldClampAtmosLut`, `selectAtmosPipelineKey` across all 5 presets, the `0.07999` / `0.08001` LUT-clamp boundary, the float32 `1e-5` `skyLight` threshold, above-slab key collapse, degenerate `airOverR >= 0.99` dynamic fallback, and the `< 1e-6` analytic asymptote error bound.
   - `packages/render/src/atmosphere/pass.browser.test.ts`: verifies `0/9216` pixel diff (tolerance `1`) straddling the `haze = 0.07999` ↔ `0.08001` (`ATMOS_CLAMP_LUT` flip) grazing-horizon boundary (`maxDistM = 8,500 km`, `h = 28 km`, `pitch = -0.019`, putting a full 128-px row at `m1 ≈ 267.1 > 250`) and confirms inside-slab rising-arch far-shell shading on `small` (`maxDistM = 11,000 km`, `pitch = 0.45`).

## Measurements (Apple Metal 3, silent headless Chromium)

### 1. Isolated single-pass-per-submit interleaved A/B & HDR parity (`f17123d` vs working tree)

Measured in one Playwright Chromium session on `apple · metal-3` with WebGPU `timestamp-query`, 36 forward/reverse interleaved iterations (8 warmup, 28 kept), comparing a null blend pass (`return vec4(0, 0, 0, 1)`), verbatim `f17123d` `atmosphere.wgsl`, and the real specialized pipeline bound by `AtmospherePass.encode()`. Parity was read back as raw `64×36` `rgba16float` HDR channels (`max abs diff` vs verbatim `f17123d`) for both the specialized pipeline (`maxDiffSpec`) and unspecialized default `ATMOS_SHADER_WGSL` (`maxDiffDyn`). `0` console/page/WebGPU validation errors.

| Case | Viewport | `null` min / p50 / p95 (ms) | `f17123d` base min / p50 / p95 (ms) | Specialized min / p50 / p95 (ms) | Total Δ (p50) | ALU over `null` Δ (p50) | HDR `maxDiffSpec` / `maxDiffDyn` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-dusk-near` | `1920×1080` | `0.142 / 0.144 / 0.149` | `0.273 / 0.276 / 0.278` | `0.212 / 0.215 / 0.219` | **`-22.1%`** | **`-46.2%`** | `0` / `0` |
| `great-dusk-720` | `1280×720` | `0.073 / 0.074 / 0.075` | `0.138 / 0.140 / 0.145` | `0.109 / 0.111 / 0.113` | **`-20.7%`** | **`-43.9%`** | `0` / `0` |
| `orbital-horizon-250km` | `1920×1080` | `0.142 / 0.143 / 0.149` | `0.274 / 0.275 / 0.278` | `0.215 / 0.216 / 0.217` | **`-21.5%`** | **`-44.7%`** | `0` / `0` |
| `great-night-near` | `1920×1080` | `0.142 / 0.146 / 0.154` | `0.275 / 0.277 / 0.285` | `0.214 / 0.216 / 0.224` | **`-22.0%`** | **`-46.6%`** | `0` / `0` |
| `small-arch-up` | `1920×1080` | `0.146 / 0.152 / 0.158` | `0.396 / 0.400 / 0.404` | `0.356 / 0.360 / 0.363` | **`-10.0%`** | **`-16.1%`** | `0` / `0` |
| `orbital-above-50km` | `1920×1080` | `0.142 / 0.144 / 0.151` | `0.222 / 0.223 / 0.227` | `0.202 / 0.204 / 0.208` | **`-8.5%`** | **`-24.1%`** | `0` / `0` |

Earlier high-P-state ablation at `1920×1080` (`null = 0.038 ms`, `orig = 0.065 ms`) confirmed `clampLut` (`0.063 ms`), `insideOnly` (`0.064 ms`), `clamp+inside` (`0.062 ms`), and `clamp+inside+fast` (`0.055 ms`, `-37.0%` ALU over `null`), recovering nearly all of `clamp+noM2+fast` (`0.054 ms`) without sacrificing far-shell `m2` correctness.

### 2. Full M1 integration scenes (`1920×1080`, `high`, `durationS: 4`, 60 Hz vsync-paced)

Run via `tools/bench/src/runner.ts` `runBenchmarks(..., { headless: true, durationS: 4, viewport: { width: 1920, height: 1080 } })` on `apple · metal-3` (`timestamps: true`, `isSoftwareAdapter: false`, `0` errors on all 4 scenes). These are multi-pass overlapped TBDR timestamps at low 60 Hz DVFS clocks — NOT directly comparable to the isolated single-pass numbers above. Unmodified `gpu.tonemap` is included as a same-frame full-screen reference.

| Scene (`1920×1080`, `high`) | `gpu.atmosphere` p50 / p95 / p99 / max (ms) | vs `1.0 ms` p95 budget | `gpu.tonemap` p50 / p95 (ms) | `atmo / tonemap` (p50) | `gpu.sky` p50 / p95 (ms) | `gpu.terrain` p50 / p95 (ms) | `render.frame` p50 / p95 (ms) | `render.interval` p50 / p95 (ms) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` | `1.065 / 1.163 / 2.094 / 2.115` | **OVER** (`+16.3%`) | `1.163 / 1.942` | `0.916×` | `0.909 / 0.944` | `1.614 / 1.735` | `1.826 / 2.993` | `17.217 / 17.829` (PASS) |
| `great-dusk-climb` | `1.379 / 1.616 / 2.592 / 2.592` | **OVER** (`+61.6%`) | `1.489 / 1.746` | `0.926×` | `1.160 / 1.403` | `1.377 / 2.342` | `0.412 / 2.794` | `16.670 / 16.670` (PASS) |
| `orbital-sunset-pan` | `1.557 / 1.619 / 1.624 / 1.625` | **OVER** (`+61.9%`) | `1.677 / 1.736` | `0.928×` | `1.375 / 1.459` | `2.126 / 2.282` | `2.017 / 3.524` | `16.670 / 16.670` (PASS) |
| `small-ring-arch` | `1.354 / 1.475 / 1.475 / 1.475` | **OVER** (`+47.5%`) | `1.460 / 1.585` | `0.927×` | `1.220 / 1.298` | `0.322 / 1.518` | `1.593 / 4.445` | `17.217 / 17.829` (PASS) |

All four scenes stay locked to 60 Hz (`render.interval` p95 `16.670–17.829 ms <= 18 ms`), and `gpu.atmosphere` consistently completes `7.2%–8.4%` faster than `gpu.tonemap` at p50 (`0.916×–0.928×`). Raw native-`1920×1080` p95 remains above `1.0 ms` due to the Metal 3 TBDR `rgba16float` load/store floor at low 60 Hz DVFS clocks (previously quantified with a null pass in `docs/log/2026-12-08-opt-295-gpu-atmosphere.md`), so `#295` remains open (`Refs #295`) pending internal resolution scaling (`#157` `render-taa`) or render-pass consolidation.

## Verification

- `pnpm --filter @arcward/render exec biome check src/atmosphere` — passed (`0` errors/warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere` — `4/4` files, `19/19` tests passed (`lut.test.ts` `10/10`)
- `pnpm --filter @arcward/render exec vitest run src/atmosphere/pass.browser.test.ts` — `7/7` tests passed (`1.303 s`, headless `apple · metal-3`, `atmos-seam-128x72.json`: `0.00%` pixels differ, CPU median `0.535 ms`)
- Isolated interleaved Metal 3 A/B + HDR `rgba16float` parity (`6/6` improved, `0` max abs diff, `0` errors)
- 4-scene `1920×1080` M1 benchmark (`durationS: 4`, headless `apple · metal-3`, `0` errors)
- Note: also ran `pnpm install --offline --frozen-lockfile` locally to restore the workspace symlink for `@arcward/detmath` inside `apps/web/node_modules` (no repository lockfile change).

## Left unfinished

- Native `1920×1080` overlapped 60 Hz DVFS `gpu.atmosphere` p95 remains `1.163–1.619 ms` (`> 1.0 ms` budget) because of the `rgba16float` TBDR `loadOp: 'load'` + `storeOp: 'store'` floor shared with `gpu.tonemap` (`1.585–1.942 ms` p95); `#295` stays open via `Refs #295`.
- Note for future follow-up (outside `#295`'s scope): `render.frame` p95 (`3.524 ms` on `orbital-sunset-pan`, `4.445 ms` on `small-ring-arch`) exceeded the `3.0 ms` CPU budget in the 4 s `1080p` run via `render.encode` (not `AtmospherePass`, which allocates nothing per frame and measures `0.535 ms` median total across the 3-pass browser test).
