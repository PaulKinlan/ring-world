# Session Log: 120 Hz Frame Pacing Controller Unit (`#4574`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Date:** 2026-12-10
- **Issue / Refs:** `Refs #4574` (Step 1 standalone 120 Hz pacing unit)
- **Branch:** `antigravity/feat-4574-120hz-frame-pacing-unit`

## 1. Implementation Summary

Built the zero-allocation standalone 120 Hz frame pacing controller inside `packages/render/src/frame/pacing.ts` (`FramePacingController`, `PACING_DEFAULTS`, `PACING_METRIC_EVENT = 'render.pacing'`), cleanly decoupled from `worker.ts` / `dynres.ts` so Step 1 has zero overlap with `#4573`:

1. **Refresh Learning (`beginRaf`, `resetRefresh`):**
   - Measures the median of the first `30` valid rAF deltas (`2 ms < dt < 100 ms`), ignoring background pauses and corrupt/duplicate timestamps.
   - Resettable via `resetRefresh()` on resize or visibility changes so moving across 60 Hz / 120 Hz displays re-learns the active refresh interval.
2. **Steady Half-Rate Cadence & Hysteresis (`recordFrameTime`, `recordGpuSample`, `recordCpuSample`):**
   - Stays dormant (`divider = 1`) on `>= 12 ms` displays (e.g. 60 Hz).
   - On high-refresh displays (`refreshMs < 12 ms`), transitions to steady half-rate (`divider = 2`, drawing every 2nd rAF callback = 60 fps on 120 Hz) when the sliding-window median GPU+CPU time exceeds `85%` of `refreshMs`.
   - Promotes back to full rate (`divider = 1`) only when `p75` frame time stays `<= 70%` of `refreshMs` continuously for `upHoldMs` (`3000 ms` active rendering time, ignoring hidden-tab pauses), with exponential failed-probe backoff (`15 s -> 120 s`) if a promotion falls back within `5000 ms`.
3. **Dynamic 120 Hz GPU Budget & Rate-Change Payload:**
   - Tightens `gpuBudgetMs()` to `6.5 ms` (`Math.min(tierGpuBudgetMs, 6.5)`) while running full rate on high-refresh displays, restoring the tier's 60 Hz budget (`8 ms` / `12 ms`) on half-rate or 60 Hz displays.
   - Emits typed `FramePacingChange` (`render.pacing`) payloads with `mode`, `divider`, `refreshMs`, `targetFps`, `gpuBudgetMs`, `frameTimeMs`, and `reason`.

## 2. Measurements & Verification

- `FramePacingController` per-frame CPU step (`measureBudget`, 25 repeats): `0.005–0.030 us/call` normalised (`real budget 50 us`, CI 10x cap `500 us`).
- `biome check --vcs-enabled=false`: `2/2` `.ts` files PASS (`0` fixes).
- `tsc --filter @arcward/render --noEmit`: `0` errors.
- `vitest run --project node --repeats 25 src/frame/pacing.test.ts`: `5/5` tests (`25x` repeat) PASS.
- `pnpm check` run recorded below / in PR queue report after committing on latest `origin/main`.
