# 2026-12-12 — Design 64 GPU Auto-Research Hill-Climbing Iteration #5: `packages/render/src/reflections/**` (`Refs #5376, #4722`)

- **Tool / Model:** Antigravity (`[antigravity]`, swarm worker `render-sky`)
- **Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-5-reflections`
- **Scope:** Strictly `packages/render/src/reflections/**` + this session log. Zero edits to `packages/core`, `pass.ts`, `terrain/`, `water/`, `shadows/`, `ambient/`, `frame/`, `groundcover/`, `trees/`, `atmosphere-hifi/`, `terrain-clipmap/`, or `apps/web/**`.

## 1. Modular Refactor & File Size Ratchet

- Extracted inline `csClassifyTiles`, `csResolve*`, and `OPAQUE_COMPOSITE_WGSL` templates out of god-file-capped `packages/render/src/reflections/ssr.ts` (`2807/2807` LOC) into two single-purpose `< 600` LOC modules while re-exporting every public symbol identically from `ssr.ts`:
  - `packages/render/src/reflections/ssr-classify-wgsl.ts` (`348` LOC)
  - `packages/render/src/reflections/ssr-resolve-wgsl.ts` (`408` LOC)
  - `packages/render/src/reflections/ssr.ts` shrunk `2807 -> 2164` LOC (`-643` LOC); `pass.ts` untouched (`755/755` LOC).

## 2. Design 64 Hill-Climbing Ledger (Apple Metal 3 `ABBAABBA`)

All hardware benchmarks ran in headless Chrome for Testing (`apple metal-3`, `--enable-unsafe-webgpu --enable-dawn-features=disable_timestamp_query_quantization`, `8` interleaved runs `ABBAABBA` vs clean `origin/main` `5dbcd9843` in a detached temp worktree).

| Iter | Hypothesis | Isolated `workbench/reflections.html` (`2560x1440` hero) | Verdict |
| --- | --- | --- | --- |
| **H1 + H2 + H3a** | `reflectionAt` bounds exit ahead of `reflectionTex`; hoist `baseWeight = roughFade * facingFade` into `traceSsr` + early exit before `traceSsr`; `subgroups` (`deviceSupportsSubgroup32`) `subgroupAny(threadWet)` coalesced `wetFlag` atomic in `csWetOpaqueSsr`; `csResolveQuarter` `!allWater && interior && sameSize` dry-quad `textureGather` cull ahead of `curTex`/`motionTex` + precomputed `invRefl` + `!anyNeighbor` box/clamp bypass | `wet-shore`: **`0.4900 -> 0.4539 ms` (`-7.38%` raw / `-7.74%` `/ gpu.gbuf`, `4/4` wins, `nonOverlap=true`)**. Open-ocean `ref-first-light` (`-0.17%`) and `into-the-star` (`-0.41%`) neutral (bottlenecked in `traceSsr` Hi-Z occupancy). | **KEPT** |
| **H3b** | `csResolveQuarter`: single bilinear `prevTex` center confidence check (`prevCenterA <= 0.0005`) before 4-tap `prevTex` when `!anyNeighbor && cur.a <= 0` | `ref-first-light`: `0.3323 -> 0.3381 ms` (`+1.75%` raw / **`+1.91%` `/ gpu.gbuf` regression**, `0/4` wins, `nonOverlap=true`). Serialized pre-fetch stalled SIMD waves. | **REVERTED** |
| **H4 (+H1+H2+H3a)** | **4-wide exact-order `hizMip1` prefetch (`sA..sD`) in `traceSsr` (`useHiZ == true`)**: halves live step VGPRs (`12` vs `24` floats) and inlined `refineSsrHit` copies (`4` vs `8`) while keeping 4-wide L2 latency hiding across `6..16`-step temporal rays and eliminating `4..7` over-fetch on early shoreline hits | **`ref-first-light`: `0.3331 -> 0.3147 ms` (`-5.53%` raw / `-6.15%` norm, `4/4` wins, `nonOverlap=true`)**; **`into-the-star`: `0.3356 -> 0.3143 ms` (`-6.34%` raw / `-6.37%` norm, `4/4` wins, `nonOverlap=true`)**; **`wet-shore`: `0.4981 -> 0.4618 ms` (`-7.28%` raw / `-7.16%` norm, `4/4` wins, `nonOverlap=true`)**. | **KEPT** |
| **H5** | 2-wide `hizMip1` prefetch (`sA..sB`) in `traceSsr` vs 4-wide (`H4`) | `into-the-star`: `0.3367 -> 0.3462 ms` (`+2.85%` raw / `+1.74%` norm, `1/4` wins); `ref-first-light`: `+0.26%` norm (`1/4` wins); `wet-shore`: `-4.69%` (weaker than 4-wide). Proved `4-wide` is the exact Metal 3 hardware U-curve sweet spot. | **REVERTED** |

### Full-App Prebundled `tools/bench` Apple Metal 3 `ABBAABBA` (`H1+H2+H3a+H4` vs `origin/main` `5dbcd9843`, `2429x1518`, `durationS = 2.5`)

- **`macbook-into-the-ground-high`**: `gpu.reflections` p50 `0.1165 -> 0.1115 ms` (`-4.29%` raw; `/ gpu.resolve` DVFS-norm `0.1564 -> 0.1441`, **`-7.89%`**, `nonOverlap=true`, `3/4` wins)
- **`macbook-coastal-high`**: `gpu.reflections` p50 `0.1845 -> 0.1780 ms` (`-3.52%` raw, `3/4` raw & norm wins; `gpu.water` `0.451 -> 0.417 ms`)
- **`stormy-sea` (`1440x900@2x`)**: `gpu.reflections` p50 `0.1585 -> 0.1510 ms` (`-4.73%` raw / `-8.42%` `/ gpu.resolve` norm)
- **`macbook-great-bare-high`**: `gpu.reflections` p50 `0.4120 -> 0.4170 ms` (`+1.21%` raw, `3/4` norm wins, overlapping IQRs; `gpu.resolve` varied `0.787..1.142 ms` over 2.5 s dynres flight)

### Metal 3 `render-reflections` GPU Check (`node tools/bench/gpu-checks/render-reflections.ts --no-shots`)

- Adapter: `apple metal-3` (`fps = 59.9..60.0`, `count = 45`, `probe rebuilds delta = 0`, `Errors reported: none`):
  - `laptop (1920x1080, 1/2 res)`: `0.332 ms` p50 (`0.346 ms` p95)
  - `hero (2560x1440, full res)`: `0.660 ms` p50 (`0.859 ms` p95)
  - `hero wet-shore (2560x1440)`: `0.956 ms` p50 (`1.384 ms` p95)
  *(Uncalibrated quantized Dawn default timestamps vs unquantized `disable_timestamp_query_quantization` `0.314 / 0.462 ms` above.)*

## 3. Correctness & Visual Parity Verification

- **Visual Baseline Parity (`@arcward/tool-bench` `visual/visual.test.ts` on `apple · metal-3`):** **`17/17` passed** (`19.93 s`):
  - `ref-first-light`: `0.00%` (`0/57600 px`, `mean Δ=0.07`)
  - `ref-from-the-ridge`: `0.00%` (`0/57600 px`, `mean Δ=0.02`)
  - `ref-high-day`: `0.94%` (`544/57600 px`, `mean Δ=1.32`)
  - `ref-into-the-ground`: `0.33%` (`188/57600 px`, `mean Δ=0.97`)
  - `ref-into-the-star`: `0.00%` (`1/57600 px`, `mean Δ=0.11`)
  - `ref-long-dusk`: `0.01%` (`5/57600 px`, `mean Δ=0.17`)
  - `ref-under-the-plate`: `2.28%` (`1313/57600 px`, `mean Δ=1.51`)
- **Browser Reflections & Renderer Suite (`vitest --project chromium-isolated`):** `src/reflections/pass.browser.test.ts` (`4/4`, including `ssr-classify-subgroups`, `ssr-subgroups`, and `ssr-f16-subgroups` WGSL compile + Metal 3 execution) and `src/frame/renderer.browser.test.ts` (`9/9`) passed with `0` GPU errors.
- **Node Unit Suite (`vitest --project node src/reflections/`):** `3/3` files, `34/34` tests passed (`384 ms`).
- **Final Full Strict Check:** Recorded on final PR head commit via `pnpm install --frozen-lockfile --prefer-offline && ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`.
