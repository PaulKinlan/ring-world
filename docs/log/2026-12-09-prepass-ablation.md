# Log: `gpu.prepass` Apple Metal 3 Participant Ablation (`Refs #794`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/docs-prepass-ablation`
- **Issue:** `Refs #794` (follow-ups `#1632`, `#1633`)

## Summary

Ran an empirical Apple Metal 3 ablation (`Chrome 159.0.8154.6`, headless Metal 3, `1920x1080`, `quality: 'high'`, `durationS: 1`, `0` errors) across `ref-into-the-ground`, `great-forest-walk`, and `river-noon` to separate `PrepassPass` (`packages/render/src/prepass/pass.ts`) own overhead from each participant render pass inside `gpu.prepass` (`0.400 ms` budget in `GPU_PASS_BUDGETS_MS`).

**Key Finding:**
- `PrepassPass` (`packages/render/src/prepass/pass.ts`) contains zero WGSL shaders and zero draw calls; its own attachment-clear/store/descriptor overhead measures only **`0.067 ms`** (`ref-into-the-ground`) to **`0.085 ms`** (`great-forest-walk`) at `1080p` high (`~17–21%` of the `0.400 ms` budget).
- Essentially **100% of the budget overrun** (`1.335–1.825 ms` vs `0.400 ms`) lives outside `packages/render/src/prepass/**` in two participant passes:
  1. **`TerrainPass.prepass()` (`packages/render/src/terrain/pass.ts:238-348, 948-966` + `terrain-material.wgsl:762`):** **`+1.078 ms` (`no-surfaces`) + `+0.222 ms` (`surfaces`) = `+1.300 ms`** on `ref-into-the-ground`, and **`+1.263 ms`** on `great-forest-walk` — filed as `#1632`.
  2. **`WaterPass.prepass()` (`prepass.waterSurface`, `packages/render/src/water/pass.ts:739-778` + `water.wgsl:381-447`):** **`+0.407 ms`** on `river-noon` and **`+0.458 ms`** on cliff-facing `ref-into-the-ground` (and `-0.434 ms` / `-0.551 ms` in single-flag knockouts) — filed as `#1633`.
  3. **`GroundCoverPass` + `TreePass` + `OverviewSkirtPass` + `DiggingPass` combined:** **`~0.00 ms`** incremental net delta when terrain is present (`0.144 ms` `no-groundcover` and `0.064 ms` `no-trees` in single-flag knockouts on `ref-into-the-ground`; `0.054 ms` `no-trees` on `great-forest-walk`).

## Measurements (Apple Metal 3, `Chrome 159.0.8154.6`, `1920x1080`, `high`)

### 1. Incremental Build-up

| Scene / Variant | `gpu.prepass` p50 (ms) | `gpu.prepass` p95 (ms) | Delta p50 (ms) | Frames (`n`) | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| `ref-into-the-ground` — all participants off | 0.067 | 0.115 | — | 70 | Empty `PrepassPass` clear/store overhead |
| `ref-into-the-ground` + `terrain` (`no-surfaces`) | 1.145 | 1.522 | +1.078 | 71 | `vsPrepass` + base `fsPrepass` (65x65 fine tiles) |
| `ref-into-the-ground` + `terrain` (`surfaces` on) | 1.367 | 1.702 | +0.222 | 69 | Adds `evaluateTerrainSurfacePrepassGrad` |
| `ref-into-the-ground` + `water` (`waterSurface`) | 1.825 | 1.974 | +0.458 | 69 | Full-res `prepass.waterSurface` pass (`r32float` + `rgba8unorm`) |
| `ref-into-the-ground` + `gc`, `trees`, `skirt`, `digging` | 1.822 | 1.894 | -0.003 | 68 | Near-zero net impact after Early-Z / existing occlusion |
| `great-forest-walk` — all participants off | 0.085 | 0.342 | — | 72 | Empty `PrepassPass` clear/store overhead |
| `great-forest-walk` + `terrain` (`surfaces` on) | 1.348 | 1.692 | +1.263 | 69 | Dominant cost is `TerrainPass.prepass()` |
| `great-forest-walk` — full M1.5 stack (`wat=0`) | 1.335 | 1.390 | -0.013 | 67 | `trees` + `groundcover` + `skirt` net zero delta |
| `river-noon` — `terrain` only | 1.269 | 1.605 | — | 70 | Base `TerrainPass.prepass()` (`gpu.terrain=2.794`) |
| `river-noon` + `water` (`waterSurface`) | 1.676 | 1.782 | +0.407 | 69 | `prepass.waterSurface` cost |

### 2. Single-Flag Knockouts

| Scene / Knockout Flag | `gpu.prepass` p50 (ms) | `gpu.prepass` p95 (ms) | Delta vs base p50 (ms) | Frames (`n`) |
| --- | ---: | ---: | ---: | ---: |
| `ref-into-the-ground` — base (`digging`) | 1.880 | 3.060 | — | 53 |
| `ref-into-the-ground` — `no-surfaces` | 1.573 | 2.352 | -0.307 | 69 |
| `ref-into-the-ground` — `no-groundcover` | 1.736 | 2.181 | -0.144 | 68 |
| `ref-into-the-ground` — `no-trees` | 1.816 | 1.897 | -0.064 | 69 |
| `ref-into-the-ground` — `no-skirt` | 1.821 | 1.892 | -0.059 | 68 |
| `ref-into-the-ground` — `no-water` | 1.329 | 1.601 | -0.551 | 68 |
| `ref-into-the-ground` — `no-digging` | 2.025 | 2.978 | +0.145 | 67 |
| `ref-into-the-ground` — `no-terrain` | 0.339 | 0.454 | -1.541 | 70 |
| `great-forest-walk` — base (`high`) | 1.335 | 1.389 | — | 63 |
| `great-forest-walk` — `no-trees` | 1.281 | 1.568 | -0.054 | 67 |
| `great-forest-walk` — `no-groundcover` | 1.339 | 1.438 | +0.004 | 67 |
| `great-forest-walk` — `no-surfaces` | 1.360 | 2.015 | +0.025 | 69 |
| `river-noon` — base (`high`) | 1.682 | 1.756 | — | 68 |
| `river-noon` — `no-water` | 1.316 | 1.944 | -0.366 | 69 |
| `river-noon` — `no-reflections` | 1.248 | 1.376 | -0.434 | 68 |
| `river-noon` — `no-groundcover` | 1.748 | 2.015 | +0.066 | 69 |

## How Reproduced

Executed via Playwright `runBenchmarks` (`tools/bench/src/runner.ts`, `headless: true`, `viewport: { width: 1920, height: 1080 }`, `durationS: 1`) against `tools/bench/scenes/{ref-into-the-ground,great-forest-walk,river-noon}.ts` with per-pass `no-*` feature flags (`river-noon` queried without its inline `?flags=render-water` so `no-render-water` suppresses default flags cleanly).

## Scope Note

Per task scope (`packages/render/src/prepass/**` + `docs/log/`), no code edits were made to `packages/render/src/prepass/pass.ts` because `PrepassPass` itself contributes only `0.067–0.085 ms`; the genuine optimization work belongs to `TerrainPass.prepass()` (`#1632`) and `WaterPass.prepass()` (`#1633`).
