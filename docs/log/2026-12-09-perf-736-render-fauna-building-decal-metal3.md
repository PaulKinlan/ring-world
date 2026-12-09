# 2026-12-09 — Metal 3 X-ray, Early-Z, Specialization & `shader-f16` on `WorldMarkingsPass` (plus Pareto-Optimal X-ray of `BuildingPass` & `FaunaPass`)

- **Tool / Model:** Antigravity (`light` swarm worker, `gemini-4-neon-high`)
- **Branch:** `antigravity/perf-736-render-fauna-building-decal-metal3`
- **Tracking:** `Refs #736, #2280`
- **Files owned & modified:**
  - `packages/render/src/world-markings/decal.wgsl`
  - `packages/render/src/world-markings/pass.ts`
  - `packages/render/src/world-markings/pass.test.ts`
  - `packages/render/src/world-markings/pass.browser.test.ts`
  - `docs/log/2026-12-09-perf-736-render-fauna-building-decal-metal3.md`
  - *(Zero edits to `packages/render/src/building/*`, `packages/render/src/fauna/*`, `index.ts`, `placement.ts`, `wasm/`, `packages/core`, `apps/`, or lockfiles.)*

## What we measured & changed

### 1. `WorldMarkingsPass` (`packages/render/src/world-markings/`) — **KEPT (`-22.7%..-45.3%` Metal 3 win @ `100.0000% <= 1e-3`, `0` NaNs)**

#### Metal 3 X-ray findings
1. **TBDR `discard;` cliff:** `decal.wgsl` contained 10 `discard;` statements inside a `depthWriteEnabled: false`, `depthCompare: 'less-equal'`, `src-alpha / one-minus-src-alpha` color (`zero / one` alpha) blended pass. Under this blend equation, returning `vec4<f32>(0.0)` is mathematically bit-identical to `discard;` (`0 * 0 + (1 - 0) * dst = dst`, alpha `0 + 1 * dst = dst`) while preserving Apple Metal 3 hardware Early-Z and removing the per-quad discard mask (`-32.4%` HiFi / `-42.8%` M1 alone in dense `1440p` stress).
2. **`WM_HAS_AMBIENT` specialization (`SPEC_SLOT_COUNT` `8 -> 16`, `DEFAULT_SPEC_KEY = 15`):** Gating `ambientAt(in.clipPos.xy * invInternal, 1.0, linearDepthFromReversedZ(depth))` behind `override WM_HAS_AMBIENT: bool = true;` (driven by `this.#ambient.gtaoStrength > 0`) eliminates the screen-UV multiply, reversed-Z depth linearization, and packed-AO texture read whenever GTAO is inactive (additional `-2.7%` HiFi / `-1.2%` M1).
3. **Conditional `shader-f16` lighting (`buildWorldMarkingsShaderWgsl(useF16)`):** Injecting `enable f16; alias wmf16 = f16; alias wmvec3 = vec3<f16>;` (with a pure-`f32` fallback `alias wmf16 = f32; alias wmvec3 = vec3<f32>;`) strictly on the final direct/ambient/emissive lighting terms — while keeping `VsOut` compact (zero added flat varyings) and keeping OBB unprojection, `rockNoise2`, and alpha math in `f32` — delivered an additional `-2%..-17%` on Apple Metal 3 with `0` pixels exceeding `1e-3`.
   *(Note: an earlier R1 prototype that added 3 flat `VsOut` varyings and moved `rockNoise2`/alpha to `f16` regressed `+8%` and dropped parity to `99.86%`; it was discarded.)*
4. **Standalone dynamic-resolution viewport/scissor guard:** Added 5-arg `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)` on `WorldMarkingsPass.encode()`.

#### Clock-locked Apple Metal 3 ABBA & `rgba16float` parity (`hasTs=true`, `hasF16=true`, `gpuErrors=[]`)

**A. Live `decal.wgsl` vs `origin/main` — 64-decal cliff wall (`verify-wm-live.mjs`, 4-block ABBA x 16 passes):**

| Resolution & Mode | Variant | `origin/main` (ms) | Live (ms) | Delta | `<= 1e-3` Parity | `> 1e-3` px | NaNs | `maxAbs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `2560x1440` HiFi (`NR=1`) | `live_f16` | `0.1555` | `0.1095` | **`-29.56%`** | **`100.0000%`** | `0` | `0` | `4.883e-4` |
| `2560x1440` HiFi (`NR=1`) | `live_f32` | `0.1561` | `0.1255` | **`-19.63%`** | **`100.0000%`** | `0` | `0` | `6.104e-5` |
| `2560x1440` M1 (`NR=0`) | `live_f16` | `0.1633` | `0.1219` | **`-25.37%`** | **`100.0000%`** | `0` | `0` | `4.883e-4` |
| `2560x1440` M1 (`NR=0`) | `live_f32` | `0.1742` | `0.1392` | **`-20.06%`** | **`100.0000%`** | `0` | `0` | `1.221e-4` |
| `1920x1080` HiFi (`NR=1`) | `live_f16` | `0.1604` | `0.1240` | **`-22.71%`** | **`100.0000%`** | `0` | `0` | `4.883e-4` |
| `1920x1080` HiFi (`NR=1`) | `live_f32` | `0.2231` | `0.1780` | **`-20.21%`** | **`100.0000%`** | `0` | `0` | `0` |
| `1920x1080` M1 (`NR=0`) | `live_f16` | `0.1192` | `0.0855` | **`-28.29%`** | **`100.0000%`** | `0` | `0` | `4.883e-4` |
| `1920x1080` M1 (`NR=0`) | `live_f32` | `0.1061` | `0.0939` | **`-11.52%`** | **`100.0000%`** | `0` | `0` | `1.221e-4` |

**B. Dense full-screen 64-decal ablation (`R2`, `2560x1440`, `3,686,400` lit px):**

| Stage | HiFi (`NR=1`) | M1 (`NR=0`) | `<= 1e-3` Parity | NaNs | `maxAbs` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `WM_C1_nodiscard` | `-32.43%` (`0.7906 -> 0.5379 ms`) | `-42.82%` (`0.7592 -> 0.4587 ms`) | `100.0000%` | `0` | `2.44e-4` |
| `WM_C2_noamb` (`+ WM_HAS_AMBIENT=0`) | `-35.14%` (`0.5606 -> 0.3625 ms`) | `-44.04%` (`0.7158 -> 0.4089 ms`) | `100.0000%` | `0` | `2.44e-4` |
| `WM_C3_f16light` (`+ wmf16` lighting) | **`-37.10%`** (`0.5581 -> 0.3472 ms`) | **`-45.35%`** (`0.7168 -> 0.3891 ms`) | **`100.0000%`** | `0` | `9.77e-4` |
| `WM_X_noop` (fragment floor ceiling) | `-84.2%` (`0.595 -> 0.092 ms`) | `-87.9%` (`0.699 -> 0.084 ms`) | — | — | — |

---

### 2. `BuildingPass` & `FaunaPass` — **PARETO-OPTIMAL (`< 5%` on Metal 3 ABBA; left untouched with `0` churn)**

- **`BuildingPass` (`vis=1024`, `5` draws, `lit=587k/330k` px):**
  - Fragment `noop` X-ray ceiling: `-21.1%` at `1440p` (`0.1137 -> 0.0881 ms`), `-19.3%` at `1080p` (`0.0655 -> 0.0531 ms`).
  - Best candidate (`B_v2_f16`: compact `vec4` `VOut` + `exp2(log2(...))` + `f16` shading): **`-3.13%`** at `1440p` (`0.0913 -> 0.0906 ms`, `100% <= 1e-3`, `maxAbs=9.77e-4`) and **`-4.04%`** at `1080p` (`0.0635 -> 0.0609 ms`, `100% <= 1e-3`). Below the `>= 5%` keep threshold -> left untouched.
- **`FaunaPass` (`vis=517`, `5` draws, `lit=14.2k/8.0k` px):**
  - Fragment `noop` X-ray ceiling: `-9.68%` at `1440p` (`0.1229 -> 0.1115 ms`), `-11.15%` at `1080p` (`0.1022 -> 0.0846 ms`) — ~90% of pass time is vertex/raster floor.
  - Per-plan specialization candidate (`F_v1_perplan`: `FAUNA_PLAN` 0..4 + `FAUNA_HAS_AMBIENT=0`): **`+2.47%`** at `1440p` (`0.1168 -> 0.1196 ms`) and **`+2.71%`** at `1080p` (`0.0924 -> 0.0948 ms`) due to 5 pipeline binds per frame -> left untouched.

## Verification

- `biome check packages/render/src/world-markings`: clean (`11` files, `0` fixes).
- `@arcward/render tsc --noEmit`: `0` errors.
- `@arcward/render vitest run --project node src/world-markings/ src/building/ src/fauna/`: `7/7` files, `42/42` tests PASS.
- `CI=1 @arcward/render vitest run --project chromium-isolated src/world-markings/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (real Apple Metal 3): `2/2` files, `3/3` tests PASS (`3.12s`, `adapter=hardware ts=true`).
- `node tools/check/src/cli.ts` & `@arcward/web build`: verified after rebasing onto latest `origin/main`.
