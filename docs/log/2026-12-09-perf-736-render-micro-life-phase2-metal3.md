# 2026-12-09 — Phase 2 Apple Metal 3 Optimization: `MicroLifePass` (`Refs #736, #2280`)

**Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
**Branch:** `antigravity/perf-736-render-micro-life-phase2-metal3`

## Scope (`owns`)

- `packages/render/src/micro-life/micro-life.wgsl`
- `packages/render/src/micro-life/pass.ts`
- `packages/render/src/micro-life/pass.test.ts`
- `docs/log/2026-12-09-perf-736-render-micro-life-phase2-metal3.md`

## What Was Done & Ablation Evidence (Real Apple Metal 3)

Baseline GPU profiling across 7 rounds (`N=256..512` instanced draws per CB, pre-warmed, alternating ABBA rounds) established that `MicroLifePass` (384 instanced HDR billboards) already executes in **`1.29–2.15 us` (`0.00129–0.00215 ms`)** on Apple Metal 3:

1. **Accepted — Pipeline specialization `override`s + `@interpolate(flat) color`:**
   - Added `override ML_HAS_POLLEN: bool = true;`, `override ML_HAS_FIREFLY: bool = true;`, and `override ML_HAS_DEBRIS: bool = true;` in `micro-life.wgsl` to dead-strip inactive population branches and gate debris stretch/rotation (`cos`/`sin`) via `ML_HAS_DEBRIS && shape > 0.5`.
   - Marked `@location(1) @interpolate(flat) color: vec3<f32>` in `VOut` (eliminating per-fragment perspective-correct barycentric interpolation of constant particle RGB color while preserving the 4-attribute `VOut` layout, which outperformed packing into `vec4<f32>` on Metal 3).
   - Added an 8-slot non-blocking async pipeline specialization cache (`#specPipes` / `#specPending`) in `pass.ts` backed by `createSharedColorPipelines`: `init()` eagerly compiles only default slot `7` (`1,1,1`), non-default species combinations compile lazily on first active frame while falling back to slot `7` (`0` frame hitches, `0` steady-state `encode()` heap allocations, `#initToken` preemption on `destroy()`, and sync `createRenderPipeline` fallback preserved).
2. **Rejected via Metal 3 ABBA + `rgba16float` parity:**
   - **`shader-f16` fragment precision (`v3_spec_fsf16`):** caused `17..356` `gt1e3` `rgba16float` diffs (`maxAbs = 0.007813`) in HDR particle bloom energy.
   - **`#5060` `FRAGMENT`-only `depthTex` (removing coarse `vs` center depth cull):** in paired multi-pass `[heavy depth+color pass -> MicroLifePass]` TBDR measurement (`ablate-ml-r6.mjs`), moving `depthTex` reads to `FRAGMENT`-only inflated `mlMs` from `0.0274 ms -> 1.6224 ms` (`1440p_daylight`) and `e2eMs` from `0.4106 ms -> 1.7035 ms` (`+314.87%` daylight / `+326.31%` night). Keeping the coarse `vs` center `textureLoad` cull (`VERTEX | FRAGMENT`) is strictly retained.
   - **Algebraic divisor/branch rewrites (`invBoxXY`/`invBoxZ` + `dist2` branching):** regressed `+5.86%` (`1440p_night`) and `+6.94%` (`1440p_twilight_all`) and introduced `maxAbs = 0.000183` float drift on Metal 3.

## Final Measurements (`verify-ml-final.mjs`, Apple Metal 3 vs `origin/main`)

`N=512` draws/CB, pre-warmed `128`-draw prefix, `24` alternating ABBA rounds, `errors: []`:

| Scene | `specConstants` (`P/F/D`) | Baseline (ms) | Final (ms) | Median Delta | Paired Delta | `bitDiffs` / `gt1e3` (`rgba16float`) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `1440p_daylight_calm` | `1 / 0 / 1` | `0.00138` | `0.00138` | `-0.02%` | `-2.06%` | `0` / `0` (`maxAbs=0`) |
| `1440p_daylight_gust` | `1 / 0 / 1` | `0.00142` | `0.00146` | `+2.76%` | `+2.98%` | `0` / `0` (`maxAbs=0`) |
| `1440p_night_calm` | `0 / 1 / 1` | `0.00213` | `0.00196` | **`-7.77%`** | **`-7.63%`** | `0` / `0` (`maxAbs=0`) |
| `1440p_twilight_all` | `1 / 1 / 1` | `0.00215` | `0.00217` | `+0.96%` | `-0.16%` | `0` / `0` (`maxAbs=0`) |
| `1080p_daylight_gust` | `1 / 0 / 1` | `0.00129` | `0.00131` | `+1.36%` | `+0.74%` | `0` / `0` (`maxAbs=0`) |

- **SwiftShader software adapter parity (`verify-ml-final.mjs --swift`):** `errors: []`, **`bitDiffs: 0` / `gt1e3: 0` / `maxAbs: 0`** across all 5 scenes.

## Verification

- `npx biome check packages/render/src/micro-life/pass.ts packages/render/src/micro-life/pass.test.ts` — `PASS` (`0` errors)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — `PASS` (`0` errors)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/micro-life/` — `2/2` files, `11/11` tests `PASS`
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/micro-life/pass.browser.test.ts` — `1/1` file, `3/3` tests `PASS` (`[micro-life] warm frame CPU best=0.220 ms`, budget `0.5 ms`)
- `node tools/check/src/cli.ts` — `repo checks passed`
- `pnpm --filter @arcward/web build` — `PASS`
