# 2026-12-08 — render-water (`#323`)

- **Agent:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/render-water-323` (off verified-green `513120f`, consuming `@arcward/core` and `@arcward/content` directly; temporary `reflection-shim.wgsl` deleted once `#152` + `#160` merge)
- **PR:** `#404` (draft until `#152` `render-hifi-integration` PR `#368` and `#160` `render-reflections` PR `#362` land on `main`)
- **Spec:** `docs/tasks/render-water.md` (`docs/design/35-water.md`, `34-rendering-pipeline.md`, `33-visual-target.md`)

## What changed (14 files + this log, strictly inside `owns`)

- `packages/render/src/water/math.ts` + `math.test.ts` (8 unit tests): pure deterministic TS mirrors of two-phase zero-pop triangular `flowPhase` / `sampleTwoPhaseFlow`, Beer–Lambert `beerLambertTransmittance` / `absorbWaterRadiance`, Schlick `waterFresnel` (`F0 = 0.02`), 5-octave `evaluateGerstner` scaled by `look.waveScale` and `waveKindScale` (`2` waves `laptop`, `5` waves `hero`), `computeFoamFactor` (shallow shore, flow speed, steep slope drop, wave crests), float16-safe `encodeCoarseWaterDepth` / `decodeCoarseWaterDepth` (`log2(1 + distM)`, bounded `< 64` even at `1.53e11 m` great-ring scale per `#349`), and `packWaterLook` verified across all 8 shipped `@arcward/content` water looks.
- `packages/render/src/water/tiles.ts` + `tiles.test.ts` (2 unit tests): `packWaterTileData(tile)` skips completely dry tiles (`null` — zero GPU upload or draw), preserves wet shared border samples bit-for-bit across adjacent tiles, extrapolates a dry 1-ring shoreline apron from 8-connected wet neighbors with `coverage = 0` so banks tuck cleanly beneath terrain with zero `NaN` cracks, encodes normalized surface slope steepness (`MAX_FOAM_SLOPE = 0.35`) for rapids/drop whitewater foam, and stores layers in LRU `GpuWaterTileCache` (`rgba32float` `(surfaceM, bedM, flowS, flowU)` + `rgba8unorm` `(coverage, kindId/255, slopeNorm, interiorWeight)`) with zero-allocation CPU `sampleSubmersionDepth(...)`.
- `packages/render/src/water/water.wgsl` + temporary `reflection-shim.wgsl` (matching `reflections/reflection-at.wgsl` from `#152`/`#160` verbatim; swap import and delete once both merge):
  - `vs`: reuses terrain's shared `65x65` indexed grid mesh with cancellation-free inner-cylinder curvature placement, floating-origin-exact periodic `4096 m` `worldCoord`, shore-damped Gerstner displacement (`2` laptop / `5` hero), and behind-camera collapse for interior dry quads.
  - `fsPrepass` (`prepassKind = 'waterSurface'`): writes `(log2(1 + distM), octEncode(N), (kind + 0.5) / 16.0)` into `waterSurface` (`rgba16float`) using read-only reversed-Z depth test (`'greater'`).
  - `fs`: `hero` runs two-phase flow-mapped capillary ripples with smooth $C^2$ value-noise phase jitter, `sceneCopy` refraction with grazing-clamped Beer–Lambert absorption, animated shoreline/rapids/drop/crest foam, `reflectionAt(uv, R, roughness)` (SSR + sky-and-arch probe), GGX direct star glint, depth-weighted `WaterLook.emissiveRGB`, and smooth far fade (`3200..4800 m`); `laptop` runs single-phase flow, tinted depth fade without `sceneCopy` refraction distortion, and `sampleReflectionProbe(R, roughness)`.
- `packages/render/src/water/pass.ts`: `WaterPass` (`order = PASS_ORDER.water = 280`, `flag = 'render-water'`, `prepassKind = 'waterSurface'`), includes fullscreen Beer–Lambert underwater tint + exponential fog overlay whenever camera lies below the resident water surface (or explicit override). Reuses all GPU descriptors and typed arrays for allocation-free steady-state encoding.
- `packages/render/src/water/synthetic.ts`: deterministic carved-bed synthetic generators for `river-bend`, `mirror-lake`, `stormy-sea`, and `glow-marsh`, plus a procedural 5-mip `128×128` octahedral sky-and-arch fallback probe.
- `packages/render/src/water/pass.browser.test.ts`: WebGPU integration tests covering flag gating, `PASS_ORDER.water = 280`, `prepassKind = 'waterSurface'`, prepass execution, hero/laptop rendering diff over carved riverbed, underwater fog tinting, and glowing `WaterLook` swap.
- `packages/render/workbench/water.html` + `packages/render/src/water/workbench.ts`: standalone interactive workbench with all 4 scenarios, all shipped `@arcward/content` water looks, laptop/hero tier switch, wind slider, underwater toggle, walk loop, and inline `sceneCopy` bridge.
- `tools/bench/scenes/river-noon.ts`, `tools/bench/scenes/stormy-sea.ts`, and `tools/bench/gpu-checks/render-water.ts`.

## Verification

### CPU checks (passed)
- `biome check` (12 TS/HTML files): PASS (`0` errors, `0` warnings).
- `tsc --noEmit` (`@arcward/render`, `@arcward/tool-bench`): PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`). Caught and renamed reserved WGSL identifier `meta` → `surfaceInfo` in `water.wgsl`.
- `pnpm --filter @arcward/render exec vitest run --project node src/water/`: `2/2` files, `10/10` tests PASS (`237 ms`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts`: `1/1` file, `3/3` tests PASS (`142 ms`).

### GPU checks
- Queued in the Mac GPU queue for silent headless Apple Metal 3 `src/water/pass.browser.test.ts` + `node tools/bench/gpu-checks/render-water.ts --headless` + visual screenshot inspection.
