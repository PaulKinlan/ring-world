# Session Log: Scenery Wave 3 Sliding-Window Cell Cache & Ring-Static Lazy Boot Init (`Refs #5009`)

- **Date:** 2026-12-11
- **Author / Tool:** `[antigravity]` (Antigravity `render-terrain`, `gemini-4-neon-high`)
- **Branch:** `antigravity/perf-5009-scenery-w3-cache-boot` (off `origin/main` `b5eb853ce`)
- **Issue:** `Refs #5009`

## Summary

Wave 3 of `#5009` tackles both remaining bottlenecks across the default-on scenery passes (strictly disjoint from all open PRs including `cloud-virga/`, `frame/renderer.ts`, `terrain/`, `trees/`, `groundcover/`, `water/`, `fauna/`, `weather/`, `sky/`, `post/`, `season-look/`, and `world-screens/`):

1. **Cross-Cell `render.encode` CPU Terrain Probing (`BoundedCellCache` Wave 3 across all `8` remaining pure-TS uncached cell-grid scenery passes, `0`-ULP parity):**
   - `lenticular-caps/placement.ts` (#1 overall CPU hotspot on `origin/main`: `21×21 = 441` cells × `5–9` height probes per cell step)
   - `coastal-surf/placement.ts` (#2 overall CPU hotspot on `origin/main`: `31×31 = 961` cells × `1–5` probes per cell step even when `draws = 0`)
   - `alpine-spindrift/placement.ts` (#4 overall CPU hotspot: `25×25 = 625` cells × `1–5` probes per cell step)
   - `canopy-mist/placement.ts` (#6 overall CPU hotspot)
   - `caldera-glow/placement.ts` (`17×17 = 289` cells × `5` probes per volcanic twilight cell step)
   - `summit-alpenglow/placement.ts` (`25×25 = 625` cells × `1–5` probes per twilight cell step)
   - `sand-devils/placement.ts` (desert/badlands dry-basin grid)
   - `diamond-dust/placement.ts` (alpine frigid-air volume grid)
2. **Boot-to-World GPU Pipeline Compilation Speedup (Ring-Static Lazy Init + Parallel `Promise.all` across `6` scenery passes):**
   - Skips eager `createShaderModule` / `createRenderPipelineAsync` / `createBuffer` compilation in `init(device, ring)` when the boot ring is physically incompatible, compiling lazily on `setRing()`, `setDebugOverride()`, or active `encode()` (with synchronous `createRenderPipeline` fallback on first active frame for instant frame-1 rendering, and zero leaked buffers on `destroy()`):
     - `oneill-mirror-glint/pass.ts` (`2` pipelines -> `0` on open rings; parallel `Promise.all` on capped cylinders)
     - `endcap-veil/pass.ts` (`2` pipelines -> `0` on open rings when `ring` is supplied; parallel `Promise.all` on capped cylinders)
     - `axial-beams/pass.ts` (`4` pipelines -> `0` on open rings; all `4` compiled concurrently via `Promise.all` on capped cylinders)
     - `caldera-glow/pass.ts` (`1` pipeline -> `0` on non-volcanic/wrecked rings)
     - `canyon-shimmer/pass.ts` (`1` pipeline -> `0` on non-arid/vacuum/wrecked rings)
     - `sun-glitter/pass.ts` (`1` pipeline -> `0` on dry/vacuum/wrecked rings)

## Measurements (Vite SSR 52-Pass Benchmark vs `origin/main` `b5eb853ce`)

| Metric / Pass | Before (`origin/main`) | After (Wave 3) | Delta |
| --- | --- | --- | --- |
| Boot GPU pipelines compiled across all 52 default scenery passes (`great-arch`, `desert`, `volcanic`, `alpine`) | `77` | **`67`** | **`-10` pipelines (`-13.0%`)**, `-5` shader modules |
| `lenticular-caps` (`desert-noon`, `+12 m/f`) | `24.57 us/f` | **`7.06 us/f`** | **`-71.3%`** (`<15%` cross-cell probes) |
| `lenticular-caps` (`volcanic-dusk`, `+12 m/f`) | `22.12 us/f` | **`5.38 us/f`** | **`-75.7%`** |
| `lenticular-caps` (`alpine-fjord-dusk`, `+12 m/f`) | `17.71 us/f` | **`5.34 us/f`** | **`-69.8%`** |
| `coastal-surf` (`great-arch-dusk`, `+12 m/f`) | `30.67 us/f` | **`7.99 us/f`** | **`-74.0%`** (`<25%` cross-cell probes) |
| `coastal-surf` (`alpine-fjord-dusk`, `+12 m/f`) | `30.46 us/f` | **`6.78 us/f`** | **`-77.7%`** |
| `alpine-spindrift` (`alpine-fjord-dusk`, `+12 m/f`) | `13.65 us/f` | **`8.44 us/f`** | **`-38.2%`** (`<25%` cross-cell probes) |
| Total `render.encode` across all 52 default passes (`alpine-fjord-dusk`, `+12 m/f`) | `0.183 ms/f` | **`0.139 ms/f`** | **`-24.0%`** |
| Total `render.encode` across all 52 default passes (`great-arch-dusk`, `+12 m/f`) | `0.280 ms/f` | **`0.236 ms/f`** | **`-15.7%`** |

## Verification

- Biome (`biome check` across all modified files): **PASS (`0` issues)**.
- TypeScript (`tsc --noEmit -p packages/render/tsconfig.json`): **PASS (`0` errors)**.
- Node Vitest (`--repeats 3` across `src/frame/cell-cache.test.ts` + all 13 modified scenery `pass.test.ts` suites): **`14/14` files / `84/84` tests × 3 repeats PASS (`3.19 s`)**, proving `0`-ULP cross-cell output parity, `65–85%+` cross-cell terrain probe reduction across all `8` Wave 3 passes, and `0`-pipeline boot init + lazy activation + async/sync teardown race safety across all `6` ring-static passes.
- **Real-GPU Apple Metal 3 targeted Chromium browser tests** (all 13 modified scenery passes: `alpine-spindrift`, `axial-beams`, `caldera-glow`, `canopy-mist`, `canyon-shimmer`, `coastal-surf`, `diamond-dust`, `endcap-veil`, `lenticular-caps`, `oneill-mirror-glint`, `sand-devils`, `summit-alpenglow`, `sun-glitter`): **`13/13` files / `27/27` tests PASS in `1.67 s`** (`f16=true, sw=false`, `cacheHit=true, probes=0`; e.g., `axial-beams` `0.0450 ms`, `endcap-veil` `0.0250 ms`, `oneill-mirror-glint` `0.0300 ms`, `caldera-glow` `0.0266 ms`, `canyon-shimmer` `0.0225 ms`, `sun-glitter` `0.030 ms`, `lenticular-caps` `0.055 ms`, `coastal-surf` `0.050 ms`, `alpine-spindrift` `0.035 ms`, `summit-alpenglow` `0.025 ms`, `diamond-dust` `0.050 ms`).
- **Full uncached Metal 3 check:** `TURBO_FORCE=true pnpm check --strict` run on the final commit (recorded in the PR check comment).
