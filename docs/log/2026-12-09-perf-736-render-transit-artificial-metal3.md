# Metal 3 Performance Audit & Optimization: `TransitRidePass` & `SKY_ARTIFICIAL_WGSL`

**Agent:** `[antigravity hydrogen-l-tf-high]` (`render-sky`)  
**Task:** `Refs #736`  
**Branch:** `antigravity/perf-736-render-transit-artificial-metal3` (from `origin/main` at `6565fafc`)

## Summary of Changes

Audited `packages/render/src/transit-ride/` and `packages/render/src/sky/artificial/` on Apple Metal 3 (`--headless` Chromium with `--use-angle=metal` / `--enable-unsafe-webgpu`, `renderer` internal targets at `1920x1080` and `2560x1440`, in-frame end-to-end timestamp deltas with mirrored/rotated draw order).

1. **`packages/render/src/transit-ride/transit-ride.wgsl` (zero-output math gating, bit-exact):**
   - Radial speed streaks: gated `sectorId = floor(angNorm)`, both `trHash1(...)` (`sin` hash) calls, `streamPos`, and streak `smoothstep(...)` inside `if (sectorLocal < 0.34)`, because `(1.0 - smoothstep(0.08, 0.34, sectorLocal))` is identically `0.0` for `sectorLocal >= 0.34` (~66% of every sector).
   - Tube/rim edge glow: gated `rimEdge = smoothstep(0.55, 1.25, r)` and `cos(...)` inside `if (periphMask > 0.01 && r > 0.55)`.
   - Shadow-square flicker: gated `farMask`, `cos(tr.params1.y)`, and `mix(...)` inside `if (sceneDepth < 0.015)` right after `textureLoad(depthTex, px, 0)`.
   - Kept `r = length(p)` and fragment flicker math unchanged (`C_fs_only`) after ablation showed changing `length(p)` -> `sqrt(dot(p,p))` caused up to 16-ULP `fract` drift (`C_discard` with fragment `discard;` was also tested and dropped as +1.8%..+3.4% slower on TBDR).

2. **`packages/render/src/sky/artificial/artificial.wgsl.ts` (intact segment fast-out, axis-night gating, deferred track-sun `acos`, bit-exact):**
   - `skyArtSegHealth`: short-circuits to `1.0` when `deadMaskF < 0.5 && dimMaskF < 0.5` (intact rings with zero dead/dim segment masks skip `% segCount`, `fract`, and `smoothstep`).
   - `skyArtSurfaceLight`: returns `vec4(0.0, 1.0, 0.0, nightFloor)` immediately on `axis-line` when `cycle * globalFlicker <= 0.0` (skipping all three `skyArtSegHealth` lookups at night), and reuses `cosD = cos(delta)` in `track-sun`.
   - `evalAxisLineCore`: computes `limbFade` and `coreOuter` before `skyArtSafeAtan2` + `skyArtSegHealth`, skipping the inner block across the outer glow band whenever `masterBright * limbFade <= 1e-5 && distTube >= coreOuter`; gates narrow core `exp(-distTube / 0.018)` to `distTube < 0.32` (below fp16 subnormal threshold `6e-8` past `0.32`).
   - `evalTrackSunCore`: defers `acos(cosStar)` inside `if (sunDist < tEnd && (sunPower > 1e-5 || cosStar > 0.985 || discOuter > 0.17))` and gates `gCore = exp(...) * 1.9` on `if (sunPower > 1e-5)` so occluded or dark-night off-disc sky rays skip `acos` and `exp`.
   - Kept `SkyPass` (`packages/render/src/sky/pass.ts` and `sky.wgsl`) untouched for zero Wave 13 overlap.

3. **Tests:**
   - `packages/render/src/transit-ride/transit-ride.test.ts`: Added WGSL gate ordering & presence checks (`#736`).
   - `packages/render/src/sky/artificial/artificial.test.ts`: Added WGSL invariant checks for `skyArtSegHealth` short-circuit, `cycle * globalFlicker` gate, `evalAxisLineCore` outer-glow skip, and `evalTrackSunCore` `acos` deferral.

## Real Apple Metal 3 Measurements (`verify-ta.mts --gpu`, post-final-edit)

Measured in-frame end-to-end GPU render-pass completion deltas (`12` frames × `6` rotated reps = `n=72` samples/variant + untimed warmup) with non-empty `rgba16float` (`f16` exact uint16 comparison) parity against `origin/main` and an identical `A2_dup_ctrl` control (`0` GPU errors across all 11 cases):

| Suite & Case (`litPx` / total) | `A_origin_main` med (p10) ms | `B_branch` med (p10) ms | Delta (med) | `A2_dup_ctrl` | `rgba16float` diffs |
| --- | --- | --- | --- | --- | --- |
| `TransitRidePass` `1920x1080` `tube` (`2,073,600` / `2,073,600`) | `0.1199` (`0.0968`) | `0.1095` (`0.0886`) | **`-8.65%`** | `-0.00%` | **`0` (`0` ULP)** |
| `TransitRidePass` `2560x1440` `tube` (`3,686,400` / `3,686,400`) | `0.1407` (`0.1400`) | `0.1280` (`0.1272`) | **`-9.03%`** | `-0.12%` | **`0` (`0` ULP)** |
| `TransitRidePass` `2560x1440` `rim` (`3,686,400` / `3,686,400`) | `0.1532` (`0.1528`) | `0.1400` (`0.1394`) | **`-8.65%`** | `-0.03%` | **`0` (`0` ULP)** |
| `SkyPass (lightKind=2)` `2560x1440` `sky-axis-day-intact` (`3,686,400`) | `0.4874` (`0.4864`) | `0.4913` (`0.4874`) | `+0.79%` | `+0.90%` | **`0` (`0` ULP)** |
| `SkyPass (lightKind=2)` `2560x1440` `sky-axis-night-damaged` (`3,686,400`) | `0.4861` (`0.4838`) | `0.4873` (`0.4854`) | `+0.24%` | `-0.01%` | **`0` (`0` ULP)** |
| `SkyPass (lightKind=2)` `2560x1440` `sky-track-day-intact` (`3,686,400`) | `0.4158` (`0.4121`) | `0.4022` (`0.3981`) | **`-3.29%`** | `-0.44%` | **`0` (`0` ULP)** |
| `SkyPass (lightKind=2)` `2560x1440` `sky-track-night-damaged` (`3,686,400`) | `0.4154` (`0.4136`) | `0.4033` (`0.4021`) | **`-2.90%`** | `+0.00%` | **`0` (`0` ULP)** |
| Isolated `SKY_ARTIFICIAL_WGSL` `1440p` `iso-axis-day-intact` (`3,686,400`) | `0.4432` (`0.4417`) | `0.1986` (`0.1968`) | **`-55.19%`** | `+0.12%` | **`0` (`0` ULP)** |
| Isolated `SKY_ARTIFICIAL_WGSL` `1440p` `iso-axis-night-damaged` (`3,686,400`) | `0.4435` (`0.4422`) | `0.0950` (`0.0940`) | **`-78.58%`** | `+0.16%` | **`0` (`0` ULP)** |
| Isolated `SKY_ARTIFICIAL_WGSL` `1440p` `iso-track-day-intact` (`3,686,400`) | `0.1645` (`0.1641`) | `0.1741` (`0.1737`) | `+5.83%` | `-0.05%` | **`0` (`0` ULP)** |
| Isolated `SKY_ARTIFICIAL_WGSL` `1440p` `iso-track-night-damaged` (`3,686,400`) | `0.1608` (`0.1604`) | `0.1417` (`0.1410`) | **`-11.87%`** | `+0.31%` | **`0` (`0` ULP)** |

(Note: In `ART_SKY`, `sky-axis-*` looks straight into sky `depth=0`, so `surfaceCov=0` skips `skyArtSurfaceLight` while real scenes with visible arch surface gain both the `-55%..-79%` intact/night `skyArtSurfaceLight` and `evalAxisLineCore` speedups; in isolated `iso-track-day-intact` where `sunDist < tEnd` and `sunPower > 1e-5` hold everywhere, the outer `if` adds `+0.0096 ms` while production `SkyPass` `sky-track-day-intact` improves `-3.29%`.)

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/transit-ride/pass.browser.test.ts src/sky/artificial/artificial.browser.test.ts src/sky/pass.browser.test.ts` — `3` files (`13` tests) PASS on Metal 3.
- Off-GPU suite run after final edit (`biome`, `tsc --noEmit`, `tools/check`, `@arcward/render` Node suite, `turbo typecheck lint --affected`, `@arcward/web build`).
