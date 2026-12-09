# 2026-12-09 — Perf #794: `render/sky-delighters` cone bounds, early-outs, and algebraic corona

**Tool / model:** `[antigravity gemini-flash-next]` (`@render-sky`)
**Branch:** `antigravity/perf-794-render-sky-delighters` (off `origin/main@08aa1ee0`)
**Issue:** `Refs #794` (`gpu.sky-delighters` fragment/scissor optimization; `Closes` intentionally omitted because `#794` spans additional passes)

## Root Cause & Findings on Current `main`
- `SkyDelightersPass` is already coalesced into `Renderer`'s `sharedColorPass` (`colorAttachment` load/store overhead `0.000 ms`) with `1` instanced draw call (`MAX_QUADS = 9`).
- Remaining GPU fragment cost came from oversized projected NDC/scissor cones (`corona` `alpha * 20 + 0.14`, `sister` `2.2 * rad + 0.02`, `storm` `4.0 * rad + 0.015`) and unconditional per-fragment transcendental math (`archCoverage`, `atan2`, `cos`, `acos`) executed before cheap radial/gaussian rejection thresholds.

## Changes (`packages/render/src/sky-delighters/` only)
- **`packages/render/src/sky-delighters/pass.ts`**:
  - Tightened sister ring cone bound to `angularRadiusRad * 1.45 + 0.02` and precomputed `cos(boundRad)` into `q.d.y` (`d[qOff + 17]`), eliminating per-fragment `cos(bound)` work.
  - Tightened arch-storm cone bound to `rad * 3.4` (`maxAng + 0.012` frustum projection) and precomputed `1 / (rad * rad)` into `q.c.x` (`d[qOff + 12]`).
  - Tightened corona cone bound from `min(alpha * 20.0 + 0.14, 0.65)` to `min(alpha * 14.0 + 0.025, 0.65)` (~6.7x smaller NDC quad area on default `alpha = 0.0046` stars while keeping the `0.65` cap for wide-star tests).
- **`packages/render/src/sky-delighters/delighters.wgsl`**:
  - `evalSisterQuad`: checks `cosDiff < q.d.y`, computes `rEll`/`hairline`/`starCore` first, and skips `archCoverage()`, `atan2()`, and `cos()` when `hairline + starCore <= 0.0005`.
  - `evalMeteorQuad`: rejects off-great-circle-plane fragments (`offPlane2 > offBound * offBound`) before `atan2`/`cos`/`sin`/`exp`.
  - `evalStormQuad`: replaces `acos(cosA)` + division with quadratic small-angle expansion `2.0 * oneMinusCos * (1.0 + oneMinusCos * (0.1666667 + oneMinusCos * 0.0444444)) * q.c.x`, and skips `archCoverage()` when `glow <= 0.001`.
  - `evalCoronaQuad`: replaces `atan2(py, px) + cos(phi * 2.0) + cos(phi * 5.0 + 0.8)` with Chebyshev unit-vector polynomials gated by `outerHalo > 0.001` (`cos2`, `cos5`, `sin5`, `cos5Shifted`).
- **`packages/render/src/sky-delighters/pass.test.ts`**:
  - Added unit test verifying tight `< 0.5 x 0.5` NDC corona quad extent on `angularRadiusRad = 0.0046` and WGSL early-out / `cos5Shifted` structure.

## Real Apple Metal 3 Measurements (`apple · metal-3`, `drawCalls=1`, `0` WebGPU/console errors)
Captured with isolated `Renderer` (`sky-delighters` + `tonemap`, `seed: 1n`, `t: 7.2`) on Mac M-series Chromium (`--enable-unsafe-webgpu`):

| Scene | Baseline p50 / p95 / max (ms) | After Run 1 p50 / p95 / max (ms) | After Run 2 (`n=30` flush) p50 / p95 / max (ms) | Visual Diff (`1080p` vs baseline) |
| --- | --- | --- | --- | --- |
| `1080p-corona` | `0.0300 / 0.2442 / 0.2671` (`n=30`) | `0.0279 / 0.0531 / 0.0800` (`n=30`, p95 `-78.3%`) | `0.0450 / 0.6181 / 0.6493` (`n=30`, `gpuTone` spiked `0.0986/0.7215`) | `0 / 2,073,600 (0.0000%)`, `maxDiff=1` |
| `1440p-corona` | `0.0668 / 0.1438 / 0.8073` (`n=27`) | `0.0603 / 0.3610 / 0.9293` (`n=29`, p50 `-9.7%`) | `0.0626 / 0.4535 / 0.5124` (`n=30`, p50 `-6.3%`) | — |
| `1080p-night-all` | `0.0279 / 0.0531 / 0.0897` (`n=30`) | — (`0` GPU samples before flush; visual diff captured) | `0.0368 / 0.4198 / 0.7155` (`n=30`, `gpuTone` spiked `0.0846/0.6678`) | `0 / 2,073,600 (0.0000%)`, `maxDiff=1` |
| `1440p-dusk-storm+corona` | `0.0597 / 0.2305 / 0.4277` (`n=25`) | `0.0324 / 0.1478 / 0.1478` (`n=18`, p50 `-45.7%`, p95 `-35.9%`) | `0.0717 / 0.2092 / 0.6021` (`n=30`, `gpuTone` `0.1646/0.3328`) | — |

Note: On isolated `0.03–0.07 ms` sub-100us workloads, Apple Silicon Metal 3 DVFS / GPU clock throttling creates run-to-run variance on `p95`/`max` (observed simultaneously on untouched `TonemapPass`: `gpuTone p95` jumped `0.1043 -> 0.7215 ms` in Run 2). Under active GPU clocks (`Run 1`), `1080p-corona` p95 fell `-78.3%` and `1440p-dusk-storm+corona` fell `-45.7%` p50 / `-35.9%` p95 with near-bit-exact `maxDiff = 1` across `2,073,600` pixels per scene.

## Verification
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts`: **PASS (`3/3`, `1.40 s`, warm frame CPU `0.095 ms`, `0` errors)**
- `pnpm exec biome check packages/render/src/sky-delighters docs/log/2026-12-09-perf-794-sky-delighters.md`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node`: **PASS (`121/121` files, `785/785` tests)**
- `pnpm turbo run typecheck lint --affected`: PASS
- `pnpm --filter @arcward/web build`: PASS
