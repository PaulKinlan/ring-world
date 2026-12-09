# ReflectionsPass Phase 2 Metal 3 Optimization Log (Refs #736)

- **Tool / Model:** Antigravity (`light`, `[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/perf-736-render-reflections-phase2-metal3` (from `origin/main@b5ddddda`)
- **Scope:** `packages/render/src/reflections/{pass.ts,ssr.ts,ssr.wgsl,pass.test.ts,ssr.test.ts}`

## Summary of Changes

1. **Dry-frame steady-state fast skip & 1/8th `wetOnly` classification (`pass.ts`, `ssr.ts`):**
   - Added `hasWaterSurface` to `ReflectionsPass` SSR prepare options and `SsrEngine.canSkipDryFrame(...)`. When `hasWaterSurface === false`, water targets/tileState have already been cleaned (`!#waterDirty`), and `#wetDryStreak >= 2`, non-polling frames (`(frameIndex & 7) !== 0`) skip `ssr.prepare`, `clearWetFlag`, classify, compute SSR/resolve, `readbackWetFlag`, and `encodeWetComposite` (still executing pending `probe.encodeIntoPass` if needed).
   - Added `wetOnly = sp.tile.w > 1.5` (`tile.w = 2`) in `SSR_CLASSIFY_WGSL` (`csClassifyTiles`) to gate `waterSurface` reads and water indirect counters on dry-frame 1/8th wet polling frames (`!waterActive && !#waterDirty`), and gated `encodeIntoPass` water dispatches on `#waterActive || #waterDirty`.
2. **Specialized same-res water SSR pipelines (`ssr.ts`, `ssr.wgsl`):**
   - Added `override SSR_SAME_RES: bool = false;` to `ssr.wgsl` and cached specialized pipelines in `SsrEngine.#getWaterPipe(mode, this.#sameRes)` for `csWaterSsr`, `csWaterSsrQuarter`, and `csWaterSsrChecker`.
   - When `SSR_SAME_RES` is true, `evalWaterSsrPixel` and `traceQuarterWaterTexel` bypass UV-to-`sceneSize` floating-point coordinate conversion (`scenePx = vec2<i32>(reflPx)` / `picked`), and `traceQuarterWaterTexel` skips redundant candidate `k == j` texture loads.
   - Added early `wetness * (1.0 - roughness * 0.75) <= 0.002` exit in `csWetOpaqueSsr` before loading `depthTex` and unprojecting.
   - Note: ABBA testing confirmed `SSR_USE_HIZ` / `SSR_USE_WATER_DEPTH` specialization overrides regressed `lake_low` on Metal 3 (`+6%..+16%`), and recomputing `sPrev` inside `traceSsr` caused 1-ULP diffs; both were rejected.
3. **`csResolveQuarter` `textureGather` + early dry zero-out (`ssr.ts`):**
   - Bound `@binding(7) var nearestSampler: sampler` in `resolveLayout` / `makeResolveBg`.
   - For `!allWater && sameSize`, `csResolveQuarter` loads the 2x2 `waterSurface.a` mask via a single `textureGather(3, waterSurface, nearestSampler, gUv)` (`.w/.z/.x/.y`), exits early storing four zeros when `!(w00 || w10 || w01 || w11)`, simplifies `puv00..puv11` bounds check to `all(puv00 >= vec2<f32>(0.0)) && all(puv11 <= vec2<f32>(1.0))`, and shares the single `if (doTemp)` `boxMin`/`boxMax`/`motion` block with straight-line `prevTex` loads (`select(vec4<f32>(0.0), o*, w*)`).
4. **Tests (`pass.test.ts`, `ssr.test.ts`):**
   - Added Node unit tests for `canSkipDryFrame`, dry-frame fast skip and 1/8th `wetOnly` polling transition + re-entering water, `SSR_SAME_RES`, `wetOnly` classify gate, and `csResolveQuarter` `textureGather` / early zero-out / bounds check.

## Measurements (Apple M4 Pro Metal 3 + SwiftShader)

### Isolated Metal 3 ABBA (`--mode=abba --batch=16 --quartets=3`, GPU timestamp pass delta vs `origin/main@b5ddddda`)

| Preset | Base p50 (ms) | Branch p50 (ms) | Delta (p50 / p25) | Parity (`rgba16float` `bitDiffs` / `maxAbs`) |
| --- | ---: | ---: | ---: | --- |
| `dry_high_1440p` | 0.0741 | 0.0000 | **-100%** / -100% | `0` / `0` (`921,600` samples) |
| `lake_low_1080p` | 0.1070 | 0.0990 | **-7.47%** / -7.20% | `0` / `0` (`518,400` samples) |
| `lake_high_1080p` | 0.1796 | 0.1760 | **-2.02%** / -0.53% | `0` / `0` (`518,400` samples) |
| `lake_low_1440p` | 0.1599 | 0.1563 | **-2.21%** / -1.39% | `0` / `0` (`921,600` samples) |
| `lake_high_1440p` | 0.3471 | 0.3445 | **-0.77%** / -0.86% | `0` / `0` (`921,600` samples) |
| `wet_high_1440p` | 0.4659 | 0.4644 | **-0.32%** / -0.15% | `0` / `0` (`refl` & `wet`, `921,600` each) |
| `lake_notemp_1440p` | 2.2629 | 2.2729 | +0.44% / +0.44% (noise) | `0` / `0` (`921,600` samples) |

SwiftShader parity (`--swiftshader`): **`0` `bitDiffs`, `0` `gt1e3`, `maxAbs: 0`, `0` `gpuErrs`** across all 7 presets (`refl` and `wet`).

### `pnpm bench` (`--duration 4`, Apple M4 Pro Metal 3)

- `river-noon` (`low`): `gpu.reflections` p50 `0.025 -> 0.027 ms`
- `stormy-sea` (`high`): `gpu.reflections` p50 `0.114 -> 0.101 ms` (`-11.4%`), p95 `0.216 -> 0.143 ms` (`-33.8%`), p99 `0.327 -> 0.298 ms` (`-8.9%`)
- `great-noon-walk` (`high`): `gpu.reflections` p50 `0.172 ms`, p95 `0.201 ms`, p99 `0.226 ms` (baseline run did not emit `gpu.reflections`)

## Verification

- `pnpm exec biome check packages/render/src/reflections/ docs/log/2026-12-09-perf-736-render-reflections-phase2-metal3.md`: PASS (`8` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: PASS (`3/3` files, `25/25` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: `151/152` files (`996/997` tests) — single unrelated pre-existing `b5ddddda` failure in `src/groundcover/pass.test.ts:455` (fixed on `origin/main` in `bc58d698`, `#2299`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts`: PASS (`1/1` file, `4/4` tests on Apple M4 Pro Metal 3)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS (`814ms`)
