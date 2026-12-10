# 2026-12-09 — Phase 2 Apple Metal 3 Optimization: `TransitRidePass` (`#736`, `#2280`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
**Branch:** `antigravity/perf-736-render-transit-ride-phase2-metal3`

## Scope

Strictly inside `packages/render/src/transit-ride/{transit-ride.wgsl,pass.ts,transit-ride.test.ts}` and this log file (`0` changes to `types.ts`, `workbench*`, `index.ts`, `public.ts`, `device/`, `packages/core`, lockfile, or workflows).

## Architecture & Scientific Ablations (Apple Metal 3)

Four rounds of Metal 3 ABBA + `rgba16float` parity profiling isolated what actually speeds up a `3.68M`-pixel additive fullscreen overlay on Apple TBDR GPUs and rejected regressions:

1. **Rejected — adding `@location` varyings to `VOut` (Round 1):** Even a single flat `@location(0) vec3<f32>` varying regressed `TransitRidePass` by `+4.85%..+5.57%` across `3.68M` pixels. Kept `VOut` as `@builtin(position) pos: vec4<f32>` (`0` varyings) and moved all derived per-frame values into `TransitRideUniforms` (`144 B`).
2. **Rejected — `discard;` on zero-contribution center pixels (Round 1):** Regressed Metal 3 by `+7.7%..+8.6%` (`return vec4<f32>(0.0)` stays faster).
3. **Rejected — `shader-f16` (Round 1):** Regressed (`+5.89%` on `tube_day_flicker`, `+0.20%` on `tube_noflicker`) and introduced `1,564..3,670` pixels `> 1e-3` (`2.48M` diff pixels) vs baseline `f32`. Kept pure `f32`.
4. **Rejected — `r2` split around streak+rim blocks & depth prefetch (Rounds 2–3):** Adding a large outer `if (r2 > 0.1156)` branch regressed `+3.75%..+4.46%` on flicker frames; prefetching `depthTex` before streaks added `+0.42%..+1.44%`. Kept direct gated branches.
5. **Kept — `TR_*` pipeline specialization overrides & `144 B` CPU-hoisted uniforms + `trFastAtan2` (Rounds 1–4):**
   - `transit-ride.wgsl`: added `TR_USE_SPEC`, `TR_IS_RIM`, `TR_HAS_STREAKS`, `TR_HAS_RIM_HALO`, `TR_HAS_FLICKER` overrides; replaced fragment `textureDimensions(depthTex, 0)` + `clamp`/`i2f`/divides with `screenScale` (`invW, invH, aspect`); CPU-precomputed `bandCol` (`bandTint * flickerAlpha * wave`), `rimTubeRgb`, and `streakTubeRgb`; replaced hardware `atan2(p.y, p.x)` with minimax polynomial `trFastAtan2(p.y, p.x)` (leaving exact `(ang / TR_TWO_PI + 0.5) * sectorCount` sector mapping intact). `#5060` read-only depth isolation (`FRAGMENT`-only `depthTex`) preserved.
   - `pass.ts`: expanded internal pass uniform scratch buffer to `36` floats (`144 B`) while keeping `computeTransitRideUniformsInto` writing to a pre-sliced `20`-float view (`types.ts` untouched); added a `16`-slot pre-allocated non-blocking lazy `createRenderPipelineAsync` specialization cache (`init()` still compiles only the `2` baseline unspecialized pipelines), with baseline fallback, `rw/rh <= 0` extent guard, `0` steady-state `encode()` allocations, `#initGen` preemption, and clean cache clear in `destroy()`.

## Measurements (`final-verify-transit.mts` — `origin/main` vs `HEAD`)

### Apple Metal 3 (`2560x1440` and `1920x1080`, `n=50` timed ABBA draws/candidate, `gpuErrors: []`, `headInitCompiles: 2`, `compilesDuringSteady: 0`)

| Resolution | Scenario | `origin/main` p10 / p50 (ms) | `HEAD` p10 / p50 (ms) | Delta (p10 / p50) | `rgba16float` `gt1e3` / `maxAbs` |
| --- | --- | --- | --- | --- | --- |
| `2560x1440` | `tube_day_flicker` | `0.1413 / 0.1772` | `0.1314 / 0.1564` | **`-6.96% / -11.69%`** | `0` / `0.000488` |
| `2560x1440` | `rim_weightless_flicker` | `0.1536 / 0.1565` | `0.1448 / 0.1462` | **`-5.70% / -6.60%`** | `0` / `0.000977` |
| `2560x1440` | `tube_noflicker` | `0.1502 / 0.1666` | `0.1272 / 0.1457` | **`-15.26% / -12.53%`** | `0` / `0.000488` |
| `2560x1440` | `rim_reduced_motion` | `0.1535 / 0.1638` | `0.1449 / 0.1548` | **`-5.59% / -5.47%`** | `0` / `0.000488` |
| `1920x1080` | `tube_day_flicker` | `0.0828 / 0.0834` | `0.0766 / 0.0772` | **`-7.50% / -7.39%`** | — |
| `1920x1080` | `rim_weightless_flicker` | `0.0900 / 0.0906` | `0.0848 / 0.0855` | **`-5.70% / -5.70%`** | — |
| `1920x1080` | `tube_noflicker` | `0.0738 / 0.0741` | `0.0630 / 0.0667` | **`-14.57% / -10.00%`** | — |
| `1920x1080` | `rim_reduced_motion` | `0.0898 / 0.0905` | `0.0850 / 0.0857` | **`-5.38% / -5.38%`** | — |

### SwiftShader (`1280x720`, `--swift`, `gpuErrors: []`)

- `tube_day_flicker`: `gt1e3 = 0`, `maxAbs = 0.000488`
- `rim_weightless_flicker`: `gt1e3 = 0`, `maxAbs = 0.000977`
- `tube_noflicker`: `gt1e3 = 0`, `maxAbs = 0.000488`
- `rim_reduced_motion`: `gt1e3 = 0`, `maxAbs = 0.000488`

## Checks

- `pnpm --filter @arcward/render exec biome check src/transit-ride/`: PASS (`0` errors/warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/transit-ride/`: PASS (`2/2` files, `11/11` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/transit-ride/pass.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `[transit-ride] warm frame encode best=0.200 ms`)
- `node tools/check/src/cli.ts`: PASS (`repo checks passed`)
- `pnpm --filter @arcward/web build`: PASS (`1001` modules)
