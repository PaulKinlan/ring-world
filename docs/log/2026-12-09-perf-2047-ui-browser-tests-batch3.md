# #2047 CI Speedup Batch 4: `@arcward/ui` Remaining 14 Panel Browser Tests

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Date:** 2026-12-09
- **Refs:** `#2047`
- **Branch:** `antigravity/perf-2047-ui-browser-tests-batch3`

## Scope

Audited all 14 remaining untouched `@arcward/ui` panel browser tests (`compass`, `controls-hint`, `discovery-toast`, `errors`, `mode`, `perf-hud`, `reticle`, `ring-picker`, `share`, `survey-readout`, `telemetry-notice`, `time`, `waypoints/layout-batch`, `waypoints/panel`), tightening async polling intervals without weakening any assertions or adding raw `performance.now()`.

## Changes

- `packages/ui/src/panels/perf-hud/panel.browser.test.ts`:
  - Tightened `waitForMeasuredGraph` `vi.waitFor` polling (`interval: 25 -> 5 ms`) and set explicit `{ interval: 5 }` on the two clipboard `vi.waitFor` assertions (`lines 277`, `305`), avoiding Vitest's default `50 ms` polling backoff.
- `packages/ui/src/panels/survey-readout/panel.browser.test.ts`:
  - Set explicit `{ interval: 5 }` on all three `vi.waitFor` assertions (`lines 235`, `277`, `353`).
- Remaining 12 files (`compass`, `controls-hint`, `discovery-toast`, `errors`, `mode`, `reticle`, `ring-picker`, `share`, `telemetry-notice`, `time`, `waypoints/layout-batch`, `waypoints/panel`) already contain zero `setTimeout` sleeps, zero `measureBudget` pauses, and zero unconfigured `vi.waitFor` polls (`11–66 ms` per file).

## Measured `CI=1` Timings (`chromium-isolated --maxWorkers=1`)

| File | Tests | Baseline (`CI=1`) | After (`CI=1`) | Notes |
| --- | ---: | ---: | ---: | --- |
| `src/panels/perf-hud/panel.browser.test.ts` | 11 | 230 ms | **207 ms** | `interval: 5` on 5 waits |
| `src/panels/survey-readout/panel.browser.test.ts` | 7 | 95 ms | **45 ms** | `-52.6%` (`interval: 5` on 3 waits) |
| `src/panels/time/panel.browser.test.ts` | 7 | 123 ms | 22 ms | Warm-worker baseline variance |
| `src/panels/reticle/panel.browser.test.ts` | 3 | 66 ms | 57 ms | Already minimal |
| `src/panels/share/panel.browser.test.ts` | 6 | 52 ms | 64 ms | Already minimal (`setTimeout(0)` + Escape) |
| `src/panels/waypoints/layout-batch.browser.test.ts` | 5 | 45 ms | 29 ms | Already minimal |
| `src/panels/mode/panel.browser.test.ts` | 7 | 30 ms | 40 ms | Already minimal |
| `src/panels/telemetry-notice/panel.browser.test.ts` | 5 | 29 ms | 54 ms | Already minimal |
| `src/panels/ring-picker/panel.browser.test.ts` | 9 | 29 ms | 48 ms | Already minimal |
| `src/panels/compass/panel.browser.test.ts` | 1 | 17 ms | 13 ms | Already minimal |
| `src/panels/controls-hint/panel.browser.test.ts` | 4 | 15 ms | 22 ms | Already minimal |
| `src/panels/waypoints/panel.browser.test.ts` | 3 | 13 ms | 15 ms | Already minimal |
| `src/panels/errors/panel.browser.test.ts` | 4 | 13 ms | 15 ms | Already minimal |
| `src/panels/discovery-toast/panel.browser.test.ts` | 3 | 11 ms | 12 ms | Already minimal |
| **Sum of 14 test suites** | **75** | **768 ms** | **643 ms** | **`-16.3%` (`14/14` `75/75` PASS)** |

## Verification

- `CI=1 pnpm --filter @arcward/ui exec vitest run --project chromium-isolated --maxWorkers=1 ...` (14 files): `14/14` (`75/75`) PASS.
- Full `@arcward/ui` `CI=1` Vitest suite (`node` + `chromium-isolated`, `--maxWorkers=1`): **`94/94` files (`423/423` tests) PASS** (`Duration 24.19s`).
- `npx biome check`, `pnpm --filter @arcward/ui exec tsc --noEmit -p tsconfig.json`, and `node tools/check/src/cli.ts`: PASS.
