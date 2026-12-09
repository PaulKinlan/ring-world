# 2026-12-09 — Accelerate `@arcward/ui` top-level & remaining panel browser tests (`Refs #2047`, Batch 2)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-trees`)
- **Branch:** `antigravity/perf-2047-ui-browser-tests-batch2`
- **Scope:** Strictly test-only edits across `14` `@arcward/ui` Chromium browser tests (`mount`, `mount-lifecycle`, `mobile-layout`, `a11y`, plus `10` panel suites: `field-journal`, `caves-hud`, `weather-hud`, `thermals`, `atlas`, `survey-callouts`, `craft`, `presence`, `audio-captions`, `world-markings`) and this log. Zero overlap with `#2229` (`{artifacts,cairns,echo-stones,transit-ride,universe-chart}`) or Batch 1 `304b383f` (`{touch-controls,flag-hub,inventory,fauna-guide,gear,a11y-settings,chord-arc,survival,script-decoder,building}`), zero edits to non-test `src/`/`index.ts`/`public.ts`/`core`/`workflows`/`pnpm-lock.yaml`, zero `isSoftware` hacks, zero weakened assertions, and zero raw `performance.now()`.

## Optimizations Applied

1. **`packages/ui/src/mount.browser.test.ts`**:
   - Converted `updates the DOM at most 4 times a second, and only after a change` (`600 ms` 5ms polling loop + two `UI_UPDATE_MS + 50` waits = `1,200 ms`) to `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })` with `vi.advanceTimersByTimeAsync` and `finally { vi.useRealTimers(); }`.
   - Replaced `setTimeout(r, 20)` inside the 40-panel `discoverPanels()` loop with `setTimeout(r, 0)` and used `{ rounds: 3, warmups: 1, pauseMs: 0 }` (still running `3` timed rounds + `1` warmup + `runCpuRef()` per panel without `800 ms` of idle sleep).
   - Set `pauseMs: 10` on the remaining 3 `measureBudget` blocks and replaced `setTimeout(r, 60)` before active `perf-hud` measurements with `requestAnimationFrame`.
2. **`packages/ui/src/mount-lifecycle.browser.test.ts`**:
   - Replaced `setTimeout(r, 300)` in post-destroy no-op test with `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })` + `vi.advanceTimersByTimeAsync(300)` (`336 ms -> 10 ms`), and `setTimeout(r, 20)` with `setTimeout(r, 0)`.
3. **`packages/ui/src/mobile-layout.browser.test.ts` & `packages/ui/src/a11y.browser.test.ts`**:
   - Replaced `setTimeout(r, 300)` in `mobile-layout` toast test with `vi.waitFor` polling `getComputedStyle(toast).opacity === '1'` and `inThumbZone(...) === false`, and `setTimeout(r, 20)` in `a11y` share fallback with `vi.waitFor(..., { interval: 1 })`.
   - Set `pauseMs: 10` on `measureBudget` in both files.
4. **10 Panel Browser Tests (`field-journal`, `caves-hud`, `weather-hud`, `thermals`, `atlas`, `survey-callouts`, `craft`, `presence`, `audio-captions`, `world-markings`)**:
   - Passed explicit `{ rounds: 5, warmups: 1, pauseMs: 10 }` (preserving all `5` rounds, warmup count, `cpuRef` normalization, and Rule-9 budget checks).

## Before vs. After Timings (`CI=1`, `maxWorkers=1`, `--project chromium-isolated`)

| File | Before | After | Delta |
| --- | --- | --- | --- |
| Measured 16-file `CI=1` batch total (`110` tests) | **`11.22 s`** | **`5.63 s`** | **`-49.8%` (`~2.0x` faster)** |
| `mount.browser.test.ts` (`22`) | `4,745 ms` | `2,204 ms` | `-53.6%` |
| `mobile-layout.browser.test.ts` (`19`) | `791 ms` | `202 ms` | `-74.5%` |
| `mount-lifecycle.browser.test.ts` (`6`) | `336 ms` | `10 ms` | `-97.0%` |
| `a11y.browser.test.ts` (`6`) | `331 ms` | `225 ms` | `-32.0%` |
| `panels/field-journal/field-journal.browser.test.ts` (`4`) | `253 ms` | `90 ms` | `-64.4%` |
| `panels/caves-hud/caves-hud.browser.test.ts` (`3`) | `239 ms` | `77 ms` | `-67.8%` |
| `panels/weather-hud/weather-hud.browser.test.ts` (`3`) | `239 ms` | `80 ms` | `-66.5%` |
| `panels/thermals/thermals.browser.test.ts` (`3`) | `236 ms` | `75 ms` | `-68.2%` |
| `panels/atlas/panel.browser.test.ts` (`6`) | `177 ms` | `103 ms` | `-41.8%` |
| `panels/survey-callouts/survey-callouts.browser.test.ts` (`7`) | `174 ms` | `113 ms` | `-35.1%` |
| `panels/craft/panel.browser.test.ts` (`7`) | `153 ms` | `85 ms` | `-44.4%` |
| `panels/presence/presence.browser.test.ts` (`4`) | `145 ms` | `81 ms` | `-44.1%` |
| `panels/world-markings/markings.browser.test.ts` (`3`) | `136 ms` | `71 ms` | `-47.8%` |
| `panels/audio-captions/captions.browser.test.ts` (`2`) | `132 ms` | `70 ms` | `-47.0%` |

## Verification

- `npx biome check packages/ui/src/ docs/log/2026-12-09-perf-2047-ui-browser-tests-batch2.md`: PASS (`0` errors).
- `pnpm --filter @arcward/ui exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors).
- `CI=1 pnpm --filter @arcward/ui exec vitest run --project chromium-isolated` (all `44` browser test files across `@arcward/ui`): PASS.
- `node tools/check/src/cli.ts`: PASS.
