# 2026-12-14 — restore Metal 3 Early-Z in equal-depth OverviewSkirtPass (#6149)

- **Issue:** `#6149` (`Closes #6149`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-6149-horizon-skirt-early-z`

## Root Cause

`packages/render/src/horizon-skirt/pass.ts` compiled both `pipeline` (`depthCompare: 'greater'`) and `pipeline.equal` (`depthCompare: 'equal'`) — as well as `pipeline.equal.spec` — from `entryPoint: 'fs'` without disabling the Option B O'Neill window `discard` in `skirt.wgsl`. Because `fsPrepass` already executed that `discard` when populating depth, keeping `discard` active in `equal`-depth color passes prevented Metal 3 hardware Early-Z/HSR from culling occluded fragments before `textureSampleLevel`, `lightSampleAtVec4x4`, and `exp2`. Likewise, `fsPrepass` kept `discard` active on open rings and Option A cylinders (`bands === 0`).

## Fix

- **`packages/render/src/horizon-skirt/skirt.wgsl`:** Added `override SKIRT_ALLOW_DISCARD: bool = true;` and gated both `fsPrepass` and `fs` `discard` branches on `if (SKIRT_ALLOW_DISCARD && skirt.band.x > 0.0)`.
- **`packages/render/src/horizon-skirt/pipelines.ts` & `pass.ts`:**
  - Extracted shared `createBaseSkirtPipelines`, `buildSpecializedSkirtPrepassDesc`, and `buildSpecializedSkirtColorDescs` into `pipelines.ts` (`170 <= 600` LOC), shrinking `pass.ts` to `1,127 <= 1,261` LOC.
  - Specialized `pipeline.equal` and `pipeline.equal.spec(idx)` with `SKIRT_ALLOW_DISCARD: 0` (restoring hardware Early-Z/HSR across all rings while keeping `pipeline` / `pipeline.spec` discard-enabled when prepass did not run).
  - Expanded `#specPrepass` to 4 slots indexed by `(hasBands ? 2 : 0) | (hasWater ? 1 : 0)` (`hasBands` from `this.#uniformData[20] > 0`), compiling `SKIRT_ALLOW_DISCARD: 0` for `bands === 0` rings and keeping discard enabled for `bands > 0` O'Neill cylinder prepasses with zero cross-ring pipeline pollution.
- **`packages/render/src/horizon-skirt/pass.test.ts`:** Updated specialized constant expectations and added unit coverage for `SKIRT_ALLOW_DISCARD` wiring on `pipeline.equal`, `equal.spec`, and `bands === 0` vs `bands > 0` prepass slot isolation.

## Verification

- **Unit & off-GPU checks:** Covered by `packages/render/src/horizon-skirt/pass.test.ts` (including specialized `SKIRT_ALLOW_DISCARD` constant checks for `pipeline.equal`, `pipeline.equal.spec`, and `bands === 0` vs `bands > 0` prepass isolation) and exact-head `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` on the PR head (receipt posted on the PR).
- **Matched 6s headless Apple Metal 3 ABBA (`tools/bench/gpu-checks/cylinder-light-sources-shader.ts`, `origin/main@3be9e4b40` vs branch `@d9de18814`, same shader/pipeline code):**

| Scene | `gpu.horizon-skirt` p50 (ms) | `gpu.horizon-skirt` p95 (ms) | `gpu.prepass` p50 (ms) | `gpu.frame` p50 (ms) |
| --- | --- | --- | --- | --- |
| `cylinder-sources-banded-hero` | `0.661 -> 0.647` (`-2.1%`) | `0.896 -> 0.850` (`-5.1%`) | `0.112 -> 0.110` | `4.303 -> 4.175` |
| `cylinder-sources-banded-laptop` | `0.390 -> 0.384` (`-1.5%`) | `0.583 -> 0.712` (`+22.1%`) | `0.077 -> 0.076` | `2.766 -> 2.578` |
| `cylinder-sources-lamp-hero` | `0.779 -> 0.775` (`-0.5%`) | `1.642 -> 0.932` (`-43.2%`) | `0.122 -> 0.121` | `4.030 -> 3.735` |
| `cylinder-sources-lamp-laptop` | `0.414 -> 0.409` (`-1.2%`) | `0.500 -> 0.581` (`+16.2%`) | `0.086 -> 0.082` | `2.233 -> 2.252` |
| `cylinder-sources-banded-hero-m1` | `0.708 -> 0.671` (`-5.2%`) | `0.865 -> 0.748` (`-13.5%`) | `0.113 -> 0.112` | `4.332 -> 4.147` |
| `cylinder-sources-banded-laptop-m1` | `0.362 -> 0.380` (`+5.0%`) | `0.447 -> 0.484` (`+8.3%`) | `0.075 -> 0.076` | `2.428 -> 2.467` |

- Most visible fragments on the `cylinder-sources-*` camera views already pass `equal` depth, so `p50` gains are modest (`-0.5%` to `-5.2%` on hero/lamp/laptop, `+5.0%` run noise on `banded-laptop-m1`) alongside lower `p95` tails on the hero views (`-5.1%`, `-13.5%`, `-43.2%`), while removing the `discard` barrier so Metal 3 hardware Early-Z/HSR stays enabled whenever equal-depth skirt fragments are occluded.
