# First-Minute Arrival & Playability Benchmark (#5981)

- **Date:** 2026-12-14
- **Issue:** `#5981`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design / Feedback Refs:** [First-time player feedback (2026-12-11)](../reviews/2026-12-11-first-time-player-feedback.md), `#5979`, `#5993`, `#5994`

## Scope

Implemented a Layer-8 first-minute arrival and playability benchmark strictly inside `tools/bench/src/first-minute/**` (zero `@arcward/*` workspace imports, zero edits to `tools/bench/package.json` or production hot paths):

1. **`types.ts` & `signals.ts`:**
   - Evaluates all 5 arrival signals inside a `60 s` observation window:
     - `firstFrame` (center 50% canvas ROI non-blank luminance range `>= 0.04` and std-dev `>= 0.008`, catching `no-adapter`, `shell-timeout`, `blank-canvas`, `page-error`).
     - `firstPlayableMovement` (reads live view pose delta & URL updates in same browser clock domain, strips automatic arrival camera motion, separates `inputAtMs` and `responseLatencyMs`, catches `no-effective-input`).
     - `visibleLandmark` (projects First Light target into viewport + verifies decoded PNG ROI contrast, catches `occluded-landmark`, `off-screen-target`, `target-too-small`, `no-target-generated`).
     - `reachableDiscovery` (starting walk movement only, catches `steep-slope-blocked`, `water-or-chasm-blocked`, `too-far-in-60s`, `movement-stalled`, `non-starting-capability-used`).
     - `firstInteraction` (requires a real gameplay acknowledgement such as `arcward:lore-whisper`, `arcward:lore-clue-recorded`, `arcward:first-light` step, or `first-light:next`; ignores menu opens and classifies menu-only runs as `menu-only-no-gameplay-ack`).
   - Missing or failed events keep `latencyMs: null` (never fabricated as `60,000 ms`) and remain in the denominator of `successFraction`.
2. **`cohort.ts` & `runner.ts`:**
   - Fixed cohort matrix (`FIRST_MINUTE_SAMPLES`) separating `default-launch` (`/`), `random-arrival`, `deep-link`, `gallery-ref` (`#5994`), `cold` vs `warm` cache, `desktop` (`1440x900@2x` keyboard) vs `phone` (`390x844@3x` touch, labeled `emulated: true`), `repeats: 3` noise baseline, and two explicit negative controls (`control-occluded-landmark`, `control-no-effective-input`).
   - Reuses `browserLaunchOptions`, `startBenchServer`, and `decodePng` without injecting hero cameras or unlocking travel.
3. **`stats.ts`, `report.ts` & `cli.ts`:**
   - Computes per-cohort `p50Ms`, `p95Ms`, `iqrMs`, `successFraction`, failure breakdown, IQR-derived proposed regression thresholds, worst-3 arrival diagnoses linked to `#4827`–`#4834` / `#5979`, `#5993` feature-cost separation, Markdown table output, and `escapeHtml`-sanitized HTML output.

## Commands

```bash
pnpm --filter @arcward/web build
node tools/bench/src/first-minute/cli.ts --out docs/log/2026-12-14-feat-5981-first-minute-benchmark/baseline-metal3.json --md .logs/bench/first-minute.md --screenshots .logs/bench/first-minute-shots
node tools/bench/src/first-minute/cli.ts --verify-controls --json
```

Raw machine-readable baseline preserved in [baseline-metal3.json](./2026-12-14-feat-5981-first-minute-benchmark/baseline-metal3.json).

## Measured Metal 3 Baseline Matrix

- **Hardware / Adapter:** Apple Metal 3 headless Chromium (`channel: 'chromium'`, `isSoftwareAdapter: false`)
- **Total Samples:** `11` (`9` non-control arrivals + `2` negative controls)
- **Negative Controls Passed:** **PASS** (`control-occluded-landmark` failed `visibleLandmark` with `occluded-landmark`; `control-no-effective-input` failed `firstPlayableMovement` with `no-effective-input`)

| Cohort | N | firstFrame | firstPlayableMovement | visibleLandmark | reachableDiscovery | firstInteraction |
| --- | ---: | --- | --- | --- | --- | --- |
| All non-control arrivals | 9 | 9/9 (100%) · p50 2427.2 ms / p95 2625.9 ms | 9/9 (100%) · p50 2483.6 ms / p95 2720.7 ms | 6/9 (66.7%) · p50 2212.3 ms / p95 2369.1 ms | 8/9 (88.9%) · p50 2268.7 ms / p95 3866.3 ms | 8/9 (88.9%) · p50 2268.7 ms / p95 3866.3 ms |
| Cohort: default-launch | 5 | 5/5 (100%) · p50 2563.8 ms / p95 2646.4 ms | 5/5 (100%) · p50 2639.4 ms / p95 2742.9 ms | 3/5 (60%) · p50 2298.7 ms / p95 2355.5 ms | 5/5 (100%) · p50 2286.5 ms / p95 4225.7 ms | 5/5 (100%) · p50 2286.5 ms / p95 4225.7 ms |
| Device: desktop (keyboard) | 9 | 9/9 (100%) · p50 2506.9 ms / p95 2625.9 ms | 8/9 (88.9%) · p50 2539.5 ms / p95 2726.3 ms | 4/9 (44.4%) · p50 2330.3 ms / p95 2370.0 ms | 6/9 (66.7%) · p50 2231.9 ms / p95 4105.9 ms | 8/9 (88.9%) · p50 2240.0 ms / p95 3875.4 ms |
| Cache: cold | 10 | 10/10 (100%) · p50 2339.2 ms / p95 2620.7 ms | 9/10 (90%) · p50 2304.3 ms / p95 2720.7 ms | 5/10 (50%) · p50 2125.8 ms / p95 2369.5 ms | 7/10 (70%) · p50 2286.5 ms / p95 3986.1 ms | 9/10 (90%) · p50 2286.5 ms / p95 3756.9 ms |
| Cache: warm | 1 | 1/1 (100%) · p50 2563.8 ms / p95 2563.8 ms | 1/1 (100%) · p50 2639.4 ms / p95 2639.4 ms | 1/1 (100%) · p50 2298.7 ms / p95 2298.7 ms | 1/1 (100%) · p50 2203.1 ms / p95 2203.1 ms | 1/1 (100%) · p50 2203.1 ms / p95 2203.1 ms |
| Device: phone (touch, emulated) | 2 | 2/2 (100%) · p50 1805.9 ms / p95 1824.4 ms | 2/2 (100%) · p50 1867.5 ms / p95 1883.3 ms | 2/2 (100%) · p50 1339.9 ms / p95 1356.9 ms | 2/2 (100%) · p50 2286.8 ms / p95 2287.1 ms | 2/2 (100%) · p50 2286.8 ms / p95 2287.1 ms |
| Cohort: random-arrival | 2 | 2/2 (100%) · p50 2146.1 ms / p95 2470.8 ms | 2/2 (100%) · p50 2222.7 ms / p95 2558.1 ms | 2/2 (100%) · p50 1846.2 ms / p95 2318.9 ms | 2/2 (100%) · p50 2269.0 ms / p95 2285.3 ms | 2/2 (100%) · p50 2269.0 ms / p95 2285.3 ms |
| Cohort: deep-link | 1 | 1/1 (100%) · p50 1753.7 ms / p95 1753.7 ms | 1/1 (100%) · p50 1800.2 ms / p95 1800.2 ms | 0/1 (0%) · p50 — | 0/1 (0%) · p50 — | 0/1 (0%) · p50 — |
| Cohort: gallery-ref | 1 | 1/1 (100%) · p50 2251.2 ms / p95 2251.2 ms | 1/1 (100%) · p50 2304.3 ms / p95 2304.3 ms | 1/1 (100%) · p50 2125.8 ms / p95 2125.8 ms | 1/1 (100%) · p50 2213.0 ms / p95 2213.0 ms | 1/1 (100%) · p50 2213.0 ms / p95 2213.0 ms |
| Cohort: synthetic-control | 2 | 2/2 (100%) · p50 2330.4 ms / p95 2492.9 ms | 1/2 (50%) · p50 2220.7 ms / p95 2220.7 ms | 0/2 (0%) · p50 — | 0/2 (0%) · p95 — | 2/2 (100%) · p50 2282.1 ms / p95 2329.7 ms |

### Individual Failed Addresses & Proposed Thresholds

- **`visibleLandmark` misses (`3/9`):** `/` (`default-root-desktop-cold` repeat 1 `off-screen-target`, repeat 2 `occluded-landmark`) and `/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4` (`deep-link-tuned-ridge`, `off-screen-target`).
- **`reachableDiscovery` / `firstInteraction` miss (`1/9`):** `/r/amber-hollow/fes-du?class=tuned&t=0.35&alt=175&look=14,4` (`too-far-in-60s`, `no-interaction-in-window` because explicit `?look=` overrides First Light vista targeting).
- **Proposed Regression Ceilings (`p50 + max(slack, 2*IQR)`):**
  - `firstFrame`: `<= 3901.8 ms` p50 (`<= 4837.8 ms` p95), `>= 90%`
  - `firstPlayableMovement`: `<= 3992.2 ms` p50 (`<= 4983.6 ms` p95), `>= 90%`
  - `visibleLandmark`: `<= 3803.5 ms` p50 (`<= 4755.9 ms` p95), `>= 56.7%`
  - `reachableDiscovery`: `<= 3518.7 ms` p50 (`<= 6366.3 ms` p95), `>= 78.9%`
  - `firstInteraction`: `<= 3768.7 ms` p50 (`<= 6866.3 ms` p95), `>= 78.9%`

## Representative Arrivals & Human Composition Review

- **Desktop (`1440x900@2x`):** [desktop-default-arrival.jpg](./2026-12-14-feat-5981-first-minute-benchmark/desktop-default-arrival.jpg) (`vafo-londinzi`) and [desktop-random-great-arrival.jpg](./2026-12-14-feat-5981-first-minute-benchmark/desktop-random-great-arrival.jpg) (`amber-hollow`)
  - *Review:* Clear sunlit sky/cloud band, distant horizon terrain/sea, and sweeping ring-arch silhouette above eye level. Non-overlapping `RING`, `SPIN`, `Share/Photo/Live/Saved`, `? Help`, `Options`, `Walk/Fly`, `CRAFT`, `PRIVACY`, and `TIME`/`A11y` HUD; First Light prompt cleanly tells the player *"Look up — drag or click to look around (Tab shows the cursor) and spot the ring arch overhead."*
- **Emulated Phone (`390x844@3x`):** [phone-default-arrival.jpg](./2026-12-14-feat-5981-first-minute-benchmark/phone-default-arrival.jpg)
  - *Review:* Initial navigation stops on the `Tap to start` + `Turn your phone sideways for the full view` gate; immediately after tapping `Tap to start`, WebGPU presents green grassy slope, foreground basalt rock, sunlit sky/clouds, and rising ring arch silhouette. `Menu`, swipe-to-look hint, and `Fly / Jump / Run / Survey` thumb buttons stay cleanly clear of the center composition.

## Verification

- Off-GPU synthetic proof: `node tools/bench/src/first-minute/cli.ts --verify-controls` -> PASS.
- Full Metal 3 strict workspace check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) recorded in PR comment.
