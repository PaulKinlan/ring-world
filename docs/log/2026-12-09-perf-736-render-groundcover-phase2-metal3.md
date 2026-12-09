# GroundCoverPass Phase 2 Apple Metal 3 Optimization (`#736`, `#2280`)

**Tool & model:** `[antigravity hydrogen-l-tf-high]`  
**Branch:** `antigravity/perf-736-render-groundcover-phase2-metal3`  
**Scope:** `packages/render/src/groundcover/{groundcover.wgsl,pass.ts,pass.test.ts}` + `docs/log/2026-12-09-perf-736-render-groundcover-phase2-metal3.md`

## What I Did

Profiled `GroundCoverPass` (`scatter.wgsl`, `groundcover.wgsl`, `rock.wgsl`, `pass.ts`) on real headless Chrome Apple Metal 3 (`1920x1080` and `2560x1440`, `bare /` horizon and `into-ground` `-0.65` pitch) using interleaved ABBA timestamp queries (`verify-final.mjs`, 24 warmup draws + 20 interleaved forward/reverse rounds) and pixel-by-pixel parity checks across `rgba16float` scene color (with `AmbientPass` GTAO reading `normalRoughness`), `rgba8unorm` `normalRoughness`, and `rg16float` `motion`.

### Profiling Findings (Apple Metal 3 @ `2560x1440` `high`, `6,009` clumps / `292` rocks)
- **Rocks vs grass:** Suppressing rocks changed prepass by only `0.0067 ms` (`0.1979 -> 0.1912 ms`) and color by ~`0 ms`.
- **Fragment ALU vs Prepass/Vertex (`x_no_col_fs` vs `x_no_pre_fs`):** Replacing `fs` (`groundcover.wgsl` + `@gc-foliage`) with a passthrough changed `color` by only `-0.0048 ms` (`0.2430 -> 0.2382 ms`), whereas simplifying `fsPrepass` + `PrepassVOut` cut both `prepass` (`-28%`) and overlapped `color` (`-16%`), making `Prepass` fragment/varying work and shared `vs` / `vsPrepass` curvature/trig math the main bit-exact targets.
- **Keep-parity constraint:** Evaluating `windAt` per clump in `f16` or separate compute caused `4,844` `gt1e3` pixel diffs (`maxAbs = 1.18457`), moving `nDotV < 0` normal flips into `vsPrepass` caused `358` `gt1e2` `AmbientPass`+color diffs (`maxAbs = 0.099121`), front-to-back distance sorting regressed `+8.7%` by breaking `8x8` spatial clump locality, and shrinking `VOut.shading` `vec4 -> vec3` or hoisting `brightTrim` into `vs` regressed `+2.2%..+6.4%` — all rejected.

### Landed Bit-Exact / `< 1e-7` Optimizations
1. **Branchless `sincSafe` polynomial (`packages/render/src/groundcover/groundcover.wgsl`):** All groundcover clumps lie within `maxRangeM <= 95 m` on `R >= 1000 m` (`|theta| < 0.1 < 0.2`), so the 4th-order Taylor polynomial `1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0))` matches `sin(x)/x` to `< 1e-7` without a branch or trig instruction in `vs` and `vsPrepass`.
2. **Pre-computed `invR` & simplified `ao` (`groundcover.wgsl`, `pass.ts` `vsPrepass`):** Replaced `dsCam / R` and `wpH / R` with `invR = 1.0 / max(1000.0, frame.ring.x)` multiplies, and simplified `ao` to `mix(0.55, 1.12, sqrt(lv)) * (0.92 + 0.08 * fade)`.
3. **Pre-folded `prevUvW` & deferred `fsPrepass` normal fast-path (`packages/render/src/groundcover/pass.ts`):**
   - Shrunk `PrepassVOut` `@location(2)` from `prevClip: vec4<f32>` to `prevUvW: vec3<f32>` by folding `0.5 ± jitter * 0.5` bias in `vsPrepass`, leaving `fsPrepass` with a single `in.prevUvW.xy / in.prevUvW.z` subtract from `in.pos.xy * frame.internalSize.zw`.
   - Deferred `inverseSqrt` normalization in `fsPrepass` into the back-facing `nDotV < 0.0` branch (since `worldN` is unit at all vertices and octahedral projection `N.xy / (|N.x| + |N.y| + N.z)` is scale-invariant), removed the redundant third `N` normalization, and computed `octP` directly with `N.z >= 0.28` avoiding the `octEncode` `n.z < 0` branch.
4. **Tests (`packages/render/src/groundcover/pass.test.ts`):** Added unit assertions pinning the `< 1e-7` `sincSafe` Taylor accuracy, `invR`, `ao`, `prevUvW: vec3<f32>`, and inline `octP` fast-path alongside all `@gc-foliage` anchor contracts.

## Measurements (Real Apple Metal 3)

### Interleaved ABBA (`origin/main` vs `HEAD`, `verify-final.mjs`)
| Scene | `v0_main` (ms) | `v0_dup` (ms) | `v_head` (ms) | `self_pct` | `head_pct` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `1440p_walk` | `0.5354` (`0.2407+0.2947`) | `0.5086` (`0.2373+0.2713`) | `0.4928` (`0.2300+0.2628`) | `-5.01%` | `-7.96%` (`-3.11%` vs `v0_dup`) |
| `1440p_static` | `0.4340` (`0.1985+0.2355`) | `0.4351` (`0.1991+0.2360`) | `0.4238` (`0.1930+0.2308`) | `+0.25%` | `-2.35%` |
| `1080p_walk` | `0.2959` (`0.1487+0.1472`) | `0.2932` (`0.1496+0.1436`) | `0.2855` (`0.1440+0.1415`) | `-0.91%` | `-3.51%` (`-2.63%` vs `v0_dup`) |
| `1440p_into_ground` | `0.2649` (`0.1122+0.1527`) | `0.2654` (`0.1124+0.1530`) | `0.2621` (`0.1099+0.1522`) | `+0.19%` | `-1.06%` |

- **E2E Multi-Target Parity (`1440p_walk` with `AmbientPass` + `GroundCoverPass`):**
  - `color` (`rgba16float`): `bitDiffs = 0`, `maxAbs = 0`, `gt1e3 = 0`
  - `normalRoughness` (`rgba8unorm`): `diffs = 0`, `maxLsb = 0`
  - `motion` (`rg16float`): `maxAbs = 0`, `gt1e3 = 0`

### Full Renderer Check (`node tools/bench/gpu-checks/render-ground-cover.ts --headless --seconds=4 --no-shots --no-video`)
- Adapter: `apple metal-3` (`159.0.8154.6`, Timestamps: `true`, Errors: `0`)
- `gpu.groundcover (low, 30m @ 1920x1080)`: `p50 = 0.598 ms`, `p95 = 0.708 ms`, `max = 0.791 ms` (PASS)
- `gpu.groundcover (high, 60m @ 1920x1080)`: `p50 = 0.910 ms`, `p95 = 1.172 ms`, `max = 1.347 ms`
- `gpu.groundcover (low, 30m @ 1280x720)`: `p50 = 0.211 ms`, `p95 = 0.445 ms`, `max = 0.547 ms` (`<= 1.00 ms` budget: PASS)
- `gpu.groundcover (high, 60m @ 1280x720)`: `p50 = 0.439 ms`, `p95 = 0.736 ms`, `max = 0.949 ms`
- `Speed > 50 m/s cutoff`: PASS (`speed = 75.4 m/s`, `cells = 0`)

## Checks
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/groundcover/`: `4/4` files, `25/25` tests PASS
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/groundcover/pass.browser.test.ts`: `1/1` file, `9/9` tests PASS on Apple Metal 3 (`2.64 s`)
- `npx biome check packages/render/src/groundcover/`: PASS (`13` files)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS (`4.68 s`)
