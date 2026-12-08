# 2026-12-08 — render-water (`#323`)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (continued from `[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/render-water-323` (merged `origin/main` post-`PR #362` `#160` + `PR #607` + `PR #658`, importing `REFLECTION_AT_WGSL` directly from `../reflections/pass.ts`)
- **PR:** `#404` (`Closes #323`, Ready for Review with `needs-gpu-check`)
- **Spec:** `docs/tasks/render-water.md` (`docs/design/35-water.md`, `34-rendering-pipeline.md`, `33-visual-target.md`)

## What changed (14 files + this log, strictly inside `owns`)

- `packages/render/src/water/math.ts` + `math.test.ts` (8 unit tests): pure deterministic TS mirrors of two-phase zero-pop triangular `flowPhase` / `sampleTwoPhaseFlow`, Beer–Lambert `beerLambertTransmittance` / `absorbWaterRadiance`, Schlick `waterFresnel` (`F0 = 0.02`), 5-octave `evaluateGerstner` scaled by `look.waveScale` and `waveKindScale` (`2` waves `laptop`, `5` waves `hero`), `computeFoamFactor` (shallow shore, flow speed, steep slope drop, wave crests), float16-safe `encodeCoarseWaterDepth` / `decodeCoarseWaterDepth` (`log2(1 + distM)`, bounded `< 64` even at `1.53e11 m` great-ring scale per `#349`), and `packWaterLook` verified across all 8 shipped `@arcward/content` water looks.
- `packages/render/src/water/tiles.ts` + `tiles.test.ts` (2 unit tests): `packWaterTileData(tile)` skips completely dry tiles (`null` — zero GPU upload or draw), preserves wet shared border samples bit-for-bit across adjacent tiles, extrapolates a dry 1-ring shoreline apron from 8-connected wet neighbors with `coverage = 0` so banks tuck cleanly beneath terrain with zero `NaN` cracks, encodes normalized surface slope steepness (`MAX_FOAM_SLOPE = 0.35`) for rapids/drop whitewater foam, and stores layers in LRU `GpuWaterTileCache` (`rgba32float` `(surfaceM, bedM, flowS, flowU)` + `rgba8unorm` `(coverage, kindId/255, slopeNorm, interiorWeight)`) with zero-allocation CPU `sampleSubmersionDepth(...)`.
- `packages/render/src/water/water.wgsl` (composed with live `REFLECTION_AT_WGSL` from `../reflections/pass.ts` once `#152` + `#160` landed):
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

### GPU checks — Apple Metal 3 (headless Chromium, standalone synthetic workbench, `0` errors)

- **Round 1 (`8aa4c54` → `00421a1`, `2026-12-08T14:36:18Z`):**
  - Caught WebGPU bind-group stage visibility validation error on init (`binding: 8` filtering sampler accessed in `vs` via `textureSampleLevel`). Switched `water.wgsl` `vs` to integer `textureLoad(waterMetaTex, vec2<i32>(gx, gy), layer, 0)` and added `select(frame.viewport.zw, frame.internalSize.zw, frame.internalSize.x > 0.5)` so standalone runs pre-`#152` read valid inverse viewport dimensions (`00421a1`).
  - `src/water/pass.browser.test.ts`: `2/2` PASS (`431 ms`).
  - Visual inspection of `water-stormy-sea-hero.png` caught a real bug outside `#323`'s `owns`: `packages/render/src/terrain/terrain.wgsl:75-133` unconditionally clamps `max(r, waterLevel)` (`0.0 m`), clipping Gerstner wave troughs below sea level with flat M1 green terrain patches. Filed unassigned **`#413`** (`found, bug, size-S`).
- **Round 2 (current commit, `2026-12-08T14:38:46Z`, after elevating synthetic `stormy-sea` to `surfaceM = 28.0` w/ `TODO(#413)`, enriching the fallback sky-and-arch probe contrast, submerging the `underwater=1` camera inside the `river-bend` channel, tilting daytime `sunDir` to `[0.76, 0.42, 0.49]`, switching hero phase jitter to scalar `valueNoiseW`, skipping capillary ripples past `420 m`, and tapering shoreline refraction):**
  - CPU checks: `biome check` PASS (`2/2`), `@arcward/render` `tsc --noEmit` PASS, `node tools/check/src/cli.ts` PASS, Node `src/water/` `2/2` (`10/10`, `215 ms`).
  - `src/water/pass.browser.test.ts`: `2/2` PASS (`308 ms`).
  - `node tools/bench/gpu-checks/render-water.ts --headless` (standalone synthetic workbench, inline `sceneCopy` + procedural probe; raw 60 Hz rAF timestamps include Apple Metal 3 DVFS alongside `gpu.terrain`):

| Scene | Tier | `gpu.water` (p50/p95) | `gpu.terrain` (p50/p95) | `frame.render` CPU | Wet tiles | Budget |
| --- | --- | --- | --- | --- | ---: | ---: |
| `river-bend` | laptop (`1920x1080`) | `1.432 / 1.502 ms` (`n=30`) | `0.983 / 0.992 ms` (`n=30`) | `0.532 / 0.595 ms` (`n=120`) | 9 | `0.60 ms` |
| `river-bend` | hero (`2560x1440`) | `3.162 / 4.276 ms` (`n=30`) | `2.141 / 3.326 ms` (`n=30`) | `0.790 / 0.913 ms` (`n=120`) | 9 | `1.50 ms` |
| `stormy-sea` | laptop (`1920x1080`) | `2.082 / 2.082 ms` (`n=30`) | `1.062 / 1.068 ms` (`n=30`) | `0.514 / 0.570 ms` (`n=120`) | 20 | `0.60 ms` |
| `stormy-sea` | hero (`2560x1440`) | `4.627 / 4.796 ms` (`n=30`) | `2.067 / 2.067 ms` (`n=30`) | `0.727 / 0.910 ms` (`n=120`) | 20 | `1.50 ms` |

  - **Screenshots visually inspected (5 hero PNGs):**
    - `water-river-bend-hero.png`: sunlit winding emerald-teal river, crisp shore foam, tapered edge refraction with zero dry-bank bleed.
    - `water-mirror-lake-hero.png`: smooth turquoise-to-sky Fresnel blend, bright GGX star glint, subtle capillary ripples, overhead curving ring arch reflection.
    - `water-stormy-sea-hero.png`: rolling 3D unclipped ocean swells fading into emerald shallows and beach foam (one small nearshore trough graze at `windGain = 1.55` around `depthM ~ 0.9 m`; note for the post-`#152` integration pass: clamp `disp.z >= -max(0.0, depthM - 0.06)`).
    - `water-glow-marsh-hero.png`: glowing bioluminescent teal-green marsh around dark silhouetted islets (M1 standalone `SkyPass` remains daytime because `frame.light[0].y == 0` falls back to its default light block).
    - `water-underwater-hero.png`: genuinely submerged river-channel perspective beneath the rippling surface overhead with depth-attenuated Beer–Lambert teal fog.
  - Note: integrated `river-noon` / `stormy-sea` GPU report (`docs/log/gpu/2026-12-08-render-water.md`), deletion of `reflection-shim.wgsl`, removal of the `TODO(#413)` offset once `#413` lands, and nearshore `disp.z` trough clamp will happen when merging `#152` + `#160`.

### Split `waterDepth` (`r32float`) + `waterSurface` (`rgba8unorm`) adaptation (`#349` / `PR #481`, merged `24a04a5`)

- Merged verified-green `main` ancestor **`24a04a5`** (`Main` run `48118896255` `success`, containing accepted `PR #481` / `Closes #349`).
- Updated [`packages/render/src/water/water.wgsl`](../../packages/render/src/water/water.wgsl): changed `fsPrepass` to output `struct WaterPrepassOut { @location(0) waterDepth: f32, @location(1) waterSurface: vec4<f32> }` emitting reversed-Z clip depth `in.pos.z` to `waterDepth` (`r32float`) and `(octEncode(detail.xyz), clamp(water.absorptionAndRoughness.w, 0.0, 1.0), (kindByte + 0.5) / 16.0)` to `waterSurface` (`rgba8unorm`); removed the now-unused WGSL `encodeCoarseWaterDepth` helper.
- Updated [`packages/render/src/water/pass.ts`](../../packages/render/src/water/pass.ts): updated the `water.prepass` render pipeline fragment targets to `[RENDER_TARGETS.waterDepth.format, RENDER_TARGETS.waterSurface.format]`.
- Updated [`packages/render/src/water/pass.browser.test.ts`](../../packages/render/src/water/pass.browser.test.ts): attached both `waterDepth` (`r32float`, colour 0) and `waterSurface` (`rgba8unorm`, colour 1) in `prepassHarness` and added GPU readback verifying `wetDepth > 250`, all wet depths in `(0, 1]`, and `wetSurf === wetDepth`.
- Verified (`0` errors, `0` warnings): `biome check packages/render/src/water/` (8 files), `@arcward/render tsc --noEmit`, `node tools/check/src/cli.ts`, Node Vitest `src/water/` **2/2 (11/11 PASS, `184 ms`)**, headless Apple Metal 3 `src/water/pass.browser.test.ts` **1/1 (2/2 PASS, `428 ms` / `1.97 s`)**.

### Post-`PR #362` (`#160` `render-reflections`) integration & Ready verification

- Merged `origin/main` (including `PR #362` `efbbe20` `#160` `render-reflections`, `PR #607` `#605+#609`, `PR #647` `#190`, `PR #658` `#252`) with **`0` conflicts**.
- Removed temporary `packages/render/src/water/reflection-shim.wgsl` (`git rm`) and imported live `REFLECTION_AT_WGSL` directly from `../reflections/pass.ts`.
- Upgraded [`packages/render/src/water/pass.ts`](../../packages/render/src/water/pass.ts): `WaterFrameContext extends HifiFrameContext`, zero-alloc `findReflectionsPass(ctx.passes)` auto-discovery (`reflectionView` & `probeView`), post-prepass `#refreshBindings` (`order 150 -> 270/275 -> 280`, syncing `paramsData[19]` `hasSceneCopy`), and a 2-slot bind-group cache eliminating steady-state `createBindGroup` churn when `ReflectionsPass` ping-pongs its temporal SSR `reflectionView`, plus full `destroy()` state reset.
- Added WebGPU ping-pong auto-discovery + `0`-bind-group-churn integration test and `mapState === 'mapped'` cleanup in [`packages/render/src/water/pass.browser.test.ts`](../../packages/render/src/water/pass.browser.test.ts).
- Final verification (`0` errors, `0` warnings):
  - `npx biome check packages/render/src/water/ tools/bench/gpu-checks/render-water.ts tools/bench/scenes/river-noon.ts tools/bench/scenes/stormy-sea.ts` (`11` files): **PASS**
  - `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/tool-bench exec tsc --noEmit`: **PASS**
  - `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
  - Node Vitest `packages/render/src/water/`: **2/2 files, 11/11 tests PASS (`178 ms`)**
  - Node Vitest `tools/bench/src/discover.test.ts`: **1/1 file, 4/4 tests PASS (`256 ms`)**
  - Headless Apple Metal 3 (`src/water/pass.browser.test.ts` + `src/frame/hifi.browser.test.ts`): **2/2 files, 7/7 tests PASS (`2.12 s`; `water` `3/3` `143 ms`, `hifi` `4/4` `426 ms`)**
  - Single-tenant GPU report + 5 visually inspected hero PNGs committed in `docs/log/gpu/2026-12-08-render-water.md` and `docs/log/gpu/2026-12-08-render-water/`.
