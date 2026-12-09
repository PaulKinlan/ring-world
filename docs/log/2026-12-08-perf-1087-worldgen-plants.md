# 2026-12-08 — Perf `#1087`: `@arcward/worldgen` plant placement budget (`< 2.0 ms/tile`)

- **Tool / Model:** `antigravity gemini-4-neon-xhigh`
- **Issue:** `#1087` (`Refs #1039`)
- **PR:** `#1165` (`antigravity/perf-1087-worldgen-plants`)
- **Scope:** Strictly `packages/worldgen/src/life/placement/**` + this log file (`0` edits to `packages/core`, `pnpm-lock.yaml`, `golden-data.json`, or other packages/folders).

## Problem

The real CPU budget for level-2 (`256 m`) tree placement (`PLANT_TILE_BUDGET_MS`) is **`2.0 ms/tile`**.
On `origin/main` before this change, headless Chromium `perf.browser.test.ts` (`@arcward/perfkit` `measureBudget`, Apple Silicon `runnerFactor = 1.00`) exceeded budget on `great` and `orbital` and ran at 93% of budget on `tuned` (`3.3–6.5 ms/tile` on Linux CI):

| Preset | Baseline (`origin/main`) | Real Budget | Status |
| --- | ---: | ---: | --- |
| `great` | `2.236 ms/tile` | `2.000 ms/tile` | Over budget (`+11.8%`) |
| `orbital` | `2.420 ms/tile` | `2.000 ms/tile` | Over budget (`+21.0%`) |
| `small` | `1.351 ms/tile` | `2.000 ms/tile` | Pass |
| `tuned` | `1.865 ms/tile` | `2.000 ms/tile` | Near limit (`93.3%`) |

## Changes

1. **Two Hand-Written Synchronous `<= 4,096 B` WAT/WASM Kernels (`packages/worldgen/src/life/placement/wasm/`):**
   - `placement-pass1.wat` -> `placement-pass1.wasm` (**`3,082 B <= 4,096 B`**): complete Pass-1 species scan & pre-terrain filter in WASM, hoisting 64 column x-hashes (`HX_ACCEPT`, `HX_POS`, `HX_RANK` — 64 instead of 4,096 lane hashes per species), exact active-site Voronoi blending, 3-octave 1-cell cached cover noise, 2-octave direct-mapped (`2×2` + `4×4`) cached clump noise, exact `@arcward/detmath` `smoothstep`/`lerp`, and `hash3` rank computation, emitting only surviving candidates (`~750–920` vs `~24,576` cells scanned).
   - `placement-noise.wat` -> `placement-noise.wasm` (**`3,710 B <= 4,096 B`**): Pass-2 shared-cell stencil terrain noise kernel bit-exact with `@arcward/noise` `fbm2`/`ridged2` (including `f64` coordinates and `i32.wrap_i64(i64.trunc_f64_s(...))` for `great`-ring periods `> 2^31`), with cross-candidate `(fx, fy)` gradient caching on center evaluations (~100% hit rate on builder + coarse local octaves) and 3-way cell-hit + `±1` adjacent-column/adjacent-row gradient reuse on `s±1` (`eval_dx_pair`) and `u±1` (`eval_dy_pair`).
   - `build.mjs` compiles both `.wat` files via `wat2wasm`, validates `WebAssembly.validate` and `<= 4,096 B` on each module, generates `bytes.ts`, and supports `--check`.
   - `runtime.ts` loads both modules lazily and synchronously, populates `GX`/`GY` from `@arcward/detmath` `dcos`/`dsin * Math.SQRT2`, and gracefully returns `null` (falling back to the retained TypeScript implementation) in environments such as Cloudflare `workerd` that disallow dynamic `WebAssembly.Module`.
2. **Active-Site Voronoi Tile Evaluator & Per-Candidate Stencil Promotion (`density.ts`, `place.ts`):**
   - `updateTileProvinceBounds` scans the `<= 4×4` Voronoi neighbourhood covering the padded `258 m × 258 m` tile (including `s = 0` / `s = periodS` wrap-seam tiles via `activeWrap`), prunes to exact `1..4` active sites in row-major order via the triangle inequality, skips absent species with zero cell hashes, and promotes interior candidates on border tiles (`>= 1 m` stencil margin from blend zones) to the single-province fast path so `dx`/`dy` skip neighbour Voronoi blends and non-ridged provinces skip all 12 ridged octaves.
3. **Tile-Hoisted Water `CarveSet` + Dry-Upland Gully Fast Path (`density.ts`, `place.ts`):**
   - Hoists `gatherRegion` once per tile (with `+-1 m` border for central differences) instead of thrashing `carvePoint`'s 64 m cache in rank-sorted Pass 2, and rejects submerged river/lake cells (`h < surfaceM`) before computing `dhds`/`dhdu`.
   - `prepareTileCarveFast` checks once per tile whether any segment reach box or `2×2` lake corner intersects the padded tile (and falls back to `carveInSet` on wrap seams or `+halfWidthM` rim boundaries to match `#1205`). On dry upland tiles (including tiles straddling `u = 0` across two fine blocks), Pass 2 calls `gullyDepth` directly and skips `gullyDepth` across all 5 stencil points when strictly outside the exact gully meander/jitter band (`±32.3 m`).
   - Retained JS `evalCoverCached` and `evalClumpCached` accelerate the pure TypeScript fallback (`workerd`) with 0-ULP parity against `@arcward/noise`.
4. **Parity & Binary Integrity Tests (`wasm/placement-wasm.test.ts`):**
   - Verifies both committed `.wasm` binaries match `bytes.ts`, pass `WebAssembly.validate`, and stay `<= 4,096 B`.
   - Verifies `Object.is` bit-exact parity of `placement-noise.wasm` (`evalCenter`, `evalDxPair`, `evalDyPair`) and `evalCoverCached`/`evalClumpCached` against `@arcward/noise` `fbm2`/`ridged2` across normal coords, negative `u`, `s = 0` wrap seams, `great`-ring high periods, terraced/non-terraced, and ridged/non-ridged configurations.
   - Verifies byte-identical `placePlants` output (`0` byte diffs on `instances`) between WASM and retained TypeScript fallback across all 15 golden tiles plus extra wrap-seam and `u = 0` straddling tiles.

## Measurements

### Headless Chromium `perf.browser.test.ts` (`@arcward/perfkit` `measureBudget`, Apple Silicon, `runnerFactor = 1.00`)

Command:
`pnpm --filter @arcward/worldgen exec vitest run src/life/placement/perf.browser.test.ts src/life/placement/golden.browser.test.ts src/life/placement/worker.browser.test.ts`

| Preset | Baseline (`origin/main`) | After (`#1165`, WASM + Active Voronoi + Tile Carve) | Delta | Speedup | vs `2.0 ms` Budget |
| --- | ---: | ---: | ---: | ---: | --- |
| `great` | `2.236 ms/tile` | **`1.025 ms/tile`** | **`-54.2%`** | **`2.18×`** | **`51.3%` of budget** |
| `orbital` | `2.420 ms/tile` | **`1.102 ms/tile`** | **`-54.5%`** | **`2.20×`** | **`55.1%` of budget** |
| `small` | `1.351 ms/tile` | **`0.639 ms/tile`** | **`-52.7%`** | **`2.11×`** | **`32.0%` of budget** |
| `tuned` | `1.865 ms/tile` | **`0.802 ms/tile`** | **`-57.0%`** | **`2.33×`** | **`40.1%` of budget** |

### Bundled V8 WASM vs Retained TypeScript Fallback (`@arcward/perfkit` `measureBudget`, same tiles, post-`#1201`)

| Preset | WASM (`#1165`) | Retained TS Fallback (`WASM off`) | WASM Speedup over TS |
| --- | ---: | ---: | ---: |
| `great` | `1.059 ms/tile` (`f=1.00`) | `1.949 ms/tile` (`f=1.00`) | `1.84×` |
| `orbital` | `1.106 ms/tile` (`f=1.00`) | `2.298 ms/tile` (`f=1.00`) | `2.08×` |
| `small` | `0.663 ms/tile` (`f=1.00`) | `1.227 ms/tile` (`f=1.28`) | `1.85×` |
| `tuned` | `0.827 ms/tile` (`f=1.00`) | `1.597 ms/tile` (`f=1.00`, uncontended) | `1.93×` |

## Checks Run

- `node packages/worldgen/src/life/placement/wasm/build.mjs --check` — **PASS** (`placement-pass1.wasm=3082B`, `placement-noise.wasm=3710B`; limit `4096B` each).
- `pnpm --filter @arcward/worldgen exec vitest run --project node` — **PASS** (`32/32` files, `205/205` tests, `1` skipped; placement suite `4/4` files / `21/21` tests including `golden.test.ts` and `placement-wasm.test.ts`).
- `pnpm --filter @arcward/worldgen exec vitest run src/life/placement/perf.browser.test.ts src/life/placement/golden.browser.test.ts src/life/placement/worker.browser.test.ts` — **PASS** (`3/3` files in `3.87 s`, `0` golden diffs, Web Worker parity PASS).
- `pnpm --filter @arcward/worldgen typecheck` — **PASS**.
- `pnpm exec biome check packages/worldgen/src/life/placement/` — **PASS** (`15` files, `0` errors, `0` warnings).
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/web build` — **PASS** (`501` modules, `477 ms`).
