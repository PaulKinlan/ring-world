# 2026-12-12 — Track B GPU Hill-Climbing Iteration #4: `packages/render/src/ambient/**` (`Refs #5376, Refs #4722`)

- **Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-4-ambient` (off `origin/main` `a5f443d63`)
- **Author:** `[antigravity render-taa]`
- **Files owned (`5` files):** `packages/render/src/ambient/{gtao-shader.ts,gtao.wgsl,pass.ts,gtao.test.ts}` and this log (`100%` disjoint from `terrain/`, `water/`, `shadows/`, `frame/`, `groundcover/`, `atmosphere-hifi/`, `terrain-clipmap/`, `apps/web/**`).
- **Method:** `docs/design/64-perf-dashboard-and-hill-climbing.md` + `docs/reviews/2026-12-12-nextgen-webgpu-rendering-research.md` paired Apple Metal 3 `ABBAABBA` evaluation (`2560x1440` `workbench/ambient.html` `hero-1440p-orbit` + zero-DVFS lockstep GPU timestamp `ABBAABBA` across `sky=0.0` and `sky=0.35`) + `17/17` `@arcward/tool-bench` visual parity.

## 1. Hill-Climbing Ledger (Kept & Reverted Hypotheses)

| Iter | Hypothesis | Metal 3 Evidence (`origin/main` vs Candidate) | Verdict |
| --- | --- | --- | --- |
| **H5a + H5d** | **Branchless `slices == 1u` algebraic bypass (`csGtao`: skips `projNLen`, `visSum`/`weightSum`, and FP division when `slices == 1u`) + Lock-free L1 `csTemporalBilateral` (eliminates `tileAoZ` shared memory & `workgroupBarrier()`, sky/far 1-load exit)** | `workbench/ambient.html` `2560x1440` `hero-1440p-orbit` (`ABBAABBA`, `n ~ 108` frames/arm): **`0.8952 -> 0.8753 ms` (`-2.22%`)**, **`4/4` paired wins**, **`iqrNonOverlapping = true`** (`[0.8917, 0.8965]` vs `[0.8695, 0.8846]`). Lockstep `2560x1440` `ABBAABBA` (`16` paired frames): `sky=0.0` `csGtao` `-7.94%`, `csTemporalBilateral` **`-16.78%`**, total **`0.2066 -> 0.1845 ms` (`-10.73%`)**; `sky=0.35` `csTemporalBilateral` **`-9.50%`**, total **`0.1457 -> 0.1407 ms` (`-3.43%`)**. | **KEPT** |
| **H1 (branch)** | Gate `smoothstep`/`log2`/`exp2` behind `if (rawAo < 0.9999)` + `allClear` `if (centerAo >= 0.9999 && min9 >= 0.9999)` inside `tileAoZ` | Lockstep `csTemporalBilateral` regressed `+6.07%` (`0.1923 -> 0.2040 ms`), `csGtao` `+0.58%` (`0.3918 -> 0.3941 ms`), `workbench` `H1+H2` `+8.33%` (`0.3865 -> 0.4187 ms`). SIMT divergence inside the `16x8`/`8x32` waves outweighed branchless `select`. | **REVERTED** |
| **H3 (`subgroups`)** | `enable subgroups;` + uniform-control-flow `subgroupAll` sky/far exits in `csGtao` & `csTemporalBilateral` | `workbench` `2560x1440`: `+1.50%` (`0/4` paired wins, `0.9007 -> 0.9142 ms`); lockstep `total`: `+2.59%` (`0.5796 -> 0.5946 ms`). Native Metal 3 hardware already short-circuits uniform SIMD exits without extra subgroup collective overhead. | **REVERTED** |
| **H4 (`f16` tap)** | Move `evalGtaoTap` dot products & `inverseSqrt` into `gt_f` (`f16`) | `workbench`: `+1.12%` (`1/4` paired wins); lockstep `total`: `+2.45%` (`0.5780 -> 0.5922 ms`) and `maxDiff = 12` LSBs. | **REVERTED** |
| **WG shape** | Test `csGtao` `@workgroup_size(16, 16)`, `(8, 16)`, `(16, 8)`, `(32, 8)` vs `(8, 32)` | Lockstep `csGtao` regressed `+2.73%` (`16x16`), `+9.24%` (`8x16`), `+13.10%` (`16x8`), `+14.43%` (`32x8`). Kept `(8, 32)`. | **REVERTED** |

## 2. Structural Refactor & LOC Ratchet

- Extracted WGSL composition (`buildGtaoShaderWgsl`, `GTAO_SHADER_WGSL`, `GTAO_SHADER_F16_WGSL`, `AMBIENT_AT_WGSL`, `AMBIENT_BLIT_WGSL`, `AMBIENT_PACK_R8_WGSL`) into `packages/render/src/ambient/gtao-shader.ts` (`<= 160` LOC, re-exported identically from `pass.ts`), reducing `packages/render/src/ambient/pass.ts` from `1516` to `~1360` LOC (`<= 1516` allowlist cap).

## 3. Metal 3 Visual Parity & Verification

- **Apple Metal 3 Visual Parity (`pnpm --filter @arcward/tool-bench test:browser`):** **`17/17` passed** in `15.11 s` (`ref-from-the-ridge 0.00%` `mean Δ=0.02`, `ref-first-light 0.00%` `mean Δ=0.07`, `ref-high-day 1.01%` `mean Δ=1.41`, `ref-into-the-ground 0.34%` `mean Δ=1.46`, `ref-into-the-star 0.00%` `mean Δ=0.11`, `ref-long-dusk 0.01%` `mean Δ=0.17`, `ref-under-the-plate 2.14%` `mean Δ=1.46`).
- **Metal 3 Ambient Browser Tests (`vitest --project chromium-isolated src/ambient/`):** **`2/2` files (`11/11` tests) passed in `2.21 s`** (`footAo=0.737`, `openAo=1.000`, `behindEdgeAo=1.000`, `flat-plane warm encode CPU = 0.004 ms`, `0` GPU validation errors).
- **Ambient Node Suite (`vitest --project node src/ambient/`):** **`4/4` files (`32/32` tests) passed in `339 ms`**.
- **Final full uncached strict check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`):** run on untouched final head commit and recorded on PR `#5553`.
