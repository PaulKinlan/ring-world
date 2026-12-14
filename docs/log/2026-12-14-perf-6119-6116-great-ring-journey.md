# 2026-12-14 — profile & speed up cold Great Ring journey planning + fix test title (#6119, #6116)

- **Issues:** `#6119` (`Closes #6119`), `#6116` (`Closes #6116`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/perf-6119-great-ring-journey`

## Findings on Quiet Reference Hardware (`#6119` & `#6116`)

1. **`#6116` stale test title:** `ringSpecFromName('ring-great').spec.circumferenceM` is `973,798,637,568` m rather than the stale `960,000,000 m` string in the `journey-planner.test.ts` test title. Updated to seed-based title `'bounds samples & computes fast on ring-great Great Ring using @arcward/worldgen'`.
2. **Cold Great Ring profile (`Node v25.3.0`, Vitest `--project node`, `ring-great` `0 -> 0.25 * C`):**
   - **Baseline (prior to planner optimization, post-`#6096`/`#6120` worldgen speedups):** `3` fresh cold runs measured `147.51 ms`, `166.82 ms`, `163.57 ms` (median **`163.57 ms`**, `< 300 ms` budget; warm `1.74 ms`, `1.90 ms`, `1.98 ms`, median **`1.90 ms`**).
   - **Phase breakdown:** `createDefaultJourneyEnvironment`: `1.66–2.02 ms`; `buildJourneyCandidates`: `0.38–3.22 ms`; `sampleLight`: `~0.83–0.90 ms` (`12` calls); `sampleWeather`: `0.00 ms` (`beyond-horizon`); **`sampleTerrainAndWater`**: `15.86–19.27 ms` on first cold province + `129.28–134.35 ms` across `61` additional cold provinces (`62` total `Direct` + `Scenic` samples spaced billions of meters apart across `ring-great`). Thus `#6119`'s `532.425 ms` on a contended Linux VM reflected ~3.2x CPU contention plus pre-`#6096`/`#6120` cold province cost AND redundant long-haul province carves.

## Fix (`apps/web/src/ring-atlas/journey-planner.ts`)

- **Long-haul sample cap (`> FAR_FAST_TRAVEL_M = 500_000 m`):** Routes longer than `500 km` already exceed `MAX_SAFE_SAMPLE_GAP_M = 250 m` at `MIN_LEG_SAMPLES = 5`, so `directBudget` is capped to `6` and `scenicBudget` to `12` (`sampleCount <= 24` vs `62`), cutting cold `ring-great` province carves by `~3x` while preserving `sampled-coarse` coverage, `unsampled_stretch`, `beyond-horizon`, and `13-fast-travel` fast-travel notes. Short/regional routes (`<= 500 km`) keep full `20`/`44`/`64` budgets unchanged.
- **Per-call terrain/water memo (`withPerPlanTerrainMemo`):** Deduplicates repeated `(ts0, s, u)` endpoint probes across `Direct`, `Scenic`, and bypass legs strictly within a single `planJourney` call (`0` cross-call or cross-ring shared state).

## Before / After Measurements (`3` Fresh Cold Processes Each)

| Metric (`ring-great`) | Before (`62` samples) | After (`24` samples) | Speedup | Budget |
| --- | ---: | ---: | ---: | ---: |
| Cold `planJourney` runs | `147.51`, `166.82`, `163.57 ms` | `83.66`, `81.14`, `84.40 ms` | — | `300 ms` |
| Cold median / max | `163.57 ms` / `166.82 ms` | **`83.66 ms` / `84.40 ms`** | **`1.96x` (`-48.9%`)** | `300 ms` |
| Warm median / max | `1.90 ms` / `1.98 ms` | **`1.43 ms` / `1.60 ms`** | **`1.33x` (`-24.7%`)** | `20 ms` |
| Cold terrain probes | `62` (`15.86–19.27 + 129.28–134.35 ms`) | `20` (`16.06–20.11 + 51.44–53.68 ms`) | `3.1x` fewer cold probes | `<= 64` |

## Verification

- Stage 1 off-GPU `pnpm check --strict --browser=none` passed on `511779b53` in `41 s` (`repo checks` `4.7 s`, `4/4` Turbo tasks `35.4 s`, `@arcward/web:lint` `1737` files `0` fixes, `@arcward/web:test:node` `447/447` files / `2654/2654` tests, `bundle-budget: passed`).
- Stage 2 strict Metal 3 `pnpm check --strict` runs on the final pushed commit and is recorded on `PR #6143`.
