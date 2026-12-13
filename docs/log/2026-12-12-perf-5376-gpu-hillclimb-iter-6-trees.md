# Track B GPU Auto-Research Hill-Climbing Iteration #6: `packages/render/src/trees/**` (`Refs #5376, Refs #4722`)

- **Date:** 2026-12-12
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Final Code Scope:** `0` production/test diffs vs `origin/main` — all tested hypotheses failed Design 64's `>= 2%` + non-overlapping IQR Apple Metal 3 gate and were honestly reverted, leaving this empirical ledger only (`docs/log/2026-12-12-perf-5376-gpu-hillclimb-iter-6-trees.md`).

## 1. Empirical Baseline Diagnosis (Apple Metal 3)

Full-app `tools/bench` (`durationS = 2.5`) shows `PrepassPass` + `Hi-Z` culling + `depthCompare: 'equal'` color shading already keep full-app `gpu.trees` near single-pass floor (`0.031–0.087 ms`, `< 1.5%` of total frame GPU time), while shared `gpu.prepass` (`0.92–1.42 ms`) and `gpu.shadows` (`0.14–0.28 ms`) carry the bulk of vegetation geometry/prepass work:

| Scene | `gpu.trees` p50 | `gpu.prepass` p50 | `gpu.shadows` p50 |
| --- | --- | --- | --- |
| `macbook-coastal-high` (`2429x1518`) | `0.0310 ms` | `0.9235 ms` | `0.1435 ms` |
| `ref-high-day` (`1280x720`) | `0.0545 ms` | `1.4165 ms` | `0.2505 ms` |
| `great-forest-walk` (`960x540`) | `0.0815–0.0870 ms` | `1.1220 ms` | `0.2800 ms` |

## 2. Hill-Climbing Log (All Hypotheses Evaluated via Paired Metal 3 `ABBAABBA` & Reverted)

| Iter | Hypothesis | `workbench/trees.html` (`ABBAABBA`) | Full-App `tools/bench` (`ABBAABBA`) | Verdict |
| --- | --- | --- | --- | --- |
| **H1 + H2** | Hardware `subgroups` 2-round wave-aggregated bucket compaction (`csScatter` / `csShadowScatter` via `workgroupUniformLoad` + `subgroupMin`/`Add`/`ExclusiveAdd`/`Or`, `cullUsingSubgroups === true` & `0.0000%` parity in `subgroups.browser.test.ts` + `15/15` tree browser pass) + native `tf16` `rawNdotL`/wrap in `lighting.ts` | `orbital-low-walk` (`1080p`): `2.7109 -> 2.7197 ms` (`+0.74%` `/ gpu.terrain`, `2/4` wins); `great-high-walk` (`1080p`): `2.7738 -> 2.7454 ms` (`-1.18%` `/ gpu.terrain`, `4/4` wins, `< 2%`); `great-high-200m` (`1080p` still): `4.0360 -> 3.4643 ms` (`-3.87%` norm, `3/4` wins, overlapping IQRs); `orbital-high-20m` (`1080p` still): `2.9004 -> 2.2689 ms` (`-2.11%` norm, `3/4` wins, overlapping IQRs); `great-1440p-200m` (`1440p` still): `3.7652 -> 3.4368 ms` (`+0.67%` norm, `2/4` wins, overlapping IQRs) | `great-forest-walk`: `gpu.trees` `0.0815 -> 0.0875 ms` (`+7.4%` raw regression, `0/4` wins); `ref-high-day`: `0.0565 -> 0.0570 ms`; `macbook-coastal-high`: `0.0310 -> 0.0310 ms` | **REVERTED** (`csCount` already coalesces in workgroup SRAM; `csScatter`'s `36` cross-lane subgroup shuffles + `workgroupUniformLoad` exceed scalar `atomicAdd` on moderate mixed-species forest chunks) |
| **H2-only** | `lighting.ts` native `tf16` `rawNdotL`, `ndotlH`, `wrapLeafH`, `litTermH` inside `shadeTreeLit` | `great-1080p-200m` (`1080p` still): `4.1687 -> 4.1806 ms`, `/ gpu.terrain` `0.9987 -> 1.0016` (`2/4` wins, overlapping IQRs) | — | **REVERTED** (`shadeTreeLit` already executes hot lighting terms in `tf16`; zero measurable change) |
| **H3** | Minimal-varying `vsPrepassOpaque` (`7` vs `13` interpolants, skipping `palette` & `leafCellAndKeep` for `#meshOpaquePrepassPipeline`) + `if (seasonLeaf() < 0.999)` fast-guard before `impostorSeasonKeep` divide/UBO load (`impostor-draw.wgsl` + `pass.ts`) | `great-1080p-200m` (`1080p` still): `4.0365 -> 4.1853 ms`, `/ gpu.terrain` `0.9986 -> 0.9987` (`3/4` wins, overlapping IQRs) | `great-forest-walk`: `gpu.prepass` `1.1220 -> 1.1265 ms` (`2.4525 -> 2.3793` `/ gpu.resolve`, `-2.98%`, `3/4` wins, `iqrNonOverlapping=false`), `gpu.trees` `0.0870 -> 0.0855 ms` (`2/4` wins); `ref-high-day`: `gpu.prepass` `1.4165 -> 1.3800 ms` (`5.5530 -> 5.3886` norm, `3/4` wins, `iqrNonOverlapping=false`), `gpu.trees` `0.0545 -> 0.0530 ms`; `macbook-coastal-high`: `gpu.prepass` `0.9235 -> 1.0285 ms` (`1.2022 -> 1.1809` norm, `3/4` wins, `iqrNonOverlapping=false`) | **REVERTED** (directional `3/4` `/ gpu.resolve` prepass wins, but overlapping IQRs fail Design 64's `iqrNonOverlapping = true` gate and full-app `gpuSumMedMs` was flat `6.744 -> 6.747 ms`) |

## 3. Conclusion & Hygiene

- With `PrepassPass` HSR, `Hi-Z` culling, `depthCompare: 'equal'` shading, `IMP_ALLOW_CLOSE_NORMAL`, and indexed 4-corner impostor quads already landed on `main`, `packages/render/src/trees/**` is already near the Metal 3 hardware floor in full-app scenes (`0.031–0.087 ms` `gpu.trees`).
- All code and test edits under `packages/render/src/trees/` were cleanly reverted back to `origin/main` (`0` code/test delta).
