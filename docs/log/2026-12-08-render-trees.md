# 2026-12-08 — `render-trees` (`#85`)

- **Tool / model:** Antigravity (`gemini-pro-next` / `@render-trees`)
- **Branch:** `antigravity/render-trees-85` (branched from `68c4b3f`, merged `origin/main` `49cf21a`)
- **Task spec:** [docs/tasks/render-trees.md](../tasks/render-trees.md)
- **Issue / Draft PR:** `#85` / PR `#344` (`Refs #85`; held as draft until upstream `#82` PR `#305` and `#83` PR `#335` merge)

## What was built

Strictly inside the files owned by `docs/tasks/render-trees.md` (zero edits to `packages/core` or other passes):

- [`packages/render/src/trees/bands.ts`](../../packages/render/src/trees/bands.ts) (+ `bands.test.ts`, 7 tests):
  - High quality thresholds: Band 0 full mesh `0..120 m` (cross-fade `96..120 m`), Band 1 simplified mesh `96..500 m` (fade in `96..120 m`, fade out `400..500 m`), Band 2 impostor billboards `400..3000 m` (fade in `400..500 m`, rank-prefix thinning `100% -> 50%` over `800..1000 m`, `50% -> 20%` over `1440..1800 m`, horizon fade `2400..3000 m`).
  - `low` quality halves every distance (`60 / 250 / 500 / 900 / 1500 m`).
  - Cover-preserving scale ramps (`sqrt(1 + t)` -> `sqrt(2)` at 50% density; `sqrt(2 + 3 * t)` -> `sqrt(5)` at 20% density) keep expected projected cover equal to `1.0` continuously across every thinning transition.
- [`packages/render/src/trees/palette.ts`](../../packages/render/src/trees/palette.ts):
  - Packs linear RGB `barkColour` and `leafColours: [a, b]` from `@arcward/content`'s `plantSpecies()` into a 64-species uniform palette buffer (with deterministic fallback for out-of-range test species indices).
- [`packages/render/src/trees/residency.ts`](../../packages/render/src/trees/residency.ts) (+ `residency.test.ts`, 5 tests):
  - Level-2 (`PLANT_TILE_LEVEL = 2`, `256 m`) tile disc selection wrapping modulo `tilesAround(2, C)` with float64 `deltaAlong` offsets (safe across `ts = 0` and halfway around a `9.6e11 m` great ring), rim width bounds `[-W/2, +W/2]`, horizontal frustum wedge culling (with a `512 m` full-360° near safety ring), sorted nearest-first.
  - Fixed-capacity O(1) intrusive doubly-linked-list LRU pool (`PlantTilePool`: `192` slots on `low`, `512` on `high`) with same-frame pin protection.
  - `PlantResidency` submits `genPlants` jobs nearest-first over `JobPool<GenJob, GenResult>`, reprioritises as the camera moves, cancels jobs leaving the wanted set or switching rings, applies 2 s backoff on failures, and enforces `uploadBytesPerFrame` (`256 KiB` low, `512 KiB` high) via `UploadBudget`.
  - Compact 16-byte (`4 × u32`) GPU instance packing (`ds`, `du` as `u16` in `[0, 256]` ~3.9 mm step, exact `f32` `h`, `yaw` & `scale` as `u16`, `variantSlot` + 10-bit `tint` + 12-bit normalized rank in word 3).
- [`packages/render/src/trees/meshes.ts`](../../packages/render/src/trees/meshes.ts) (+ `meshes.test.ts`, 2 tests):
  - Lazy `genTreeMesh` request cache deduplicated per `(ringKey, species, variant)` backed by **one shared interleaved vertex buffer** (32 B/vert) and **one shared `uint32` index buffer**, growing cleanly via power-of-two `copyBufferToBuffer` and resetting on ring change.
- [`packages/render/src/trees/impostors.ts`](../../packages/render/src/trees/impostors.ts) + `impostor-bake.wgsl` (+ `impostors.test.ts`, 4 tests):
  - 8 azimuth views × 2 elevations (`10°` eye-level, `52°` elevated) × `128 px` tiles (`1024 × 256` per variant array layer, dynamically growing from 16 up to 64 layers): `rgba8unorm-srgb` albedo + coverage mask and `rgba8unorm` yaw-unrotated Z-up local normal + depth-in-alpha.
  - Right-handed orthographic framing sized to `hypot(radiusM, heightM * 0.5) * 1.04` so silhouettes never clip tile borders at either elevation; `ImpostorBakeQueue` amortizes baking across frames (default 4 views/frame) and resets on ring change.
- [`packages/render/src/trees/cull.wgsl`](../../packages/render/src/trees/cull.wgsl), [`trees.wgsl`](../../packages/render/src/trees/trees.wgsl), [`impostor-draw.wgsl`](../../packages/render/src/trees/impostor-draw.wgsl), [`lighting.ts`](../../packages/render/src/trees/lighting.ts):
  - Single compute pass (`csClear` -> `csCount` -> `csPrefixSum` -> `csScatter`) performing single-trig inner-cylinder placement (`CYLINDER_MATH_WGSL`), 5-plane frustum sphere culling, band + rank-prefix compaction, keeping `firstInstance = 0` for WebGPU core spec compatibility (no `indirect-first-instance` feature required) and staying at 6 storage buffers (<= 8 core limit).
  - Splits non-fading opaque Band 0/1 trees onto a discard-free `fsOpaque` PSO so TBDR hardware HSR & early-Z stay enabled, isolating `discard` to the narrow 20% complementary Interleaved Gradient Noise cross-fade bands (`fs`).
  - Orientation-preserving `det = +1` map from `TreeMesh` right-handed Y-up to ring tangent Z-up (`frontFace: 'cw'`, `cullMode: 'back'`), wind sway weighted strictly by `attrs.y` (base pinned at `0`) using periodic 4,096 m anchors stable across floating-origin rebases, depth written for atmospheric aerial haze and sky early-Z, and lighting matched to `terrain.wgsl` (including shadow-plate dimming via `frame.sunDir.w`).
  - Impostor billboard shader un-premultiplies linear border fetches against transparent background, uses half-texel tile UV insets, dithers smoothly between the `10°` and `52°` elevation rows on climb, and offsets reversed-Z `frag_depth` via an exact linear clip-space step along `worldViewDir` using depth-in-alpha.
- [`packages/render/src/trees/pass.ts`](../../packages/render/src/trees/pass.ts) (+ `pass.browser.test.ts`, 5 WebGPU tests):
  - Default-exports `RenderPassFactory` (`name = 'trees'`, `order = PASS_ORDER.trees = 220`, gated behind `export const flag = 'render-trees'`), zero steady-state allocations in `encode()`, `setJobPool()` matching `TerrainPass` and `apps/web/src/integration/worldgen-link.ts`, synchronous `preloadTile()` / `preloadMesh()` helpers, `obs` counters (`mem.trees`, `tiles.trees.*`), and clean `destroy()` / `init()` recovery on device loss.
- Standalone workbench (`packages/render/workbench/trees.html`, `src/trees/workbench.ts`, `src/trees/workbench.worker.ts`, `src/trees/synthetic.ts`, `src/trees/synthetic.worker.ts`):
  - Renders `TerrainPass` + `TreePass` + `SkyPass` + `AtmospherePass` on deterministic synthetic `PlantTile` / `TreeMesh` workers matching `@arcward/content` species across two presets (`orbital` redwold and `great` frost), with walk toggle, quality toggle, noon/plate-shadow toggle, camera stops (`10 m`, `200 m`, `1 km`, `2 km up`), and `__wb` automation hook.
- Benchmark scene [`tools/bench/scenes/great-forest-walk.ts`](../../tools/bench/scenes/great-forest-walk.ts) (`id: 'great-forest-walk'`, `quality: 'low'`, `flags: ['render-trees']`, 60 s).
- GPU check script [`tools/bench/gpu-checks/render-trees.ts`](../../tools/bench/gpu-checks/render-trees.ts) (headless-by-default Metal WebGPU on macOS via `resolveGpuScriptHeadless`, captures `10 m`, `200 m`, `1 km`, `2 km up` for both presets, plate-shadow comparison, and 6-frame `46 m` transition sweep).

## Bugs caught and fixed while testing

1. `addTaperedCylinder` winding in `synthetic.ts` initially faced inward; flipped to outward right-handed CCW.
2. `PlantResidency.preload()` did not update `#ringKey`, so the subsequent `update()` call wiped preloaded tiles after a ring-key switch.
3. `TreePass.setJobPool(pool, ringKey)` updated `#ringKey` before comparing against the previous key, skipping residency/mesh/impostor reset when `setRing()` followed with the same key; unified through `#resetForRing(nextKey)`.
4. `workbench.worker.ts` originally forwarded `quality = 'high'` to the background `TerrainPass`, causing `TerrainPass` to select `276` tiles against WebGPU's default `256` `maxTextureArrayLayers` cap (`8` `missingDraws`) during horizontal 3 km tree screenshots; wrapped the background workbench terrain pass to stay at `low` quality.
5. Split `trees.wgsl` into discard-free `fsOpaque` and cross-fade `fs` PSOs, reused inner-cylinder trig once per tree in `cull.wgsl`, and replaced per-fragment `mat4x4` clip projection with linear clip-ray interpolation in `impostor-draw.wgsl`.

## Verification (merged `origin/main` `49cf21a`, synthetic `PlantTile` / `TreeMesh`)

- `pnpm exec biome check packages/render/src/trees tools/bench/scenes/great-forest-walk.ts tools/bench/gpu-checks/render-trees.ts` — 18 files, 0 errors, 0 warnings.
- `pnpm --filter @arcward/render typecheck` — 0 errors.
- `pnpm --filter @arcward/tool-bench typecheck` — 0 errors.
- `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl`.
- `pnpm --filter @arcward/render exec vitest run src/trees src/frame/passes.test.ts` — **6/6 files, 24/24 tests passed** (`bands` 7, `residency` 5, `meshes` 2, `impostors` 4, `frame/passes` 1, `pass.browser` 5 on Apple Metal 3 in 139 ms; warm encode CPU max `0.110 ms` vs `3 ms` `renderCpu` budget).
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts` — **1/1 file, 3/3 tests passed** (confirms `great-forest-walk` discovery and `render-trees` standalone GPU-check discovery).

### Preliminary headless Apple Metal 3 GPU check (synthetic tiles, round 4, 2026-12-08T12:40:33Z)

Command: `node tools/bench/gpu-checks/render-trees.ts --seconds=6 --out=<scratch>/gpu-round4`  
Host: `darwin arm64`, Chrome `159.0.8154.6` (headless native WebGPU), adapter `apple metal-3`, `1920x1080`, `dpr 1`, `low` quality, `0` errors:

- Full 4-pass workbench walk (`61.1 fps`, `16.36 ms/frame`, `65/192` tiles, `12/12` meshes & baked impostors, `0` evictions):
  - `gpu.trees`: p50 `4.896 ms`, p95 `6.282 ms`, p99 `6.683 ms`, max `6.702 ms` (`n=73`) — **OVER** the `2.5 ms` p95 line in the raw overlapped timestamp window alongside `gpu.terrain` (`2.142` / `2.660 ms`), `gpu.sky` (`4.488` / `5.854 ms`), `gpu.atmosphere` (`4.840` / `6.032 ms`), and `gpu.tonemap` (`4.803` / `6.277 ms`). Because the five pass timestamps sum to `21.17 ms` p50 inside a `16.36 ms` (`61.1 fps`) 60 Hz-paced frame, Metal 3 TBDR pass overlap and idle GPU DVFS heavily inflate every pass window (note an earlier round-3 sample on the same code measured `gpu.trees` `3.138` / `6.022 ms` alongside `gpu.tonemap` `3.169` / `5.999 ms` and `render.frame` `0.422` p50 / `0.875 ms` p95).
  - `render.frame`: p50 `0.553 ms`, p95 `3.711 ms`, max `13.740 ms` (`n=300`); round 3 (8 s window) measured p50 `0.422 ms`, p95 `0.875 ms`.
- Isolated `trees`-only walk (`?flags=wb-trees-only`, `58.6 fps`, `n=75`):
  - `gpu.trees`: **p50 `1.441 ms`, p95 `2.512 ms`**, p99 `4.532 ms`, max `4.774 ms` (round 3 measured `3.497` / `6.936 ms`, showing significant macOS 60 Hz idle-DVFS variance across runs).
- High-quality (`3 km`) convergence verified across all 15 `1920x1080` captures (`0` errors, `12/12` meshes, `12/12` baked impostor atlas layers, `164–281` visible tiles, `409–468` compute chunks, `0` missing tiles, `0` evictions); screenshots visually inspected for trunk grounding, crown silhouettes, complementary IGN dither transitions, 8×2 eye-level and 52° elevated impostor shading/orientation/depth, radial 2.4–3.0 km fade-out, aerial haze, and shadow-plate eclipse dimming matching terrain (`sunVis = 0.18`).

## Live `#82` + `#83` merge & Metal 3 verification (`origin/main` `8189236`, commit `0059aca`)

Merged green `origin/main` (`8189236`, containing `#82 worldgen-tree-shapes`, `#83 worldgen-plants`, `#151 contract-render-hifi`, and `#365` `fbm2` cache fix) with zero conflicts, cross-checked `docs/decisions/2026-12-08-tree-mesh-conventions.md` (closed solids, outward CCW winding, LOD 0 `heightM`/`radiusM`, Y-up -> Z-up orientation-preserving transform) and `apps/web/src/integration/worldgen-link.ts` (`setJobPool(pool)` auto-wiring).

Additional fixes in `0059aca`:
- `packages/render/src/trees/pass.ts`: tightened `#variantSlotLookup` guard to `if (sp?.kind !== 'tree') return -1;` so out-of-range species indices cannot trigger `RangeError` in live `genTreeMesh`.
- `packages/render/src/trees/residency.ts`: raised `genPlants` `JobPool` priority offset from `+100` to `+2000` so near/mid terrain tiles finish refining beneath foreground trees first.
- `tools/bench/scenes/great-forest-walk.ts`: anchored on `/r/greenwood?class=great&t=0.5` (`ts0: 3_600_000, u: 128_000_128`, `gh = 651.1 m -> 531.4 m` datum elevation, verified `868` live trees/tile via `parseAddress` + `placePlants`; `/r/amber-hollow?class=great&t=0.5` rolled `failing`/ocean near `ts0 = 336`).
- `tools/bench/gpu-checks/render-trees.ts`: added live `apps/web` `great-forest-walk` verification (`startBenchServer` + `runner.html`), `--live-only` / `--no-live` flags, `report.md` emission, `liveRes.passes` + `liveRes.threads` table formatting, and `/favicon.ico` 404 console exclusion.

Verified on `apple metal-3` (headless Chrome `159.0.8154.6`, `1920x1080`, `dpr 1`, `low`, `0` app errors; full report & PNGs in [docs/log/gpu/2026-12-08-render-trees.md](gpu/2026-12-08-render-trees.md)):
- `src/trees/pass.browser.test.ts`: **5/5 PASS** (`409 ms`), warm encode CPU max `0.075 ms` (budget `3 ms`).
- Workbench full 4-pass walk (`61.2 fps`, `16.34 ms/frame`, `68/192` tiles, `12/12` meshes & impostor layers, `0` evictions, `n=75`): **`gpu.trees` p50 `1.883 ms`, p95 `2.353 ms`, p99 `2.445 ms`, max `2.445 ms` — PASS** (`<= 2.5 ms` budget); `render.frame` CPU `0.567 ms` p50 / `1.459 ms` p95.
- Isolated `trees`-only walk (`58.8 fps`, `n=75`): `gpu.trees` p50 `1.657 ms`, p95 `2.512 ms`, p99 `3.078 ms`, max `3.103 ms`.
- Live `apps/web` `great-forest-walk` on `0059aca` (`/r/greenwood?class=great&t=0.5`, `ts0: 3_600_000, u: 128_000_128`, **868 live trees/tile**, `1920x1080`, `low`, `0` errors):
  - `render.interval`: `p50 = 16.670 ms` (**`60.0 fps`**), `p95 = 17.829 ms` (`n = 598`, `firstFrame = 499.105 ms`).
  - `render.frame` CPU: `p50 = 0.777 ms`, `p95 = 2.934 ms` (under `3.0 ms` budget).
  - `gpu.trees`: `p50 = 2.184 ms`, `p95 = 4.467 ms`, `max = 4.646 ms` (`n = 148`, **OVER BUDGET** on raw Metal 3 p95 alongside `gpu.tonemap` `2.374 / 4.194 ms`, `gpu.atmosphere` `2.309 / 4.045 ms`, `gpu.sky` `2.018 / 3.744 ms`, `gpu.terrain` `2.175 / 2.563 ms`; filed unassigned `#409` referencing `#295` / `#361`).
  - Captures committed & inspected: `trees-live-great-greenwood.png` (clean orchid spires, sunburst crowns, turquoise fronds under the great-ring arch, zero terrain artifacts), `trees-live-great-walk.png` (end-of-walk canopy), and `trees-live-orbital-redwold.png` (dense crimson domes, amber parasols, turquoise fronds; two flat axis-aligned lower-left tiles still in `TerrainPass` coarse fallback after 9.5 s cold teleport).
- CI on `0059aca`: `PR checks / check` **SUCCESS**, `Workers Builds: arcward` **SUCCESS**.
- Local CPU checks on `0059aca`: `biome check` 0 errors/warnings, `tsc --noEmit` (`@arcward/render`, `@arcward/tool-bench`, `@arcward/web`) 0 errors, `node tools/check/src/cli.ts` PASS, `vitest` Node `src/trees` `4/4` (`18/18`) + `src/frame/passes.test.ts` `1/1` + `tools/bench/src/discover.test.ts` `1/1` (`3/3`) PASS.

### Round 2 Copilot review fixes (`2026-12-08T14:41Z`)

Addressed all 5 review threads from Copilot on PR `#344` (`0208113`):

1. **Deferred GPU resource retirement on atlas growth** (`packages/render/src/trees/meshes.ts`, `packages/render/src/trees/impostors.ts`, `packages/render/src/trees/pass.ts`): `TreeMeshCache` and `ImpostorAtlas` now retain replaced copy-source buffers/textures tagged with their recording `GPUCommandEncoder` and destroy them via `retireSubmitted(currentEncoder)` once a distinct frame encoder arrives (called unconditionally each frame in `TreePass.encode`, at the top of `flushUploads`/`#uploadNow`/`encodePending`, and drained on `destroy()`). Added a regression test in `packages/render/src/trees/meshes.test.ts`.
2. **Workbench GPU-check state initialization** (`tools/bench/gpu-checks/render-trees.ts`): replaced the premature `await state()` call before `page.goto(url)` with `emptyState()` so non-`--live-only` invocations do not dereference `window.__wb` on `about:blank`.
3. **Keyboard fly controls after preset selection** (`packages/render/src/trees/workbench.ts`): moved `!manualOverride` onto the `autoWalk` branch only so WASD/Q/E/Space remain responsive after clicking a distance preset while automatic walking stays paused.
4. **`--trees-only` readiness check** (`tools/bench/gpu-checks/render-trees.ts`): threaded `skipTerrain = treesOnly` into `waitSettled()` so captures without `TerrainPass` do not time out waiting for `terrain.selectedTiles > 0`.
5. **GPU-check exit code** (`tools/bench/gpu-checks/render-trees.ts`): switched the error gate from `liveErrors` to `allErrors` (including workbench `s.errors`) and tracked hardware workbench `budgetFailed` (`treesHist.p95 > BUDGET_TREES_GPU_MS`) after emitting stdout/`report.md`.
