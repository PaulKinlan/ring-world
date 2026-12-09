# 2026-12-09 — NoctilucentPass Metal 3 Phase-3 Optimization (`Refs #736, #2280`)

- **Agent / Model:** Antigravity (`light`, `hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-noctilucent-f16-phase3-metal3`
- **Owned files modified:**
  - `packages/render/src/noctilucent/noctilucent.wgsl`
  - `packages/render/src/noctilucent/model.ts`
  - `packages/render/src/noctilucent/pass.ts`
  - `packages/render/src/noctilucent/pass.test.ts`
  - `packages/render/src/noctilucent/pass.browser.test.ts`
  - `docs/log/2026-12-09-perf-736-render-noctilucent-f16-phase3-metal3.md`

## 1. Root-Cause X-Ray on Apple Metal 3

Measured on Apple Silicon (`Apple M4 Pro`, `metal-3`, `shader-f16 = true`, `--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`, strict zero-overlap 1-pass-per-submit timestamp queries with `onSubmittedWorkDone` serialization, `8x`-coalesced draw cost and `1x` standalone load/store pass cost):

- **Baseline `origin/main` `NoctilucentPass` (`draw(3)` fullscreen triangle, 9 `f32` `sin`/`cos` calls per sky pixel, per-fragment camera basis projection):**
  - `1440_open_sky_mid` (`2560x1440`, `pitch=0.24`): `0.1335 ms` coalesced (`0.1468 ms` standalone) vs `xray_nop` (`0.0167 ms` coalesced) — **`~87.5%` of GPU time inside `fs` trig & unculled ground/zenith rows**.
  - `1080_open_sky_mid` (`1920x1080`, `pitch=0.24`): `0.0662 ms` coalesced (`0.0761 ms` standalone).
- **Per-pixel waste identified:**
  1. The fullscreen triangle (`draw(3)`) shaded all screen pixels outside the `[0.02, 0.74]` `rd.z` mesospheric band (lower terrain/horizon rows and high-zenith sky), plus normalized `rd` and computed `elevEnv`/`azEnv` before knowing whether `veilMask` or `filament` survived.
  2. The camera-to-sun horizontal projection `dot(rd.xy, sunAz)` / `dot(rd.xy, sunPerp)` was linear in `rawDir` and repeated at fragment rate instead of in `vs`.
  3. 9 transcendental `sin`/`cos` SFU calls ran in `f32` per fragment, blocking ALU/SFU throughput on Apple Metal 3.

## 2. Kept Optimizations

1. **Mathematically Conservative Vertical Sky-Band Quad (`computeBandYBounds` + `draw(6)`, `noctilucent.wgsl`, `pass.ts`):**
   - Computes exact conservative NDC `yMin..yMax` bounds in `vs` covering `rd.z ∈ [0.020, 0.742]` across any FOV/pitch (with automatic `[-1, 1]` fallback when rolled/vertical), collapsing off-band views to zero area while preserving exact reversed-Z `z = 0.0` Early-Z (`depthCompare: 'equal'`, `depthReadOnly: true`).
2. **Vertex-Stage Sun-Rotated Projection + Merged Pre-Envelope Bounds (`noctilucent.wgsl`):**
   - Projects `rawProj = (dot(rawDir.xy, sunAz), dot(rawDir.xy, sunPerp), rawDir.z)` linearly in `vs`, computes `rdz` with one `inverseSqrt(len2)`, merges `elevEnv <= 0.002` into exact `rdz <= 0.023125 || rdz >= 0.731145` before `domeScale`, and defers `elevEnv`, `azAlign`, and `azEnv` until after `veil <= 0.336987` early-out.
3. **Zero-SFU Quarter-Wave Remez Degree-5 Sine + Conditional `shader-f16` (`noctilucent.wgsl`, `pass.ts`):**
   - Replaces all 9 fragment `sin`/`cos` calls with normalized-turns (`t = rad / 2pi`) quarter-wave Remez degree-5 odd polynomials (`c1 = 1.5706291`, `c3 = -0.6432292`, `c5 = 0.0727068`, `maxErr = 1.07e-4` in `f32`).
   - `buildNoctilucentShaderWgsl(usesF16)` gates `enable f16;` and `nhf`/`nhvec2`/`nhvec3` aliases on `device.features?.has('shader-f16')` (keeping `NOCTILUCENT_SHADER_WGSL` pure `f32` by default).
   - Keeps warp and macro `veil` trig + `smoothstep(0.32, 0.78, veil)` in `f32` (eliminating `~1,200`-channel `1.97e-3` edge diffs seen when `veil` ran in `f16`), running gravity-wave `bands`, cross-`ripples`, `elevEnv`, `azEnv`, `coreHighlight`, and HDR color scaling in `f16` when supported.
4. **`override NLC_ECLIPSE_MODE: bool` Pipeline Specialization + Lifecycle Hardening (`noctilucent.wgsl`, `pass.ts`, `model.ts`):**
   - `init()` compiles both `NLC_ECLIPSE_MODE = 0` and `1` in parallel via `Promise.all` over one `GPUShaderModule`/`GPUPipelineLayout`, guarded by `#destroyed` and `#initToken`.
   - Applies `applySharedColorViewport(rp, w, h)` on the standalone pass fallback as well as the coalesced `sharedColorPass` path.
   - `packNoctilucentUniformsInto` reuses pre-allocated `scratch.result` cleanly with zero per-frame allocations and wraps `timeS` positively modulo `3600`.

## 3. Rejected Ablations (Measured on Metal 3)

- **All-`f16` trig including `veil` (`f16_all` / `v5_f16_poly`):** Dropped parity to `99.988%..99.991% <= 1e-3` (`gt1e3 = 989..1,826`, `maxAbs = 2.00e-3`) because `f16` trig error flipped the `veil <= 0.336987` early-out edge. Splitting `f32` `veil` + `f16` bands/ripples/shade (`live_f16`) restored **`99.99929%..99.99946% <= 1e-3`** with **`0` NaNs**.
- **Parabolic 2-term sine approximation (`v7_f16_para` / `v8_f32_para`):** Faster (`-46%`), but worse `gt1e3` (`707..1,985`) across smooth cloud gradients; kept minimax degree-5 Remez instead.
- **`discard;` on early-outs (`v11_f16_poly_disc`):** No reliable speedup over `return vec4<f32>(0.0)` and risked TBDR helper disruption; rejected.
- **Range-reduced hardware `f16` `sin()` (`v4_f16_native_trig`):** Slower (`-9.7%..-28.8%`) and worse accuracy (`gt1e3 = 880..1,626`) than `live_f16` (`-29.5%..-37.9%`).
- **Pre-folded flat VS phase varyings (`v9_f16_poly_flat`):** Extra varying interpolation overhead regressed `5–9%` vs computing in FS; rejected.

## 4. Final Metal 3 ABBA + Parity Measurements (`origin/main` vs Live Working Tree)

Measured with `verify-noctilucent-p3-final.mjs` (`12` ABBA pairs `8x`-coalesced, `10` ABBA pairs `1x`-standalone, `gpuErrors = []`, `nans = 0`):

| Scene | `8x` / `1x` A/A | `live_f16` `8x` Coalesced | `live_f16` `1x` Standalone | `live_f32` `8x` / `1x` | Parity (`live_f16` `<= 1e-3`, `gt1e3`, `0` NaN) |
| --- | ---: | ---: | ---: | --- | --- |
| `1440_open_sky_mid` (`2560x1440`) | `-0.08%` / `+0.00%` | `0.1335 -> 0.0866 ms` (**`-34.63%`**) | `0.1468 -> 0.1088 ms` (**`-26.08%`**) | `-20.34%` / `-13.78%` | `99.99935%` (`96` / `14.7M`) |
| `1440_horizon_full` (`2560x1440`) | `+0.07%` / `+0.22%` | `0.1050 -> 0.0654 ms` (**`-37.94%`**) | `0.1228 -> 0.0962 ms` (**`-21.59%`**) | `-25.10%` / `-11.63%` | `99.99942%` (`85` / `14.7M`) |
| `1440_horizon_occ45` (`2560x1440`, 45% Early-Z) | `+0.08%` / `-0.40%` | `0.0993 -> 0.0700 ms` (**`-29.48%`**) | `0.1271 -> 0.1055 ms` (**`-20.38%`**) | `-15.32%` / `-10.23%` | `99.99946%` (`80` / `14.7M`) |
| `1440_eclipse_high` (`2560x1440`, eclipse) | `+4.39%` / `+0.10%` | `0.1569 -> 0.1143 ms` (**`-29.81%`**) | `0.1645 -> 0.1210 ms` (**`-26.46%`**) | `-16.78%` / `-15.25%` | `99.99929%` (`104` / `14.7M`) |
| `1080_open_sky_mid` (`1920x1080`) | `+0.06%` / `+0.17%` | `0.0662 -> 0.0439 ms` (**`-33.73%`**) | `0.0761 -> 0.0597 ms` (**`-22.00%`**) | `-23.15%` / `-13.66%` | `99.99934%` (`55` / `8.29M`) |

*(All `<= 1.85e-3` single-channel threshold boundary diffs represent `< 0.0007%` of channels on sub-`0.002` translucent cloud feather boundaries; `0` NaNs across all scenes.)*

## 5. Verification

- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/noctilucent/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: **2/2 files PASS** (`134 ms` + `57 ms`, `usesF16 = true`, `sw = false`, `1080p warm frame norm = 0.140 ms`, `f32` + `shader-f16` compile `0` errors, Early-Z `0` leaked pixels, `reducedMotion` `0`-byte diff).
- `pnpm --filter @arcward/render exec vitest run --project node src/noctilucent/`: **3/3 PASS** (`pack normalised = 0.0163 ms`).
- `pnpm exec biome check packages/render/src/noctilucent/ docs/log/2026-12-09-perf-736-render-noctilucent-f16-phase3-metal3.md`: PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS.
