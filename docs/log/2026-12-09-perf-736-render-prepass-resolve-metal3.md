# 2026-12-09 — `ResolvePass` (`csResolve`) Real Apple Metal 3 Optimization (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, agent `render-terrain`)
- **Branch:** `antigravity/perf-736-render-prepass-resolve-metal3` (branched from `origin/main` at `2d07f5ec`)
- **Owned Scope:** `packages/render/src/resolve/{pass.ts,resolve.wgsl,resolve-compute.wgsl,pass.test.ts}` and this log (`0` edits to `prepass/`, `post/`, `terrain/`, `reflections/`, `trees/`, `water/`, `groundcover/`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## Investigation (`PrepassPass` vs `ResolvePass`)

1. Audited `packages/render/src/prepass/pass.ts`: `PrepassPass` only orchestrates `prepass.opaque` and conditional `prepass.waterSurface` render passes across external sub-drawers (`terrain/`, `trees/`, `groundcover/`, `water/`), with zero WGSL shaders and zero per-frame allocations inside `prepass/`. Focus stayed cleanly in `packages/render/src/resolve/`.
2. In `ResolvePass` (`csResolve`, `@workgroup_size(8, 4, 1)`), real Apple Metal 3 timestamp profiling isolated three bit-exact improvements:
   - **Async pipeline specialization (`pass.ts` `#csResolveFor`, `resolve.wgsl` `R_USE_SPEC` / `R_NEED_RESET` / `R_SCALE_ONE`):**
     - `init()` keeps compiling the exact 2 baseline compute pipelines (`csResolve`, `csUpscale`) with `R_USE_SPEC = false` (dynamic uniforms, safe frame-0 fallback and sync-device mock fallback).
     - On steady-state `!needReset` frames when `createComputePipelineAsync` is present, `#csResolveFor` asynchronously compiles and caches up to 1–2 specialized `csResolve` pipelines keyed by `(hasMotion, scaleOne)` with `R_USE_SPEC = 1, R_NEED_RESET = 0, R_SCALE_ONE = 1|0` and `destroy()`-safe `#initGen` cancellation.
     - **Hybrid `hasMotion` handling:** When a `motion` target is bound (`t.views.motion !== undefined`, default on `/` and `ResolveHarness` `motion: 'mover'`), `RESOLVE_COMPUTE_MOTION_WGSL` replaces `if (params.mode.y <= 0.5)` with `if (true)` so Metal 3 schedules the `motionTex` load directly without guarding on a uniform compare. When `t.views.motion === undefined`, keeping `if (params.mode.y <= 0.5)` avoids a `+6.09..+6.76%` Metal 3 regression and `9,793` `bitDiffs` observed when `if (false)` constant-folded away `if (!hasMotion)` (`maxAbs = 0.050781`).
   - **Early `sceneColor` + `sceneDepth` + `motionTex` fetch batching (`resolve-compute.wgsl`):** Issues the 7 raw `textureLoad(sceneColor, ...).rgb` fetches, the 5 `sceneDepth` dilation loads, and the `motionTex` load before running the 7 `toWorkFast(...)` conversions and `m1`/`m2`/`lo`/`hi` reductions so Metal 3 overlaps texture fetch latency with neighborhood ALU.
   - **Row-2-free `reprojectFromMatrices` (`resolve.wgsl`):** Drops computing unused `prevViewProj` row 2 (`cz`) since `reprojectFromClip` only consumes `cx`, `cy`, and `cw` (preserving exact `rgba16float` output).

## Rejected Approaches (Measured on Apple Metal 3 & Parity Checked)

- **2 pixels/thread horizontal reuse (`16x4`):** Regressed `p10` `+9.0%` at `1440p` (`0.5784 -> 0.6306 ms`) from VGPR pressure and caused `590` `> 1e-3` channel diffs.
- **Sky `depth == 0.0` `invViewProj[2]` branch:** Non-exact (`4,671` `> 1e-3` channel diffs, `maxAbs = 0.0693`) and slower `p50`.
- **Running `sceneDepth + motionTex + reproject` completely before `sceneColor` 7-tap loads:** Regressed `p10` `+4.8%..+5.3%` (`0.5779 -> 0.6056 ms`).
- **Replacing `if (params.mode.y <= 0.5)` with `if (false)` when `motion` target is absent:** Regressed `p10` `+6.09%..+6.76%` (`0.5106 -> 0.5417 ms`) and caused `9,793` `bitDiffs` (`maxAbs = 0.050781`) due to compiler fast-math contraction across un-scoped `reprojectFromMatrices`.

## Real Apple Metal 3 Measurements & Parity (`apple / metal-3`)

### 1. Live `ResolvePass` (`switchedToSpecialized: true`) vs `origin/main` Interleaved ABBA (`n = 128`, `errors = []`)

Command: `ablate-resolve-final.mts` (`16` batches × `8` ABBA reps after 24 warmup frames on `ResolveHarness`):

| Case | `origin/main` p10 / p50 (ms) | Branch p10 / p50 (ms) | Delta p10 / p50 | `rgba16float` Parity (`bitDiffs` / `maxAbs`) |
| --- | --- | --- | --- | --- |
| `2560x1440_s1_walk_m_mover` | `0.5763` / `0.5855` | `0.5412` / `0.5461` | **`-6.09%` / `-6.73%`** | **`0` / `0`** |
| `2560x1440_s1_walk_m_none` | `0.5113` / `0.5141` | `0.5069` / `0.5112` | **`-0.86%` / `-0.56%`** | **`0` / `0`** |
| `2560x1440_s1_still_m_mover` | `0.4739` / `0.4780` | `0.4446` / `0.4482` | **`-6.18%` / `-6.23%`** | — |
| `1920x1080_s0.75_walk_m_mover` | `0.3374` / `0.3422` | `0.3175` / `0.3214` | **`-5.90%` / `-6.08%`** | **`0` / `0`** |

*(Wait-for-async-compile timing check: when `ablate-resolve-final.mts` did not wait between fast GPU-empty warmup frames `0..29` on first cold compile, `2560x1440_s1_walk_m_mover` still dispatched the fallback pipeline (`0.5399 vs 0.5405 ms`, `bitDiffs: 0`); awaiting 80 ms on frame 1 confirmed `switchedToSpecialized: true` across all 4 cases.)*

### 2. Metal 3 Browser Tests & `render-taa` GPU Check

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts`: **2/2 files, 15/15 tests PASS (`5.74s`)** on `apple metal-3` (`still scale 1/0.75/0.6`, `moving scale 1/0.6`, `moving ball`, `star disc` brightest `143.1`, `1,000 m rebase <= 0.01 px`).
- `node tools/bench/gpu-checks/render-taa.ts --headless --no-shots --seconds=2`:
  - `Integrated ref-first-light walk (2 s, laptop tier, ?flags=taa,render-hifi)`: `gpu.resolve` `count=62`, `p50=0.330 ms`, `p95=0.424 ms`, `max=0.488 ms`, `Errors reported: none`.

## Verification

- `pnpm exec biome check packages/render/src/resolve/ docs/log/2026-12-09-perf-736-render-prepass-resolve-metal3.md`: clean (`13` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: clean
- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/ src/prepass/`: **5/5 files, 57/57 tests PASS (`2.16s`, `0` raw `performance.now()`)**
- `pnpm --filter @arcward/render exec vitest run --project node`: **152/153 files, 1000/1001 tests PASS** (sole failure is pre-existing `src/groundcover/pass.test.ts:455` at base `origin/main@2d07f5ec`)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`
- `pnpm --filter @arcward/web build`: **PASS (`built in 2.43s`, 893 modules)**
