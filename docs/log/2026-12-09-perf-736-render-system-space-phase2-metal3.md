# 2026-12-09 — `perf-736-render-system-space-phase2-metal3`

**Author:** `[antigravity hydrogen-l-tf-high]` (`render-taa` swarm worker)
**Refs:** `#736`, `#2280`
**Branch:** `antigravity/perf-736-render-system-space-phase2-metal3` (from `origin/main` `7805f9a6`)

## What was profiled and changed

Profiled `SystemSpacePass` (`packages/render/src/system-space/{pass.ts,system-space.wgsl}`) on real Apple Metal 3 (`2560x1440` and `1920x1080`, `rgba16float`) across 3 standalone Metal 3 ABBA rounds and `src/system-space/pass.browser.test.ts`:

1. **`system-space.wgsl` algebraic trims & unrolling:**
   - Replaced `safeNormalize3(ro + rd * t, -rd)` + `dot(hitN, -rd)` star limb calculation with the exact sphere algebraic identity `mu = clamp(sqrtD / max(starR, 1e-6), 0.0, 1.0)`.
   - Unrolled front-to-back cylinder compositing (`tM0 -> tS0 -> tS1 -> tM1`), removing `array<f32, 4>` local indexing.
   - Unrolled `sys.gatePos[0..3]` and `sys.arcPts[0..3]` glow accumulation with pre-multiplied constant tints and branchless `max(0.0, 1.0 - (dot(diff, diff) * sharp) / projSq)` in `rayPointGlow` (preserving the `proj <= 0.01` zero-divide guard).
   - Moved `let sub = fract(g) - 0.5;` inside `if (rnd > 0.968)` in `starfieldColor` so `~96.8%` of sky pixels skip it.
   - Added 5 pipeline `override` specialization constants (`SS_HAS_SHADOWS`, `SS_HAS_BREACHES`, `SS_HAS_GATES`, `SS_HAS_ARC`, `SS_OPAQUE_ALPHA`) enabling compile-time dead-code elimination and opaque blend skip when `blendAlpha >= 0.9999`.

2. **`pass.ts` 64-slot async specialization + conservative frustum cone culling (`0` steady-state `encode()` allocations):**
   - `init()` compiles only the 2 generic fallback pipelines (`#pipelineColorOnly`, `#pipelineWithDepth`), preserving fast startup and existing mid-`init()` `#initToken` / `#destroyed` cancellation.
   - Preallocated `#specPipes` (`64` slots), `#specPending`, `#frustumNormals` (`Float32Array(12)`), and static blend/opaque target descriptors avoid all heap allocations in `encode()`.
   - `#anyConeInFrustum` tests enabled `gatePos` / `arcPts` against the 4 normalized inward pyramid planes with a conservative `0.06` rad margin (`> 2x` the glow cutoff `1/sqrt(1600) = 0.025` rad), allowing off-frustum beacon/arc loops to specialize cleanly to `SS_HAS_GATES=0` / `SS_HAS_ARC=0` (`-39%` to `-45%` on Metal 3).
   - Lazy `createRenderPipelineAsync` specialization checks `#initToken` and `#destroyed`, deduplicates in-flight compiles, resets `#specPending` on transient errors, and falls back to synchronous `createRenderPipeline` when `createRenderPipelineAsync` is unavailable.

3. **Ablations rejected on empirical Metal 3 evidence:**
   - **Extra flat varyings (`8` `vec4<f32>` cone vectors in `VsOut`):** regressed `1440p p50` by **`+17.6%`** (`0.3357 -> 0.3949 ms`) due to inter-stage register pressure; omitted.
   - **`shader-f16` on `starfieldColor`:** evaluated on Apple Metal 3 (`shader-f16` capable). Against pure `f32` `H2_branchless` (`1440p p50 = 0.3220 ms`, `0` `bitDiffs` vs specialized `f32`), `H3_f16` measured `1440p p50 = 0.3228 ms` (`+0.25%` slower) while introducing `84,127` `bitDiffs` in `rgba16float` starfield ULP rounding; omitted in favor of `f32`.

4. **`system-space.test.ts`:**
   - Updated shader structure assertions for the unrolled compositing / `override` / branchless `rayPointGlow` form while preserving all safety guard checks (`safeNormalize2`, `safeNormalize3`, `safeAtan2`, `clamp(sys.shadowRing.z, 0.04, 0.96)`, `max(sys.shadowRing.x, 1e-4)`, `pow(max(mu, 1e-6), 0.55)`, `aCylRaw > 1e-8`, `@interpolate(flat) roConsts`).
   - Added unit tests for async 64-slot specialization, frustum cone culling (`SS_HAS_GATES`/`SS_HAS_ARC` off when facing away, on when facing ring), compile deduplication, transient rejection retry, `destroy()` stale resolution cancellation, opaque vs alpha-blended targets, and sync `createRenderPipeline` fallback.

## Measurements (Apple Metal 3)

### Interleaved Metal 3 ABBA (`verify-system-space-final.mjs`, `24` quartets, `origin/main` vs `HEAD`)

| Resolution / Scenario | `MAIN` (`p10` / `p50`) | `HEAD` variant (`p10` / `p50`) | Delta (`p10` / `p50`) |
| --- | --- | --- | --- |
| `2560x1440` all features (`HEAD_spec_all`) | `0.3637` / `0.3984 ms` | `0.3171` / `0.3272 ms` | **`-12.8%` / `-17.9%`** |
| `2560x1440` culled beacons/arc (`HEAD_spec_culled_glow`) | `0.3637` / `0.3984 ms` | `0.2175` / `0.2194 ms` | **`-40.2%` / `-44.9%`** |
| `2560x1440` unspecialized (`HEAD_base`) | `0.3637` / `0.3984 ms` | `0.3222` / `0.4102 ms` | `-11.4%` `p10` |
| `1920x1080` all features (`HEAD_spec_all`) | `0.2090` / `0.2100 ms` | `0.1831` / `0.1844 ms` | **`-12.4%` / `-12.2%`** |
| `1920x1080` culled beacons/arc (`HEAD_spec_culled_glow`) | `0.2090` / `0.2100 ms` | `0.1265` / `0.1279 ms` | **`-39.5%` / `-39.1%`** |
| `2560x1440` pristine shadowless (`HEAD_spec_nosh`) | `0.3504` / `0.3517 ms` | `0.1827` / `0.1836 ms` | **`-47.9%` / `-47.8%`** |

### `rgba16float` Parity (`640x360`, `921,600` channels, `origin/main` vs `HEAD`)

- `HEAD_base_vs_MAIN`: `bitDiffs=9`, `gt1e3=9`, `maxAbs=0.00390625` (`1` fp16 ULP at star disc intensity `~4.4`).
- `HEAD_spec_all_vs_MAIN`: `bitDiffs=9`, `gt1e3=9`, `maxAbs=0.00390625`.
- `HEAD_culled_vs_MAIN`: `bitDiffs=9`, `gt1e3=9`, `maxAbs=0.00390625`.
- `HEAD_nosh_vs_MAIN`: `bitDiffs=189`, `gt1e3=9`, `maxAbs=0.00390625`.

### Real Browser Timestamp Benchmark (`chromium-isolated`, `src/system-space/pass.browser.test.ts`, `2/2` PASS)

- `laptop (1920x1080)` baseline -> `HEAD`: `p50=0.2274 ms` -> **`0.1727 ms`** (**`-24.1%`**), `p95=0.4340 ms` -> **`0.2626 ms`** (**`-39.5%`**) (`frames=24`).
- `hero (2560x1440)` baseline -> `HEAD`: `p50=0.3676 ms` -> **`0.2780 ms`** (**`-24.4%`**), `p95=0.8215 ms` -> **`0.5277 ms`** (**`-35.8%`**) (`frames=24`).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/system-space/pass.browser.test.ts`: `1/1` file (`2/2` tests) PASS (`474ms` test, `1.81s` total).
- `pnpm exec biome check --write packages/render/src/system-space docs/log/2026-12-09-perf-736-render-system-space-phase2-metal3.md`
- `pnpm --filter @arcward/render typecheck`
- `pnpm --filter @arcward/render exec vitest run --project node src/system-space/`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
