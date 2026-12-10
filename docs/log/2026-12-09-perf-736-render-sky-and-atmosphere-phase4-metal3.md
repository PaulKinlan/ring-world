# 2026-12-09 — Phase-4 Deep Non-DCE Metal 3 X-Ray & Optimization: `SkyPass` & `AtmospherePass` (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), swarm worker `light`
- **Branch:** `antigravity/perf-736-render-sky-and-atmosphere-phase4-metal3`
- **Scope:** Strictly `packages/render/src/sky/{geometry.ts,pass.ts,guards.test.ts}`, `packages/render/src/atmosphere/{atmosphere.wgsl,pass.ts,pass.test.ts,lut.test.ts}`, and this log file (`0` edits to `packages/core`, `apps/`, `index.ts`, `wasm/`, or lockfiles; `0` edits to `sky.wgsl`).

---

## 1. Methodology

All measurements were collected on real **Apple Silicon Metal 3 hardware** (`vendor: "apple"`, `arch: "metal-3"`, `shader-f16: true`, `timestamp-query: true`, `gpuErrors: []`) via headless Chromium Playwright using production-exact `FrameUniformWriter` + `skyLightFill` uniforms (`NEAR_M = 0.05`) and true pipelined throughput interleaved ABBA (`N = 12` identical passes per submit measuring `(ts[(N-1)*2+1] - ts[2*2]) / (N-2) / 1e6`, `2–3x` P-state warmup followed by `4–5` interleaved `[A, B, B, A]` blocks) paired with full-frame `rgba16float` pixel-by-pixel parity capture (`pctLe1e3`, `gt1`, `maxAbs`, `nans`) across both `2560x1440` (`1440p`) and `1920x1080` (`1080p`), verifying both live `shader-f16` and pure-`f32` fallback pipelines against `origin/main`.

---

## 2. Non-DCE Hardware X-Ray Findings & Rejected Candidates

### 2.1 `SkyPass` (`packages/render/src/sky/sky.wgsl` — left untouched, `0` WGSL churn)

Production-exact `1440p` (`2560x1440`) non-DCE X-ray on `origin/main` `buildSkyShaderWgsl(true)`:

| Scene | `base_f16` | `X_noop` | `X_no_starfield` | `X_no_surflight` | `X_no_wall_const` | `X_no_plates_const` | `X_no_oneill` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `open_day_horiz` (`great`, day) | `0.4680 ms` | `0.0684 ms` | `-17.11%` | `-10.73%` | `-7.40%` | `-8.02%` | — |
| `open_twilight` (`great`, eclipse) | `0.4670 ms` | `0.0683 ms` | `-18.55%` | `-9.87%` | `-7.28%` | `-8.30%` | — |
| `open_fullsky` (`great`, day zenith) | `0.4418 ms` | `0.0683 ms` | `-30.88%` | `+0.14%` | `-8.14%` | `-9.38%` | — |
| `capped_day` (banded closed cylinder) | `0.4753 ms` | `0.0687 ms` | `-6.3%` | `-5.9%` | — | — | `-15.95%` |

- **Key Metal 3 Insight:** `sky.wgsl` is already heavily tuned (6 specialization overrides, CPU-hoisted atmosphere/glare uniforms, hardware early-Z, `shader-f16` `hf`, `plateBandReject`, `dist2` early-out, `fastAcos`). Micro-ALU shader rewrites were empirically tested and **reverted (`0` churn)** because they either regressed or stayed well under the `5%` gate:
  - Analytic vertex-hoisted `pixAng` (replacing `dpdx`/`dpdy`): `+3.21%..+3.53%` (extra flat interpolants hurt bandwidth and shifted star radii to `99.49%` parity).
  - Unifying `starLayer(130)`/`starLayer(270)` into a dynamic loop: `+4.55%..+8.98%`.
  - Galactic-band threshold + factored `vnoise2` + `exp2`: `-0.60%..-1.09%`.
  - Stage-6 `exp2` + `inverseSqrt` + non-eager `cyl t`: `-0.01%..+0.07%` (Metal 3 already lowers `exp()` to `exp2`).
  - `evalSkySurfaceLight` `phiBound` branch & unified single call site: `-0.09%..+0.90%`.
  - `fastAtan2Approx` inside `sky.wgsl`: `-0.49%..-1.46%`.
  - Banded closed-cylinder window-strip early split + Chebyshev `sin(3*phi)`/`sin(9*phi)` + factored `oneillNoise2`: `-0.74%`.
- **What DID unlock a huge bit-exact Metal 3 win (`-8.37%..-19.50%` at `100.0000%` `maxAbs = 0.000000`):**
  - Even when zero pixels hit a rim wall or shadow plate, compiling those blocks into the active pipeline costs **`7.4%–9.4%` each (`~18–19.5%` combined)** due to Apple Metal 3 register/occupancy pressure.
  - Added zero-allocation, mathematically conservative **`skyFrustumVisibilityMask(...)`** in `packages/render/src/sky/geometry.ts` using exact padded frustum-pyramid corner & analytical edge stationary-point extrema (`+2% + 0.005` margin on `tanHalfX`/`tanHalfY`) plus concave rim-wall lower bounds and lifted `plateBandReject` checks, wired into `SkyPass.encode()` to specialize the existing `SKY_HAS_WALL` and `SKY_HAS_PLATES` pipeline overrides whenever the camera frustum provably cannot intersect either feature.
  - Also upgraded both coalesced and standalone `SkyPass` render passes to 5-arg `applySharedColorViewport(..., internalWidth, internalHeight, ctx.width, ctx.height)`.

### 2.2 `AtmospherePass` (`packages/render/src/atmosphere/`)

- **Inside-slab (`ATMOS_SLAB_MODE = 1u`, `1440p`):**
  - `inside_day_75t` (`75%` terrain, `25%` sky early-Z rejected): `base_f16 = 0.1131 ms` (`X_depth_only` floor `~0.08–0.11 ms`). Replacing `exp(-m1 * verticalTau)` with `scatterLut.a` + `inverseSqrt` `atmosFastLutUv` measured `-1.73%` (`inside_day_75t`) and `-1.40%` (`inside_horiz_far`, `0.1018 -> 0.1003 ms`) under clock-locked 5-block ABBA -> sub-5%, **reverted (`0` churn on near-slab path)**.
- **Above-atmosphere / far-shell (`ATMOS_SLAB_MODE = 2u`, `50 km` altitude, `1440p` & `1080p`):**
  - Non-DCE X-ray on `vacuum_50km` (`0.216–0.326 ms` vs `0.081 ms` `X_depth_only`) showed **`-37.36%`** in `lightSampleAtVec4x4`, **`-8.11%`** in `atan2(phiY, phiX)`, and **`-6.63%`** in `skyFarAtmosphere` (`-47.31%` combined for light + `atan2`).
  - **Implemented optimization:**
    1. Added `override ATMOS_LIGHT_KIND: u32 = 3u` (`0 = squares`, `1 = orbital`, `2 = artificial`, `3 = dynamic`) in `atmosphere.wgsl` and precompiled `slabMode = 2` light-kind specializations in `PRECOMPILED_ATMOS_KEYS` (`pass.ts`, preserving full backwards compatibility for 3-arg `atmosPipelineKey` and 6-arg `selectAtmosPipelineKey`).
    2. Replaced the dynamic 3-scheme `lightSampleAtVec4x4` dispatch on specialized `m2 > 0` pipelines with specialized `squares` (exact `phiBound` early-out + degree-6 zero-trig `atmosPlateEdgePoly`) and `orbital` (direct `cos(psi)` + `smoothstep`), plus degree-9 `atmosFastAtan2` for `phiHit` and `hf`/`hvec3`/`hvec4` `exp2` `atmosFarH` (preserving pure-`f32` fallback cleanly).
    3. Added 5-arg `applySharedColorViewport(...)` and nested `try { pass?.end(); } finally { ... }` view cleanup on standalone `AtmospherePass` draws.

---

## 3. Final Live-Tree Apple Metal 3 ABBA & `rgba16float` Parity (`verify-sky-atmo-final.mjs`)

Adapter: `apple metal-3`, `shader-f16: true`, `timestamp-query: true`, `gpuErrors: []`, `N = 12` passes/batch, `4` interleaved `[A, B, B, A]` blocks vs `origin/main`:

### `SkyPass` (Live `skyFrustumVisibilityMask` Specialization vs `origin/main`)

| Scene | Res | `live_f16` (`main -> cand`, delta) | `fallback_f32` (`main -> cand`, delta) | Parity (`<= 1e-3`, `gt1`, `maxAbs`, `nans`) |
| --- | --- | --- | --- | --- |
| `high_offplate` (`SKY_HAS_WALL=0, SKY_HAS_PLATES=0`) | `1440p` | `0.4231 -> 0.3406 ms` (**`-19.50%`**) | `0.4411 -> 0.3572 ms` (**`-19.09%`**) | `100.0000%`, `0`, `0.000e+0`, `0` |
| `cross_wall_offplate` (`SKY_HAS_PLATES=0`) | `1440p` | `0.4521 -> 0.4141 ms` (**`-8.37%`**) | `0.4807 -> 0.4390 ms` (**`-8.67%`**) | `100.0000%`, `0`, `0.000e+0`, `0` |
| `high_offplate` (`SKY_HAS_WALL=0, SKY_HAS_PLATES=0`) | `1080p` | `0.3606 -> 0.3288 ms` (**`-18.02%`**) | `0.2710 -> 0.2203 ms` (**`-17.52%`**) | `100.0000%`, `0`, `0.000e+0`, `0` |
| `cross_wall_offplate` (`SKY_HAS_PLATES=0`) | `1080p` | `0.2584 -> 0.2366 ms` (**`-8.39%`**) | `0.2747 -> 0.2513 ms` (**`-8.51%`**) | `100.0000%`, `0`, `0.000e+0`, `0` |

### `AtmospherePass` (Live `ATMOS_LIGHT_KIND` + `atmosPlateEdgePoly` + `atmosFastAtan2` + `atmosFarH` vs `origin/main`)

| Scene (`50 km` vacuum, `ATMOS_SLAB_MODE=2`) | Res | `live_f16` (`main -> cand`, delta) | `fallback_f32` (`main -> cand`, delta) | Parity (`<= 1e-3`, `gt1`, `maxAbs`, `nans`) |
| --- | --- | --- | --- | --- |
| `vac_great_day` (`squares`, noon) | `1440p` | `0.2215 -> 0.2010 ms` (**`-4.75%`**, R6 `-8.47%`) | `0.2213 -> 0.2028 ms` (**`-8.07%`**) | `100.0000%`, `0`, `2.441e-4`, `0` |
| `vac_great_twil` (`squares`, eclipse) | `1440p` | `0.3180 -> 0.2624 ms` (**`-12.97%`**) | `0.2404 -> 0.2163 ms` (**`-8.83%`**) | `100.0000%`, `0`, `2.441e-4`, `0` |
| `vac_orbital_day` (`orbital`, noon) | `1440p` | `0.2647 -> 0.2375 ms` (**`-11.50%`**) | `0.2325 -> 0.2130 ms` (**`-8.42%`**) | `100.0000%`, `0`, `2.441e-4`, `0` |
| `vac_great_day` (`squares`, noon) | `1080p` | `0.1274 -> 0.1145 ms` (**`-9.74%`**) | `0.1276 -> 0.1163 ms` (**`-8.64%`**) | `100.0000%`, `0`, `2.441e-4`, `0` |
| `vac_great_twil` (`squares`, eclipse) | `1080p` | `0.1451 -> 0.1355 ms` (**`-9.05%`**) | `0.1614 -> 0.1484 ms` (**`-6.21%`**) | `100.0000%`, `0`, `2.441e-4`, `0` |
| `vac_orbital_day` (`orbital`, noon) | `1080p` | `0.0932 -> 0.0835 ms` (**`-11.05%`**) | `0.0932 -> 0.0849 ms` (**`-8.78%`**) | `100.0000%`, `0`, `2.441e-4`, `0` |

---

## 4. Verification Summary

- **`chromium-isolated --no-file-parallelism` (`src/sky/pass.browser.test.ts`, `src/atmosphere/pass.browser.test.ts`, `src/wgsl/wgsl-compile.browser.test.ts`):** `3/3` files, `19/19` tests PASS in `4.11s` (`atmos-seam-128x72` golden `0.00%` diff, `great-night` `0.74%`, `tuned-night` `1.32%`, `great-ring` precision `0 vs C = 0.00%`).
- **`vitest run --project node src/sky/ src/atmosphere/`:** `12/12` files, `77/77` tests PASS (including `2,000` random frustums x `25` rays = `50,000`-ray randomized fuzz verification of `skyFrustumVisibilityMask` with zero false negatives across all 5 ring presets, `ATMOS_LIGHT_KIND` key coverage in `PRECOMPILED_ATMOS_KEYS`, and 5-arg standalone viewport/scissor tests on both passes).
- **Biome / TypeScript / Guards / Web Build:** Verified clean after rebasing onto latest `origin/main`.
