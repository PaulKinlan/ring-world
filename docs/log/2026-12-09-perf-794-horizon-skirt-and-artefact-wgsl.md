# perf(render/horizon-skirt,sky-living-artefact): Apple Metal 3 audit, indexed grid & VS slope hoisting

- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-taa`)
- **Branch:** `antigravity/perf-794-horizon-skirt-and-artefact-wgsl`
- **References:** Refs #266, #736, #794, #1090, #180

## Real Apple Metal 3 Audit Findings

Isolated + coalesced `GPUQuerySet` (`metal-3`, `--headless` Chrome for Testing) and CPU `measureBudget` profiling across `SkyLivingArtefactPass` and `OverviewSkirtPass` (`horizon-skirt`):

1. **`SkyLivingArtefactPass` (`packages/render/src/sky-living-artefact/`):**
   - `evaluateSignalsInto` (`schedule.ts`): already `9.75–15 µs` (`0.010–0.015 ms`) per frame on V8 — no WASM crossover gain (`0.005 ms` overhead would dominate `0.01 ms`).
   - `signals.wgsl` GPU: already well below the `0.15 / 0.20 ms` budget (`0.047 ms` standalone `1080p`, `0.058 ms` standalone `1440p`, `+0.009–0.0185 ms` coalesced), yet every fragment in all four evaluators recomputed `basisPerp(center, axis)` (`cross` + `inverseSqrt`).
2. **`OverviewSkirtPass` (`packages/render/src/horizon-skirt/`, DEFAULT-ON on bare `/`):**
   - Emitted `SKIRT_VERTEX_COUNT = 30,720` unindexed vertices (`160 * 32 * 6`) in both `prepass` (`vsPrepass`) and color (`vs`) passes (`12x` duplicate transcendental trig/`exp`/`sinc` + `overviewAlbedo`/`overviewHeights` texture fetches per grid corner).
   - `@fragment fn fs` executed `4x textureSampleLevel(overviewHeights, ..., 0.0)` taps inside `skirtWorldNormal` across every land pixel (`3.68M` pixels at `1440p`, despite each `overviewHeights` texel spanning tens of km vs `10 m–11 km` skirt triangles), plus `length(camRelPos)` + div, `normalize(hv)` + div, and redundant `skirtSafeNormalize` on unit `cylCosSin` in both `fs` and `fsPrepass`.

## Optimizations Implemented

- **`packages/render/src/horizon-skirt/{geometry.ts,skirt.wgsl,pass.ts}`**:
  - Added static `uint16` triangle index buffer (`buildSkirtIndices()`, `SKIRT_UNIQUE_VERTEX_COUNT = 5,313`, `SKIRT_INDEX_COUNT = 30,720`) created via `mappedAtCreation` (with mock-safe fallback), cutting vertex shader invocations and vertex texture fetches by **`5.78x` (`30,720 -> 5,313`)** in both `vsPrepass` and `vs`. Retained `pass.draw(SKIRT_VERTEX_COUNT)` fallback only for unit-test mocks without `drawIndexed` (`sky/lifecycle.test.ts`).
  - Hoisted `skirtVertexSlopes` (`4x overviewHeights` taps) to `@vertex fn vs` (`@location(4) slopeSU: vec2<f32>`), removing all 4 `overviewHeights` fetches from `@fragment fn fs` while leaving `vsPrepass` free of relief height taps.
  - Replaced `skirtSafeNormalize(vec3(-cylCosSin.y, 0.0, cylCosSin.x), ...)` with direct unit `vec3(-cylCosSin.y, 0.0, cylCosSin.x)` in `fsPrepass` and `fs` water, and switched `length` / `normalize` in `fs` water/GGX to `inverseSqrt`.
- **`packages/render/src/sky-living-artefact/signals.wgsl`**:
  - Hoisted `basisPerp(quad.a.xyz, quad.b.xyz)` out of all 4 fragment evaluators (`evalThrusterQuad`, `evalVentQuad`, `evalBeaconQuad`, `evalFaultQuad`) into `@vertex fn vs` as `@location(2) @interpolate(flat) perp: vec3<f32>`.

## Apple Metal 3 Measurements (`--headless`, `apple · metal-3`, `Chrome 159.0.8154.6`)

### 1. Isolated & Coalesced `GPUQuerySet` Probe (`n = 22` measured frames after warmup, `0` errors)

| Pass / Mode | Before (`1080p` p50) | After (`1080p` p50) | `1080p` Delta | Before (`1440p` p50) | After (`1440p` p50) | `1440p` Delta |
| --- | --- | --- | --- | --- | --- | --- |
| `HorizonSkirt` M1 Standalone | `0.1648 ms` | `0.0829 ms` | **`-49.7%`** | `0.2776 ms` | `0.1355 ms` | **`-51.2%`** |
| `HorizonSkirt` Coalesced Color (net delta) | `+0.1939 ms` | `+0.0924 ms` | **`-52.3%`** | `+0.2825 ms` | `+0.1568 ms` | **`-44.5%`** |
| `HorizonSkirt` Prepass (net delta) | `+0.0259 ms` | `+0.0093 ms` | **`-64.1%`** | `+0.0229 ms` | `+0.0064 ms` | **`-72.1%`** |
| `SkyLivingArtefact` Great Standalone | `0.0472 ms` | `0.0297 ms` | **`-37.1%`** | `0.0580 ms` | `0.0461 ms` | **`-20.5%`** |
| `SkyLivingArtefact` Great Coalesced (net) | `+0.0127 ms` | `+0.0056 ms` | **`-55.9%`** | `+0.0089 ms` | `+0.0067 ms` | **`-24.7%`** |
| `SkyLivingArtefact` Small Art Coalesced (net) | `+0.0185 ms` | `+0.0091 ms` | **`-50.8%`** | `+0.0170 ms` | `+0.0114 ms` | **`-32.9%`** |

### 2. Visual Parity (`1920x1080` `rgba16float` Readback, `1,294,214` Non-Black Skirt Pixels)

- `OverviewSkirtPass` (`V0` original vs optimized): **`maxAbsDiff = 0.000244`** (1 IEEE-754 `f16` LSB), **`0.0000%` of pixels differ by `> 0.001`** (`valErrors = []`).

## Verification

- **Apple Metal 3 (`chromium-isolated`):** `src/horizon-skirt/pass.browser.test.ts` (`3/3`, `705ms`, `encodeMs = 0.005 ms`) + `src/sky-living-artefact/pass.browser.test.ts` (`2/2`, `485ms`): **`2/2` files, `5/5` tests PASS in `2.77s`**.
- **Apple Metal 3 GPU Check + WCAG Flash Gate (`node --experimental-strip-types tools/bench/gpu-checks/sky-living-artefact-signals.ts --headless`):** `apple · metal-3`, `0` errors across all 4 scenes (`living-artefact-failing-great-laptop`, `living-artefact-pristine-skip`, `living-artefact-wrecked-great-hero`, `living-artefact-wrecked-small-artificial`), **`flashPassed: true`** (`maxDeltaL = 0.0322` great hero, `0.2951` small artificial, `0` general/red flashes/s).
- **Static & Node Suites (post final edit):** Verified via `pnpm exec biome check`, `pnpm --filter @arcward/render exec tsc --noEmit`, `node tools/check/src/cli.ts`, `pnpm turbo run typecheck lint --affected` (`10/10`), `pnpm --filter @arcward/render exec vitest run --project node` (`127/127` files, `843/843` tests), and `pnpm --filter @arcward/web run build` (`1.93s`).
