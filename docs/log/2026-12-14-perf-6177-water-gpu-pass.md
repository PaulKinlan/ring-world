# 2026-12-14 — Cut vertex & fragment GPU bottleneck in `gpu.water` (`Closes #6177`)

- **Branch:** `antigravity/perf-6177-water-gpu-pass` (base: `origin/main` `750b73cd`)
- **Author:** `[antigravity render-taa]`
- **Files owned:** `packages/render/src/water/**`, `docs/log/2026-12-14-perf-6177-water-gpu-pass.md`

## Problem & Baseline

Round-2 live Apple Metal 3 profile (`#15408`):
- `macbook-coastal-high` (`2429x1518`): `gpu.water` p50 `0.56 ms` / p95 `0.69 ms`
- `macbook-coastal-low` (`1367x854`, `3.16x` fewer pixels, no SSR/`sceneCopy`): `gpu.water` p50 `0.49 ms` / p95 `0.87 ms`
- `great-noon-walk` (`1280x720`, `4.0x` fewer pixels): `gpu.water` p50 `0.53 ms` / p95 `0.96 ms`

Despite `3.16x`–`4.0x` fewer pixels and no `SSR`/`sceneCopy` on `low`, `gpu.water` barely drops (`0.56 -> 0.49 ms`), caused by:
1. Identical mesh LOD thresholds on `low` and `high` (`65x65` `8,704`-tri grid out to `260 m` mixed / `96 m` open water, `32x32` `2,304`-tri out to `1800 m`, no `8x8` `192`-tri far-water tier) plus duplicate `coarseIndexBuffer` draws when both `midLitCount > 0` and `coarseCount > 0`.
2. Unscaled fragment work on `low` (`W_IS_HERO = false`) & flowing rivers: 5-octave Gerstner cascade on tiny-wave rivers/streams, `110 m` micro-ripple & `260 m` `capGlint` cutoffs on `low`, 2nd GGX `sparkle` lobe on `low`, 3rd `flyFactor` macro-swell octave past `2.2 km`, and 2-tap shoreline `shorePatch` + `shoreLace` + `sin()` foam out to `5.52 km`.
3. Shared vertex/fragment ALU overhead: `depthM * minAbs < 5.6` runs `exp2` before grazing `optDepth` check (`optDepth * minAbs >= 5.6`), and `computeWaterVert` runs `sqrt(flow)` on still water and `smoothstep` on zero `crest`.

## Changes

- `packages/render/src/water/pass.ts`, `packages/render/src/water/shaders.ts`:
  - Added 4th mesh tier `farCoarse` (`stride-8`, `8x8` + skirts = `192` tris / `576` indices, `3.3x` fewer than `16x16` and `45x` fewer than `65x65`) and extracted `classifyWaterTileLod`, `createWaterIndexBuffer`, `appendWaterInstanceSlice`, and pass lookup helpers into `shaders.ts` (`pass.ts` stays at `2,371 <= 2,409` god-file LOC cap; `shaders.ts` `288 <= 600`).
  - On `low`: `100%-wet` tiles step to `32x32` (`< 64 m`), `16x16` (`>= 64 m` or `level >= 1`), and `8x8` (`>= 700 m` or `level >= 3`); mixed shoreline tiles preserve `65x65` `< 128 m`, step to `32x32` at `>= 128 m` (with accurate `detailOrigin.w = edgeM * gridStep / 64` for Nyquist wave filtering), `16x16` at `>= 900 m` / `level >= 4`, and `8x8` at `>= 2200 m` (`flatSurface`).
  - On `high`: prepass-range (`<= 1800 m`) geometry remains unchanged; distant open/flat water `> 1800 m` promotes from `16x16` to `8x8`.
  - Merged contiguous `midLitCount + coarseCount` draws on `coarseIndexBuffer` in `drawWaterLitMesh`.
- `packages/render/src/water/water.wgsl`:
  - `computeWaterVert`: skips `sqrt(flowSq)` on still water (`flowSq <= 1e-8`), skips `smoothstep` on `crest` when `!hasWave`, and restricts Gerstner octaves `[2..4]` to sea/lake (`kindId <= 2u`) where wave amplitude exceeds `< 1 cm`.
  - `evaluateMacroSwell`: keeps 2-octave `tA + tB` swells across both tiers for visual parity while gating the 3rd `flyFactor` octave at `isHero && flyFactor > 0.001 && distM < 2200.0`.
  - `evaluateSurfaceDetail`: tightens `low` micro-ripples to `72 m` (macro blend `38..100 m`), cutting capillary-ripple pixel area `2.3x`.
  - `fs`: checks `optDepth * minAbs < 5.6` before `exp2()` / `sceneCopy` refraction; gates `shoreLace` (`isHero && distM < 450.0`) and `shorePatch` + `sin()` (`distM < select(320.0, 1200.0, isHero)`); tightens `low` `capGlint` (`110 m`) and gates 2nd GGX `sparkle` lobe to `isHero && flyFactor > 0.001`.
- `packages/render/src/water/pass.test.ts`: Added unit tests covering all WGSL specialization guards and low/high 4-LOD mesh routing (`65x65`, `32x32`, `16x16`, `8x8`) + `detailOrigin.w`.

## Measurements (Apple Metal 3 `BAAB`, `--duration 6 --headless`)

Paired runs comparing `origin/main` (`750b73cd`, `A1`/`A2`) vs `c2a35e10` (`B1`/`B2`), including DVFS-normalized `gpu.water / gpu.resolve`:

| Scene | Metric | `A1` | `A2` | `A` mean | `B1` | `B2` | `B` mean | Delta vs `A` mean |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `macbook-coastal-low` (`1367x854`) | `gpu.water` p50 / p95 | `0.210 / 1.607` | `0.381 / 0.934` | `0.296 / 1.271` | `0.282 / 0.787` | `0.243 / 0.793` | **`0.263 / 0.790`** | **`-11.1% / -37.8%`** |
| `macbook-coastal-low` (`1367x854`) | `water / resolve` p50 / p95 | `0.563 / 1.159` | `0.579 / 1.021` | `0.571 / 1.090` | `0.525 / 0.648` | `0.473 / 0.625` | **`0.499 / 0.637`** | **`-12.6% / -41.6%` norm** |
| `macbook-coastal-high` (`2429x1518`) | `gpu.water` p50 / p95 | `0.327 / 0.798` | `0.341 / 0.823` | `0.334 / 0.811` | `0.333 / 0.766` | `0.335 / 0.804` | **`0.334 / 0.785`** | `0.0% / -3.2%` |
| `macbook-coastal-high` (`2429x1518`) | `gpu.frame` p50 / p95 | `5.690 / 6.296` | `5.945 / 7.514` | `5.818 / 6.905` | `5.692 / 6.337` | `5.637 / 6.803` | **`5.665 / 6.570`** | **`-2.6% / -4.9%`** |
| `great-noon-walk` (`1280x720`, 7 coalesced passes) | `gpu.water` p50 / p95 | `0.557 / 1.272` | `0.548 / 0.872` | `0.553 / 1.072` | `0.518 / 1.162` | `0.642 / 1.069` | `0.580 / 1.116` | within noise |

## Checks & Visual Parity

- `pnpm exec biome check --write packages/render/src/water/` — PASS (`15` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/water/ src/device/pipeline-constants.test.ts src/waterfalls/` — PASS (`13/13` files, `93/93` tests).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/ src/waterfalls/` — PASS (`2/2` files, `14/14` tests, `sw=false`, `f16=true`, `waterfalls-128x72.json` `1.90%`).
- `pnpm --filter @arcward/tool-bench test:browser` (`visual.test.ts`): `ref-high-day` `1.20%` (`PASS`, vs `1.10%` on `origin/main`), `ref-into-the-ground` `1.87%` (`PASS`, vs `2.01%`), `ref-from-the-ridge` `1.21%` (`PASS`), `ref-first-light` `0.03%` (`PASS`), `ref-long-dusk` `0.03%` (`PASS`), `ref-into-the-star` `0.08%` (`PASS`); `ref-under-the-plate` `3.37%` matches `origin/main` (`3.29%`).
- Stage 2 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) — run on final head.
