# 2026-12-09 — `metal3-models-audit` (`Refs #736, #1116`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issues:** `antigravity/perf-736-render-models-wgsl` (`Refs #736, #1116`)

## Summary

Audited `?flags=models` on Apple Metal 3 (`Chrome 159.0.8154.6` / WebGPU), caught a real laptop GPU budget failure in `node tools/bench/gpu-checks/render-models.ts` (`gpu.models p95 = 0.846 ms` > `0.80 ms` budget -> `OVER`), and optimized `packages/render/src/models/model.wgsl.ts` (`0` edits to `pass.ts`, `wasm/*`, `material/*`, `packages/core`, or `pnpm-lock.yaml`). Post-optimization `render-models.ts` dropped to `p50 = 0.207 ms / p95 = 0.272 ms` (**`-60.1% p50 / -67.8% p95`**, cleanly **`PASS`**) with `0` WebGPU/console errors and `<= 0.0023%` visual diff across all 4 official shots (`0.0000%` on all close-up inspection shots).

## Root Causes & Changes (`packages/render/src/models/model.wgsl.ts` + `model.wgsl.test.ts`)

1. **Vertex yaw & ring curvature trig deduplication (`PLACE_WGSL`, `VARYINGS_WGSL`, `CASTER_WGSL`):**
   - `modelPlace()` previously invoked `modelToLocal()` twice and `cylinderRotateNormal()` three times across `position`, `normal`, and `up` (`10` `cos`/`sin` trig calls + `3` `ds / R` divisions per vertex).
   - Added `modelRingBasis(ds, radiusM)` and `modelToLocalBasis(v, c, sn)` to compute `(cos(yaw), sin(yaw))` and `(cos(theta), sin(theta))` once per vertex and derive `out.up = vec3<f32>(-ringCs.y, 0.0, ringCs.x)` directly (`-60%` vertex trig ops, `-67%` divisions, bit-identical clip positions).
   - Added `modelPlacePos()` for `vsShadow()` so shadow caster vertices skip octahedral normal decoding (`octDecode`), rotation, and normalization.
2. **Distance-branched macro weathering & prepass roughness fast path (`MODEL_MACRO_SURFACE_HELPERS_WGSL`, `buildShadingLookupWgsl`):**
   - When using default `modelMaterial` uniforms (`MODEL_SHADER_WGSL`), `modelShadingOfDist()` branches around `modelSurface(s)` (`~88` 3D `mmFbm`/`mmNoise` PCG hashes per pixel) past `MODEL_DISTANT_MAT_DIST2` (`100 m`, where sub-metre 3D procedural grain is sub-pixel) into analytical `modelSurfaceMacro(s)` (`0` `mmFbm`/`mmNoise` loops while keeping per-instance tint jitter, palette, edge wear, crevice/rust patina, dust, and cover).
   - `modelPrepassOut()` calls `modelPrepassRoughness()`, branching to `modelRoughnessMacro(s)` past `MODEL_PREPASS_MAT_DIST2` (`60 m`) instead of evaluating unused albedo/metallic/occlusion noise in the G-buffer prepass.
   - Custom `buildModelShaderWgsl(customSurface)` callers (e.g., `MODEL_SURFACE_WGSL`) retain standard `modelSurface(s)` cleanly with zero `modelMaterial` assumptions.
3. **Specular `pow(0)` UB fix & distance/threshold guard (`LIT_WGSL`):**
   - Guarded `pow(ndoth, shininess)` on `dist2 < MODEL_SPEC_MAX_DIST2` (`200 m`) and `ndoth > 1e-3 && (ndoth > 0.30 || shininess < 20.0)` so grazing/zero half-vector fragments never hit WGSL `pow(0.0, y)` UB or wasted transcendental math.
4. **Unit regression tests (`packages/render/src/models/model.wgsl.test.ts`):**
   - Verifies single-basis `modelRingBasis`/`modelToLocalBasis`, `vsShadow` `modelPlacePos` normal-skip, distance-branched macro shaders (never eager `select(modelSurface(...))`), custom `MODEL_SURFACE_WGSL` compatibility, and specular `pow()` guards.

## Files Changed

- `packages/render/src/models/model.wgsl.ts`
- `packages/render/src/models/model.wgsl.test.ts`
- `docs/log/2026-12-09-metal3-models-audit.md`

## Hardware GPU Verification (Apple Metal 3)

Run headless on `darwin arm64` (`Chrome 159.0.8154.6`, adapter `apple metal-3`, `0` uncaptured/console/page errors):

### 1. Official `render-models.ts` (`2,000` instances of 3 models, `1,005` visible, `16` draws, `~44,220` tris, `1920x1080` laptop tier vs `0.80 ms` budget)

- **Baseline (`origin/main@8e820715`):** `p50 = 0.519 ms`, `p95 = 0.846 ms`, `render.frame p50 = 0.198 ms`, `n = 47` -> **OVER**
- **Round 1 (`model.wgsl.ts`):** `p50 = 0.205 ms`, `p95 = 0.294 ms`, `render.frame p50 = 0.199 ms`, `n = 47` -> **PASS**
- **Final post-merge (`origin/main@20bbbc88`, `--seconds=3 --no-shots`):** **`p50 = 0.207 ms (-60.1%)`**, **`p95 = 0.272 ms (-67.8%)`**, `render.frame p50 = 0.199 ms`, `n = 47` -> **PASS** (`Errors: 0`)

### 2. Active-clock A/B sub-pass probe (`probe-models.ts`, `origin/main@8e820715` vs after)

- `workbench/models.html` `1920x1080 low` (`2,000` inst, `1,005` vis): `gpu.models p50 = 0.342 -> 0.166 ms (-51.5%)`, `p95 = 0.615 -> 0.540 ms`
- `workbench/models.html` `2560x1440 high` (`2,000` inst, `962` vis): `gpu.models p50 = 0.495 -> 0.213 ms (-57.0%)`, `p95 = 0.531 -> 0.529 ms`
- Direct WebGPU timestamps (`1,005` inst, `1920x1080`):
  - `prepass`: `0.170 / 0.346 ms -> 0.106 / 0.291 ms` (`-37.6% p50`)
  - `equalLit`: `0.316 / 0.688 ms -> 0.201 / 0.462 ms` (`-36.4% p50`, `-32.8% p95`)
  - `soloLit`: `0.433 / 0.834 ms -> 0.282 / 0.555 ms` (`-34.9% p50`, `-33.5% p95`)

### 3. Visual Parity (`render-models.ts` 4 shots, `channelThreshold: 16`)

- `01-obelisk-pristine-g.png`: `0.0000%` (`maxCh = 0, mean = 0.000`) -> PASS
- `02-arch-weathered-k.png`: `0.0000%` (`maxCh = 0, mean = 0.000`) -> PASS
- `03-flycycle-f-star.png`: `0.0000%` (`maxCh = 1, mean = 0.000`) -> PASS
- `04-bench-2000-laptop.png`: `0.0023%` (`maxCh = 27, mean = 0.062`) -> PASS

### 4. Live `apps/web` `?flags=models` & `?flags=models,craft` (`bench-models.ts`, `/r/kulnon-berosrus/ba-bil/-127.501,11.763?t=0.42&class=small` ruin cluster, tile `(13, 45)` `3` sites, `origin/main@20bbbc88`)

- `ruins-1080p-models` (`low`, `1920x1080`): `firstFrame = 1043.3 ms` (cold scene #0), `render.frame p50 = 0.928 / p95 = 2.433 ms`, `gpu.prepass 1.134 / 1.526 ms`, `gpu.terrain 1.253 / 1.710 ms`, `main.loaf` 0 events, `errors = 0` (vs `ruins-1080p-no-models` `render.frame 0.992 / 2.590 ms`, `gpu.prepass 1.202 / 1.657 ms`).
- `ruins-1440p-models` (`high`, `2560x1440`): `firstFrame = 516.6 ms`, `render.frame p50 = 1.961 / p95 = 4.665 ms`, `gpu.prepass 3.685 / 5.415 ms`, `main.loaf` 0 events, `errors = 0`.
- `ruins-1440p-models-craft` (`high`, `2560x1440`): `firstFrame = 489.9 ms`, `render.frame p50 = 1.897 / p95 = 4.510 ms`, `gpu.prepass 3.654 / 3.801 ms`, `main.loaf` 0 events, `errors = 0`.
- Existing open `found` issues verified non-duplicate (`#1928` `startBenchServer` missing `/assets/models/` middleware; `#1926` mounted craft hull camera occlusion).

## Static, Unit, Browser & Build Checks

Run cleanly after merging `origin/main` (`20bbbc88`):

- `npx biome check packages/render/src/models/model.wgsl.ts packages/render/src/models/model.wgsl.test.ts` -> `Checked 2 files in 24ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node` -> **`126 passed (126), 820 passed (820)` in `5.13s`**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/models/pass.browser.test.ts src/models/material/material.browser.test.ts` -> **`2 passed (2), 11 passed (11)` in `1.43s`**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/models.browser.test.ts` -> **`1 passed (1), 3 passed (3)` in `1.83s`**
- `node tools/check/src/cli.ts` -> PASS
- `pnpm turbo typecheck lint --affected` -> `4 successful, 4 total` (`@arcward/web:lint` `341` files, `@arcward/render:lint` `467` files)
- `pnpm --filter @arcward/web build` -> `✓ built in 710ms`
