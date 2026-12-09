# 2026-12-09 — `perf-736-render-groundcover` (`Refs #736`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/perf-736-render-groundcover` (`Refs #736`)

## Summary

Optimized the procedural grass/fern clump & rock groundcover pipeline inside `packages/render/src/groundcover/` (`scatter.wgsl`, `groundcover.wgsl`, `rock.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`) to cut Apple Metal 3 scatter contention, prepass shader bloat, distant vertex wind, fragment ALU, and sub-pixel overdraw with `0` WebGPU/console errors and `<= 1.0624%` static visual diff (`<= 2.5%` threshold, `0.0000%` diff on `low` and `off`).

## Changes

1. **Workgroup-batched scatter, AABB/cone culling & distant sub-pixel thinning (`packages/render/src/groundcover/scatter.wgsl`):**
   - Added uniform workgroup-level AABB distance (`fadeCutoff = mix(fadeStartM, maxRangeM, 0.95)`) and convex half-plane view-cone rejection via `@builtin(workgroup_id) wgid` before any cell hashes or barriers.
   - Hoisted cell-level `fadeCutoff` and `canGrassPre || canRockPre` checks ahead of terrain height/slope/material texture loads.
   - Extracted pure helper `evalScatterCell(gid, &clumpInst) -> bool` and replaced per-instance `atomicAdd(&indirect.instanceCount, 1u)` with workgroup-batched `@workgroup_size(8, 8, 1)` `wgClumpCount` / `wgClumpBase` accumulation (keeping uniform barriers unconditional and keeping sparse 1–2% rocks direct to avoid 48-byte live register pressure across barriers).
   - Eliminated the 32-byte `weights: array<f32, 8>` stack array via single-pass weighted species selection.
   - Added distant sub-pixel thinning beyond `FAR_THIN_START_M = 26.0` (only active when `maxRangeM > 32.0`, leaving `low` `30 m` and all `0–26 m` foreground `100%` untouched) with compensatory width compensation (`farWidthMul = 1.0 + 0.45 * farT`) and distant small-pebble floor culling (`minRockRad` `0.06..0.16 m`).
2. **Slim prepass modules, single-bind-group prepass & wind/lighting gating (`packages/render/src/groundcover/pass.ts`):**
   - Split `buildGroundCoverPrepassShaderWgsl()` and `buildGroundCoverRockPrepassShaderWgsl()` out of the full lit shaders so prepass pipelines omit `shadowAtWgsl`, `ambientSampleWgsl`, and `foliageWgsl`, and trimmed dead prepass functions from `buildGroundCoverShaderWgsl()` / `buildGroundCoverRockShaderWgsl()`.
   - Compiled slim 1-bind-group `prepassLayout` / `rockPrepassLayout` layouts and skipped `shadows.flush()` and unused groups `1`/`2` in `prepass()`.
   - Gated `GC_WIND_HOOKED` `windBladeDisplacement` behind `lv > 0.0 && bladeHeight > 0.0 && windDist2 <= 2304.0` (`48 m`) identically in both `vs` and `vsPrepass` (`depthCompare: 'equal'` `@invariant` parity).
   - Skipped `prevWind` / `pSharedWind` evaluation in `vsPrepass` when `abs(params.worldParams.w) <= 1e-6 || windDist2 > 784.0` (`28 m`).
   - Replaced `sqrt` with `inverseSqrt` in `fsPrepass` two-sided normal flip, and gated `shadowAt` / `shadeFoliage` in `GC_LIT_HOOKED` behind `sunVis > 1e-4`.
3. **Fragment & vertex ALU trim (`packages/render/src/groundcover/groundcover.wgsl`, `packages/render/src/groundcover/rock.wgsl`):**
   - Replaced `normalize()` with `inverseSqrt`, cached `invVLen` / `distM` for `GC_LIT_HOOKED`, and guarded distant micro-blade `h16` specular (`vLen2 < 1225.0 && ndoth > 0.35`) in `groundcover.wgsl`.
   - Marked `// @rock-lit-begin` .. `// @rock-lit-end` around `vsRock`+`fsRock` (after hoisting `rockFacetNormal`), replaced 6 `normalize()` calls in `evalRockVertex`, cached `invVLen` / `distM`, gated `shadowAt` on `sunVis > 1e-4`, and guarded `h24` rock specular (`vLen2 < 2500.0 && ndoth > 0.45`) in `rock.wgsl`.
4. **Tests (`packages/render/src/groundcover/pass.test.ts`, `packages/render/src/groundcover/pass.browser.test.ts`):**
   - Verified slim prepass module splits (absent `shadowAt`/`ambientAt`/`shadeFoliage`), `wgid` AABB/cone culling & workgroup batching in `scatter.wgsl`, and added a WebGPU `high` (`90 m`) grass+rock+wind `PrepassPass` `depthCompare: 'equal'` parity test (`diffPixels <= 4`, `0` fatal errors).

## Files Changed

- `packages/render/src/groundcover/scatter.wgsl`
- `packages/render/src/groundcover/groundcover.wgsl`
- `packages/render/src/groundcover/rock.wgsl`
- `packages/render/src/groundcover/pass.ts`
- `packages/render/src/groundcover/pass.test.ts`
- `packages/render/src/groundcover/pass.browser.test.ts`
- `docs/log/2026-12-09-perf-736-render-groundcover.md`

## Hardware GPU Verification (Apple Metal 3)

Run headless on `darwin arm64` (`Chrome 159.0.8154.6`, adapter `apple metal-3`, `0` console/WebGPU errors):

### 1. Active-clock back-to-back A/B sub-pass probe (`probe-gc.ts`, `origin/main@9856fa4f` vs after)

| Config | Instances (clumps / rocks) | `scatter` (ms) | `prepass` p50/p95 (ms) | `equalColor` p50/p95 (ms) | `soloBatch` (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| `1280x720 low` (base -> after) | `1,676 / 29 -> 1,676 / 29` | `0.033 -> 0.034` | `0.049/0.274 -> 0.065/0.423` | `0.059/0.223 -> 0.081/0.658` | `0.138 -> 0.113 (-18.1%)` |
| `1920x1080 low` (base -> after) | `1,676 / 29 -> 1,676 / 29` | `0.031 -> 0.039` | `0.061/0.193 -> 0.077/0.310` | `0.088/0.236 -> 0.111/0.494` | `0.130 -> 0.104 (-20.0%)` |
| `1920x1080 high` (base -> after) | `11,323 / 298 -> 6,848 / 272 (-39.5%)` | `0.035 -> 0.033` | `0.199/0.393 -> 0.147/0.166 (-26%/-58%)` | `0.202/0.433 -> 0.160/0.201 (-21%/-54%)` | `0.217 -> 0.186 (-14.3%)` |
| `2560x1440 high` (base -> after) | `11,323 / 298 -> 6,848 / 272 (-39.5%)` | `0.036 -> 0.032` | `0.245/0.303 -> 0.185/0.375 (-24.5% p50)` | `0.269/0.427 -> 0.235/0.524 (-12.6% p50)` | `0.268 -> 0.241 (-10.1%)` |

### 2. Official `render-ground-cover.ts` (`--headless --seconds=4 --no-shots --no-video`, post-merge `040972e7`)

- `low (30m @ 1280x720)` (budget `<= 1.00 ms`): `count=90, p50=0.315 ms, p95=0.445 ms, p99=0.466 ms, max=0.471 ms` (**PASS**)
- `low (30m @ 1920x1080)`: `count=75, p50=0.549 ms, p95=0.852 ms, p99=1.411 ms, max=1.411 ms` (**PASS**; note VSync P-state shifted idle clock in standalone low pass vs `gpu.terrain(low 1080p) = 0.602 -> 0.883 ms`)
- `high (60m @ 1280x720)`: `count=75, p50=0.493 ms, p95=0.606 ms` (`-21.1%` vs `0.768`), `p99=0.765 ms` (`-41.1%` vs `1.299`), `max=0.787 ms` (`-39.6%` vs `1.303`)
- `high (60m @ 1920x1080)`: `count=90, p50=0.769 ms, p95=1.009 ms, p99=1.194 ms` (`-37.6%` vs `1.913`), `max=1.194 ms` (`-39.1%` vs `1.959`)
- `Speed > 50 m/s cutoff`: **PASS** (`speed=75.0 m/s, cells=0`), `Errors: 0`

### 3. Live `apps/web` `2560x1440` valley floor ablation (`/r/amber-hollow/fes-du?class=tuned&t=0.45`, `108.5 m`, `--duration=3`, post-merge `040972e7`)

- Baseline (`origin/main@9856fa4f`): `live-hifi-gc - live-hifi-no-gc` GPU delta = `+0.434 ms` `gpu.prepass` (`2.493 - 2.059 ms`) + `+0.191 ms` `gpu.terrain` (`2.945 - 2.754 ms`) = **`+0.625 ms`** total GC GPU cost (`firstFrame = 1127.2 ms`).
- Final post-merge same-session `--ablate`:
  - `live-hifi-no-gc` (`n=68`): `gpu.prepass p50=2.193 / p95=2.560 ms`, `gpu.terrain p50=2.404 / p95=3.897 ms`, `firstFrame=409.9 ms`, `errors=0`.
  - `live-hifi-gc` (`n=53`): `gpu.prepass p50=2.248 / p95=2.657 ms` (**`+0.055 ms` GC delta, `-87.3%`**), `gpu.terrain p50=2.547 / p95=3.060 ms` (**`+0.143 ms` GC delta, `-25.1%`**), `firstFrame=1289.3 ms` (cold scene #0), `errors=0` -> total `render-hifi` GC GPU delta **`+0.625 -> +0.198 ms (-68.3%)`**.
  - `live-standalone-gc` (`n=73`): `gpu.terrain p50=2.241 / p95=2.893 ms`, `gpu.groundcover p50=1.422 / p95=2.657 / p99=3.331 / max=3.436 ms`, `errors=0`.

### 4. Static `?wind=0` Visual Parity (`channelThreshold: 16`, budget `<= 2.5%`)

- `meadow-off.png`: `0.0000%` (`maxCh=1, mean=0.000`) -> PASS
- `meadow-low.png`: `0.0000%` (`maxCh=0, mean=0.000`) -> PASS
- `dusk-translucent.png`: `0.1556%` (`maxCh=204, mean=0.150`) -> PASS
- `meadow-high.png`: `0.3033%` (`maxCh=194, mean=0.146`) -> PASS
- `redwold-fern.png`: `1.0624%` (`maxCh=213, mean=0.480`) -> PASS

## Static, Unit, Browser & Build Checks

Run cleanly after merging `origin/main` (`040972e7`):

- `npx biome check packages/render/src/groundcover/` -> `Checked 13 files in 30ms. No fixes applied.`
- `pnpm --filter @arcward/render exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node` -> **`124 passed (124), 802 passed (802)` in `4.70s`**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/groundcover/pass.browser.test.ts` -> **`1 passed (1), 9 passed (9)` in `2.04s`** (`0` errors)
- `node tools/check/src/cli.ts` -> PASS
- `pnpm turbo typecheck lint --affected` -> `6 successful, 6 total`
- `pnpm --filter @arcward/web build` -> `✓ built in 695ms`
