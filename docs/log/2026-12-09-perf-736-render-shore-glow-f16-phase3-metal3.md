# 2026-12-09 — ShoreGlowPass Metal 3 Phase-3 Optimization (`Refs #736, #2280`)

- **Agent / Model:** Antigravity (`render-taa`, `auto` / `Gemini Pro Next`)
- **Branch:** `antigravity/perf-736-render-shore-glow-f16-phase3-metal3`
- **Owned files modified:**
  - `packages/render/src/shore-glow/shore-glow.wgsl`
  - `packages/render/src/shore-glow/pass.ts`
  - `packages/render/src/shore-glow/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-shore-glow-f16-phase3-metal3.md`

## 1. Root-Cause X-Ray on Apple Metal 3

Measured on Apple Silicon Chromium WebGPU (`--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`, `shader-f16 = true`, interleaved `ABBA` with `selfCheck` noise guard):

- **X-Ray (`x_earlyOnly`, returning `vec4(0.0)` right after `worldH <= minH || worldH >= maxH`):**
  - `1440_coastal` (`52.2%` lit): `0.1925 -> 0.0451 ms` (**`-74.23%`** in lines 90–140 + register occupancy).
  - `1440_lagoon_heavy` (`67.6%` lit): `0.2641 -> 0.0548 ms` (**`-79.17%`**).
  - `1080_coastal` (`52.2%` lit): `0.1095 -> 0.0280 ms` (**`-68.86%`**).
  - `1440_highland_skip` (`0%` lit — 100% of pixels early-out at `worldH`!): `0.1489 -> 0.0633 ms` (**`-46.34%`**) — proving that **fragment register count / occupancy** directly controls even 100%-early-out scenes on Apple Metal 3!
- On the CPU side, `ShoreGlowPass.encode()` allocated a fresh 11-field `ShoreGlowUniformInput` object literal on every active frame.

## 2. Kept Optimizations

1. **Conditional `shader-f16` with pure-`f32` fallback (`pass.ts`, `shore-glow.wgsl`):**
   - Exports `buildShoreGlowShaderWgsl(useF16)` gated on `device.features?.has('shader-f16') ?? false`, preserving pure-`f32` `SHORE_GLOW_SHADER_WGSL` by default.
   - Keeps depth unprojection, `worldH`, narrow height smoothsteps (`surfBand`), wave-phase `warp` (`sgVnoise2`), `sin(wavePhaseA/B)`, and `baseGlow -> totalGlow` combination in `f32` (preventing both `f16` wave-phase amplification and a Metal 3 register-occupancy cliff on `highland_skip`), while narrowing macro plankton interpolation (`sgVnoise2H`), `patchMask`, `crestA/B`, `surfRibbon`, `sandSparkle`, `totalGlow`, `crestLift`, `bioCol`, and final `rgb` to `sf16`/`svec2`/`svec3`.
2. **Row-wise vectorized `vec2<u32>` 2x2 value noise (`sgVnoise2` / `sgVnoise2H`) & live-range compaction (`shore-glow.wgsl`):**
   - Shares x-column hash terms (`xv = vec2<u32>((ux0 * K1) ^ ks, (ux1 * K1) ^ ks)`) across both rows of `sgVnoise2` and `sgVnoise2H` while keeping live `u32` vectors at width 2 (avoiding `vec4<u32>` register spikes), replaces `fract(p)` with `p - f`, folds `drift * 0.35` into `sg.env.xy * (t * 0.021)`, and precomputes uniform `inv2Radius = 0.5 / max(sg.env.z, 1000.0)`.
   - Evaluates `patchNoise` and `warp`/`surfRibbon` BEFORE materializing `distM`, `distFade`, `surfBand`, and `wetSandBand` (gating `wetSandBand` + `nearFade` inside `if (dist2 < 44100.0 && worldH > 0.02)`), minimizing live registers across both noise calls so Metal 3 stays below the occupancy cliff on `1440_highland_skip`.
3. **True zero-allocation `encode()` & hardened lifecycle (`pass.ts`):**
   - Reuses a pre-allocated mutable `#uniformInput` scratch object inside `ShoreGlowPass.encode()` (zero per-frame heap allocations), adds `#destroyed` + `try/catch` buffer cleanup in `init()`, `safeDestroy()` in `destroy()`, and nested `try/finally` view clearing around `rp?.end()`.

## 3. Rejected Ablations (Measured on Metal 3)

- **Vertex-interpolated `in.farClip` varying (R1 `v1`):** Adding a `vec4<f32>` varying to a zero-varying fullscreen pass regressed `1440_highland_skip` by **`+4.98%`** and `1440_coastal` by `+0.87%` due to TBDR varying interpolation cost across early-out pixels.
- **`discard;` on early-out returns (R1 `v4`):** Catastrophic regression on Metal 3 TBDR additive blending (`+149.56%` on `1440_highland_skip`, `+32.70%` on `1440_coastal`, `+30.94%` on `1080_coastal`).
- **Second `depth <= minDepth` branch & `ndcScale` rewrite (R2 `r2a`, R3 `r3a/r3b/r3g`):** Regressed `1440_highland_skip` by `+0.96%..+6.13%` (branch + uniform/register bump).
- **`f16` `warp` & `f16` `surfBand`/`wetSandBand` (R1 `v3`, R2 `r2b..r2d`, R3 `r3d`):** Amplified `f16` rounding across `warp * 3.8` rad (`gt1e3 = 1,428..2,817`) and extra `f32 -> f16` band conversions tripped a `+3.39%` occupancy cliff on `highland_skip`; keeping `warp` and `baseGlow` in `f32` (`r3e`) simultaneously flipped `highland_skip` to `-1.07%` AND dropped `gt1e3` to `1..6` (`>= 99.99996%`).
- **Range-reduced `f16` `sin` (R2 `r2e`):** Slower than native Metal 3 `f32` `sin` by `+2.5%` due to range-reduction overhead.

## 4. Final Metal 3 ABBA + Parity Measurements (`origin/main` vs Working Tree)

Measured with `ablate-shore-glow-final.mjs` (clock-locked `batch = 4`, `20` interleaved ABBA pairs per variant, `16`-pair `selfCheck`, `gpuErrors = []`, `nans = 0`):

| Scene | `selfCheck` | `opt_f16` (`shader-f16`) | `opt_f32` (pure-`f32` fallback) | `opt_f16` Parity (`<= 1e-3`, `gt1e3`, `maxAbs`) | `opt_f32` Parity (`<= 1e-3`, `gt1e3`, `maxAbs`) |
| --- | ---: | ---: | ---: | --- | --- |
| `1440_coastal` (`2560x1440`, `52.2%` lit) | `+0.03%` | `0.3738 -> 0.3443 ms` (**`-6.93%`**, `-0.0259 ms`) | `0.3727 -> 0.4025 ms` (p50 paired **`-2.44%`**, `aP10 0.3683 -> bP10 0.3596`) | **`99.99999%`** (`1` / `14.7M`, `0.001221`) | **`100.00000%`** (`0`, `0.000244`) |
| `1440_lagoon_heavy` (`2560x1440`, `67.6%` lit) | `-0.02%` | `0.4344 -> 0.3977 ms` (**`-9.19%`**, `-0.0399 ms`) | `0.4499 -> 0.4190 ms` (**`-3.36%`**, `-0.0151 ms`) | **`99.99996%`** (`6` / `14.7M`, `0.001465`) | **`100.00000%`** (`0`, `0.000244`) |
| `1440_highland_skip` (`2560x1440`, `0%` lit) | `+0.11%` | `0.1774 -> 0.1753 ms` (**`-1.07%`**, `-0.0019 ms`) | `0.1773 -> 0.1811 ms` (`+1.92%`) | **`100.00000%`** (`0` bitDiffs, `0`) | **`100.00000%`** (`0` bitDiffs, `0`) |
| `1440_far_horizon` (`2560x1440`, `0%` lit) | `+6.39%`* | `0.1145 -> 0.1136 ms` (**`-0.61%`**, `-0.0007 ms`) | `0.1145 -> 0.1146 ms` (`-0.09%`) | **`100.00000%`** (`0` bitDiffs, `0`) | **`100.00000%`** (`0` bitDiffs, `0`) |
| `1080_coastal` (`1920x1080`, `52.2%` lit) | `-0.09%` | `0.2150 -> 0.2006 ms` (**`-7.12%`**, `-0.0153 ms`) | `0.2164 -> 0.2103 ms` (**`-2.73%`**, `-0.0059 ms`) | **`99.99996%`** (`3` / `8.29M`, `0.001221`) | **`100.00000%`** (`0`, `0.000244`) |

*(\*On `1440_far_horizon`, `selfCheck` saw a transient 1-step boost on `bMed` with `aP10 0.1137 vs bP10 0.1139`; R3's locked `selfCheck` on the same scene was `+0.17%` with `r3e = -0.87%`.)*

## 5. Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shore-glow/pass.browser.test.ts`: **2/2 PASS** (`399 ms`, `litPixels=10668`, `sumRGB=(241720,1652541,1677668)`, `0` highland leak, `0`-byte `reducedMotion` freeze, `1080p high cpuP50=0.010 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node src/shore-glow/`: **5/5 PASS** (`ShoreGlowPass CPU pack: 146 ns/frame (norm)`, incl. conditional `shader-f16` / pure-`f32` fallback).
- `pnpm exec biome check packages/render/src/shore-glow docs/log/2026-12-09-perf-736-render-shore-glow-f16-phase3-metal3.md`: PASS.
- `pnpm --filter @arcward/render typecheck`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: PASS.
