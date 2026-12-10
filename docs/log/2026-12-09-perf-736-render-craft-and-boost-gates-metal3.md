# Session Log — 2026-12-09 — Metal 3 Render Optimization: `CraftBoostGatesPass`, `LandingBeaconsPass`, `CraftPass` (& Step 1 Sky/Horizon Audit)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Branch:** `antigravity/perf-736-render-craft-and-boost-gates-metal3` (`Refs #736, #2280`)
- **Disjoint Scope:** `packages/render/src/craft-boost-gates/{gates.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/landing-beacons/{pass.ts,pass.test.ts}`, `packages/render/src/craft/{pass.ts,craft.test.ts}` (`0` edits to `craft-boost-gates/courses.ts`, `landing-beacons/beacons.wgsl`, `craft/craft.wgsl`, `packages/core`, `index.ts`, `public.ts`, or lockfiles).

## Summary

1. **`CraftBoostGatesPass` (`-12.51%` to `-16.57%` GPU speedup @ `100.0000% <= 1e-3`, `0` NaNs):**
   - Replaced outer/inner radial `sqrt` threshold in `gates.wgsl` with squared-radius `r2 = dot(uv, uv)` early `discard` outside `[0.3844, 1.0]` **before** `textureLoad(depthTex)`.
   - Added conditional `shader-f16` support via `buildCraftBoostGatesWgsl(useF16)` emitting `enable f16;` + `gf16`/`gvec3` aliases when `device.features.has('shader-f16')`, while keeping `CRAFT_BOOST_GATES_SHADER_WGSL = buildCraftBoostGatesWgsl(false)` as the pure-`f32` fallback.
   - Added `!ctx.frameUniforms || !ctx.depthView` early guard, 5-argument `applySharedColorViewport`, and nested `try/finally` pass cleanup in `pass.ts`, plus unit assertions in `pass.test.ts`.
2. **`LandingBeaconsPass` (Pareto-Optimal Shader + Hygiene Only):**
   - Baseline `beacons.wgsl` already executes in `0.0022 - 0.0043 ms` (`~3 us`) on Apple Metal 3; three WGSL ablations (`bf16` + early `discard`, `bf16` + early `return`, pure `f32` early-out) all regressed (`+28%..+56%`), so `beacons.wgsl` stayed untouched.
   - Added `!ctx.frameUniforms || !ctx.depthView` early guard and 5-argument `applySharedColorViewport` across both coalesced and standalone render passes in `landing-beacons/pass.ts`, plus assertions in `pass.test.ts`.
3. **`CraftPass` (Pareto-Optimal Shader at `>= 99.999%` Parity + Hygiene Only):**
   - Already heavily optimized (`0.045 - 0.116 ms` at `1440p`, `0.069 - 0.071 ms` at `1080p`), with `90% - 97.6%` of cost inside `fsFrame` (`craftTrailsOnlyMs = 0.0019 - 0.0047 ms`).
   - Across `R1..R9` on Apple Metal 3 (`rgba16float`), keeping edge geometry/HDF specular terms within `>= 99.999% <= 1e-3` either regressed `1440_fly` / `1440_ship` or exceeded the `1e-3` tolerance under HDR `> 2.0` radiance; `craft.wgsl` stayed untouched.
   - Updated `craft/pass.ts` to use shared 5-argument `applySharedColorViewport` on both coalesced and standalone render passes inside nested `try/finally` and guarded `!ctx.frameUniforms || !ctx.encoder || !ctx.colorView`, with unit regression assertions in `craft.test.ts`.
4. **Step 1 Pareto Report (`gpu.hifi-sky`, `gpu.horizon-skirt`, `gpu.atmo-hifi-apply`, `0` commits):**
   - `HifiSkyPass` and `AtmosphereHifiApplyPass` are thin 8-line wrappers over the already-optimized `atmosphere-hifi` kernel (Scoreboard v4 `0.027 - 0.028 ms` each).
   - `OverviewSkirtPass` ablations (`SKIRT_HAS_BANDS: 0` removing `discard`, plus dot identity) yielded `< 0.7%` median change (`0.1287 -> 0.1279 ms` pre / `0.1962 -> 0.1952 ms` equal at `1440p` coastal; `0.1250 -> 0.1250 ms` pre at `1440p` bare; `0.0718 -> 0.0721 ms` at `1080p`), so `0` commits were made.

## Apple Metal 3 Measurements (`clock-locked` `24x`/`32x` ABBA + `rgba16float` Parity)

### `CraftBoostGatesPass` (`ablate-craft-step2-r3.mjs`)
- **`1440_ship`:** `0.01173 ms -> 0.01026 ms` (**`-12.51%`**), `nans=0, gt1e3=0, maxAbs=0`
- **`1440_fly`:** `0.00990 ms -> 0.00826 ms` (**`-16.57%`**), `nans=0, gt1e3=0, maxAbs=0`
- **`1080_ship`:** `0.00599 ms -> 0.00520 ms` (**`-13.23%`**), `nans=0, gt1e3=0, maxAbs=0`
- *(Consistent with earlier Metal 3 ABBA rounds `R1`: `-11.02% / -10.76% / -10.52%`, and `R2`: `-12.35% / -10.46%` with `0` diffs.)*

### `LandingBeaconsPass` (`beacons.wgsl`, `apple:metal-3`)
- Baseline: `0.0022 - 0.0043 ms` (`~3 us`)
- `R1` (`bf16` + early `discard`): `+40%..+46%` (rejected)
- `R2` (`bf16` + early `return`): `+28%..+43%` (rejected)
- `R3` (`f32` early `return`/`discard`): `+33%..+56%` (rejected)

### `CraftPass` (`craft.wgsl`, `apple:metal-3`, `rgba16float`)
- **X-ray (`R3`):** `craftTrailsOnlyMs` = `0.0033 ms` (`1440_ship`), `0.0047 ms` (`1440_fly`), `0.0019 ms` (`1080_ship`); `noExt = -18.4%..-35.8%`, `noHull = -31.1%..-57.3%`.
- **R4 (`if (rimBoost > 0.0)` early-out):** regressed `+11.8%..+36.7%` (warp divergence).
- **R6 (`fullF16`):** `-4.12%` (`1440_ship_boost`), `-8.24%` (`1440_ship_cruise` `NoPow26`), `-5.88%..-6.99%` (`1440_fly`), `-14.27%` (`1080_ship`), but `gt1e3 = 26k..51k` (`~98.7% <= 1e-3`, rejected).
- **R7 (`V1_vs` contiguous VS perimeter removing `clearX` `discard`):** `1440_ship_boost` `0.1160 -> 0.1283 ms` (`+10.57%`), `1440_ship_cruise` `0.0786 -> 0.0914 ms` (`+16.21%`), `1440_fly` `0.0484 -> 0.0504 ms` (`+4.15%`), `1080_ship` `0.0705 -> 0.0666 ms` (`-5.58%`), `gt1e3=350/571`, `maxAbs=0.105` (rejected; `clearX` TBDR early discard wins).
- **R8 (`V1_safeF16` keeping edge smoothsteps `f32`):** `1440_ship_boost` `0.1156 -> 0.1093 ms` (`-5.44%`, `gt1e3=309 / 14.7M` = `99.9979%`), `1440_ship_cruise` `0.0697 -> 0.0660 ms` (`-5.42%`, `gt1e3=314`), `1440_fly` `0.0447 -> 0.0473 ms` (`+5.68%`, `gt1e3=1143`), `1080_ship` `0.0692 -> 0.0691 ms` (`-0.13%`, `gt1e3=165`). (`V2_deepF16` regressed `+6.90%` / `+5.01%` due to mixed `f32<->f16` casts.)
- **R9 (`V1_islandF16` / `V2_exactSunKey` keeping only `bevel`/`frameMask`/`smoothEdge`/`fsTrail` in `f32`):** `1440_ship_boost` `-5.02% / +1.36%` (`gt1e3=10007 / 9885`), `1440_ship_cruise` `+25.71% / -3.51%` (`gt1e3=4733 / 4638`), `1440_fly` `+1.93% / +2.42%` (`gt1e3=4991 / 4760`), `1080_ship` `-0.39% / -1.90%` (`gt1e3=5635 / 5637`). Rejected to uphold `>= 99.999% <= 1e-3`.

## Verification (Rebased onto `origin/main` `9db92122`)

- **Metal 3 `chromium-isolated` (`--no-file-parallelism`):** `4/4` files, `6/6` tests PASS in `3.44s`:
  - `src/craft/pass.browser.test.ts`: `3/3` PASS (`[craft #1104] worst-case 60-instance frame encode best=0.1050 ms normalised=0.1050 ms`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`54ms`)
  - `src/craft-boost-gates/pass.browser.test.ts`: `1/1` PASS (`144ms`)
  - `src/landing-beacons/pass.browser.test.ts`: `1/1` PASS (`115ms`)
- **Compliance:** Conditional \`shader-f16\` with pure-\`f32\` fallback, zero \`performance.now()\` or per-frame heap allocations in \`encode()\`, 5-argument \`applySharedColorViewport\`, and nested \`try/finally\` pass cleanup.
