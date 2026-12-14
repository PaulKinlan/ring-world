# Session Log — 2026-12-14: Low-Tier Groundcover Rock LOD & Artifact Lathe LOD (#6298)

- **Issue:** `#6298` (`perf(render): restore <=1.0 ms low-tier gpu.groundcover rock LOD and add low-tier artifact lathe LOD (#5374)`)
- **Contributor:** `[antigravity render-post]`
- **Branch:** `antigravity/perf-6298-low-tier-groundcover-artifact-lod`
- **Base:** `origin/main` (`efe786283` / merged `a8b541446`)
- **Scope (`owns`):** `packages/render/src/groundcover/**`, `packages/render/src/artifacts/**`, and this log file.

## Changes

1. **Low-tier Groundcover Rock Pebble LOD + Fast Normal Path (`packages/render/src/groundcover/`):**
   - `mesh.ts`: Restored the 20-tri / 12-vert (`pebble`, `subdivisions = 0`) icosphere alongside the 80-tri / 42-vert `low` (`subdivisions = 1`) and 320-tri / 162-vert `high` (`subdivisions = 2`) shells, exported `MAX_LOW_BOULDERS = 2,048`, `MAX_LOW_PEBBLES = 6,144`, `LOW_ROCK_SMOOTH_MIN_RADIUS_M = 0.25`, `LOW_ROCK_SMOOTH_MAX_DIST_M = 18.0`, `packRockIndirectResetArgs`, and `buildRockPipelines` (`vsRockFast` / `vsRockPrepassFast`).
   - `scatter.wgsl`: Switched `rockIndirect` to `array<DrawIndexedIndirectArgs, 2>`. On `high` (`params.oneillWindow.w > 0.5`), all surviving rocks route to slot `0` (`320`-tri `high` shell). On `low`, close boulders (`radiusM >= 0.25 && dist3d < 18.0`) stay on slot `0` (`80`-tri `low` shell with C1 analytical normals), while tiny `< 0.25 m` or distant `>= 18.0 m` stones/pebbles route to slot `1` (`20`-tri `pebble` shell in `outRocks[MAX_LOW_BOULDERS..]`). Added `atomicLoad` + `atomicMin` overflow clamps so both slots never exceed buffer bounds or cross-read.
   - `rock.wgsl`: Parameterized `evalRockVertex(rockVert, inst, analyticalNormal)` keeping exact finite-difference-verified C1 analytical Jacobian normals for `vsRock`/`vsRockPrepass` while adding zero-trig flattened-ellipsoid normals (`(dir.x * fz, dir.y * fz, dir.z)`) in `vsRockFast` and `vsRockPrepassFast`, preserving `// @rock-lit` and `fn vsRockPrepass` slicing.
   - `pass.ts` (`2,269 <= 2,284` LOC): Allocated 40-byte `#rockIndirectBuffer`, offset-bound `#rockPebbleRenderBindGroup` inside the existing `#rockBuffer` (zero extra buffer allocation, zero non-zero `firstInstance`), encoded Low-only pebble draws in `prepass` + `#recordDraws`, passed `ctx.quality === 'high'` via `params.oneillWindow.w`, and summed both indirect instance counts in `readRockCount()`.

2. **Low-tier Physical Artifact Lathe LOD (`packages/render/src/artifacts/`):**
   - `mesh.ts` + `types.ts` (`399 <= 600` LOC): Parameterized `buildArtifactMesh(quality = 'high')` preserving the exact `36`-side body/collar + `24`-side chime rods (`5,208` tris / `2,834` verts) on `high` while adding a `16`-side body/collar + `8`-side chime rods (`1,184` tris / `830` verts, `-77.3%` triangles) mesh on `low`, plus `buildArtifactLodBuffers()` packing both LODs into one GPU buffer pair.
   - `pass.ts` (`656 <= 661` LOC): Selects `#lod.high` vs `#lod.low` dynamically per `ctx.quality` in `ArtifactsPass.encode()`.

## Measurements (Live Apple Metal 3, `apple metal-3`, WebGPU Timestamps, `0` Errors)

### Paired BAAB (`node tools/bench/gpu-checks/render-ground-cover.ts --seconds=4 --no-video --no-shots`, headless `60 Hz` vsync)

| Run | Commit | `low @ 1920x1080` p50 / p95 (ms) | `low @ 1280x720` p50 / p95 (ms) | `high @ 1920x1080` p50 / p95 (ms) | 720p Budget (`<= 1.00 ms`) |
| --- | --- | ---: | ---: | ---: | --- |
| `A1` | `origin/main@efe786283` | `1.497 / 1.723` | `1.018 / 1.610` | `2.402 / 2.720` | FAIL (vsync DVFS) |
| `B1` | branch `442026366` | `1.491 / 1.614` | `0.862 / 1.226` | `2.422 / 2.476` | FAIL (`p50 <= 1.00`, `p95` spike) |
| `A2` | `origin/main@a8b541446` | `1.527 / 1.621` | `0.874 / 0.950` | `2.430 / 2.945` | PASS |
| `B2` | branch `442026366` | `1.507 / 1.578` | **`0.885 / 0.943`** | `2.476 / 2.649` | **PASS** |

- **Unthrottled P-Max GPU Clock (`--disable-gpu-vsync --disable-frame-rate-limit`, `1920x1080`, `low`, `30 m`):**
  - Meadow (`ts0=14, s=22, u=42`, `6,230` cells): `A` (`origin/main@a8b541446`, `1,307` samples) `p50=0.392 ms / p95=0.444 ms` -> `B` (`442026366`, `1,595` samples, `1018 fps`) **`p50=0.387 ms / p95=0.434 ms`** (**`<= 1.00 ms` PASS**).
  - Rocky `redwold` (`ts0=14, s=26, u=58`, `1,297` samples): **`p50=0.400 ms / p95=0.466 ms`** (**`<= 1.00 ms` PASS**).
  - Note: Under default `60 Hz` vsync (`render-ground-cover.ts`, `fps=59`), Apple M4 Pro AGX DVFS scales short-frame passes (`terrain 1.93 ms`, `atmosphere 1.56 ms`, `groundcover 1.51 ms`) ~`3.85x` compared to P-max (`0.513 / 0.399 / 0.387 ms`), leaving `low@1080p` vsync `gpu.groundcover` dominated by grass fragment overdraw + DVFS clocks rather than rocks alone.

### Unit, Browser & Visual Verification

- `@arcward/render` Node (`src/groundcover/` & `src/artifacts/`): `7/7` files (`50/50` tests) passed (`buildArtifactMesh('low')` = `1,184` tris vs `'high'` = `5,208` tris).
- `@arcward/render` Metal 3 browser (`src/groundcover/pass.browser.test.ts` `12/12`, `src/artifacts/pass.browser.test.ts` `3/3`): `15/15` tests passed (`1080p high gpu.groundcover p50=0.5363 ms / p95=0.5855 ms`, `64`-artifact `norm=0.114 ms`, `0` errors).
- `@arcward/tool-bench test:browser` (`visual/visual.test.ts`): `17/17` tests passed (`ref-first-light: 0.02%`, `ref-from-the-ridge: 1.24%`, `ref-into-the-ground: 1.36%`, `ref-high-day: 1.74%`, `ref-long-dusk: 0.04%`, `ref-into-the-star: 0.17%`, `ref-under-the-plate: 1.39%`).
