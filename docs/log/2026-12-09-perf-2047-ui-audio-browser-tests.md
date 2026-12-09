# 2026-12-09 — Accelerate `@arcward/ui` panel & `@arcward/audio` `start.browser.test.ts` (`Refs #2047`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-trees`)
- **Branch:** `antigravity/perf-2047-ui-audio-browser-tests`
- **Scope:** Strictly test-only edits across `10` `@arcward/ui` panel browser tests (`flag-hub`, `inventory`, `fauna-guide`, `gear`, `a11y-settings`, `chord-arc`, `survival`, `script-decoder`, `building`, `touch-controls`), `packages/audio/src/start.browser.test.ts`, and this log. Zero edits to `{artifacts,cairns,echo-stones,transit-ride,universe-chart}` (`#2229`), zero edits to runtime `src/` files, zero `isSoftware` hacks, zero raw `performance.now()`, zero weakened assertions, and zero changes to `index.ts`/`public.ts`/`core`/`workflows`/`pnpm-lock.yaml`.

## Optimizations Applied

1. **`packages/audio/src/start.browser.test.ts`**:
   - Replaced three fixed blind sleeps (`sleep(800)` + `sleep(1500)` + `sleep(1500)` = `3,800 ms`) in `goes back to the fixed strength when an override is cleared` and `follows the snapshot as it changes while playing` with event-driven `vi.waitFor(..., { timeout: 5000, interval: 40 })` polling on `audio.stats()`, preserving every assertion verbatim (`forced > 0.8`, `back < 0.4`, `s.shared === true`, `s.blocks > 0`, `s.reads > 0`, `s.failedReads === 0`, `s.strength > 0.8`) and eliminating fixed-timer flakiness under slow CI runners.
2. **`packages/ui/src/panels/touch-controls/panel.browser.test.ts`**:
   - Replaced `setTimeout(100)` in `a keyboard activation taps the button` with `vi.waitFor(..., { timeout: 2000, interval: 10 })` settling as soon as `TAP_MS` (`60 ms`) fires `['jump', false]`.
   - Coalesced the three sequential independent `100 ms` cancellation waits in `cancels pending keyboard-tap timer on destroy, blur, and overlapping pointer hold (#580)` into a single shared `85 ms` (`> 60 ms` `TAP_MS`) wait across the three independent `wired()` mounts.
3. **`packages/ui/src/panels/{flag-hub,inventory,fauna-guide,gear,a11y-settings,chord-arc,survival,script-decoder,building}/*.browser.test.ts`**:
   - Added explicit `{ rounds: 5, warmups: 1, pauseMs: 10 }` (matching existing `mount.browser.test.ts:379` / `lore/wasm` / `water/carve`) to each double-`measureBudget` call instead of defaulting to `pauseMs: 50`, keeping all `5` timed rounds, `1` warmup, `cpuRef` busy-runner normalization, and Rule-9 budget assertions completely intact while eliminating `320 ms` of idle timer sleeps per file.

## Before vs. After Timings (Headless Chromium)

### `@arcward/audio` (`vitest run --project chromium-isolated src/start.browser.test.ts`)

| Target | Before | After | Delta |
| --- | --- | --- | --- |
| `start.browser.test.ts` (7 tests total) | `4,787 ms` | `2,289 ms` | **`-52.2%`** |
| └─ `goes back to the fixed strength when an override is cleared` | `3,122 ms` | `1,526 ms` | **`-51.1%`** |
| └─ `follows the snapshot as it changes while playing` | `1,575 ms` | `681 ms` | **`-56.8%`** |

### `@arcward/ui` 10 Target Panel Files (`CI=1`, `maxWorkers=1`, `--project chromium-isolated`)

| File | Before | After | Delta |
| --- | --- | --- | --- |
| Batch total (`10` files, `37` tests) | **`6.51 s`** | **`2.79 s`** | **`-57.1%` (`2.33x` faster)** |
| `flag-hub/flag-hub.browser.test.ts` (`3`) | `552 ms` | `211 ms` | `-61.8%` |
| `inventory/inventory.browser.test.ts` (`3`) | `482 ms` | `154 ms` | `-68.0%` |
| `fauna-guide/fauna-guide.browser.test.ts` (`2`) | `479 ms` | `153 ms` | `-68.1%` |
| `gear/gear.browser.test.ts` (`3`) | `469 ms` | `149 ms` | `-68.2%` |
| `a11y-settings/a11y-settings.browser.test.ts` (`3`) | `465 ms` | `139 ms` | `-70.1%` |
| `chord-arc/chord-arc.browser.test.ts` (`2`) | `461 ms` | `135 ms` | `-70.7%` |
| `survival/survival.browser.test.ts` (`2`) | `454 ms` | `133 ms` | `-70.7%` |
| `script-decoder/script-decoder.browser.test.ts` (`3`) | `450 ms` | `132 ms` | `-70.7%` |
| `building/building.browser.test.ts` (`2`) | `446 ms` | `125 ms` | `-72.0%` |
| `touch-controls/panel.browser.test.ts` (`14`) | `442 ms` | `184 ms` | `-58.4%` |

## Verification

- `npx biome check`: PASS (`0` errors).
- `@arcward/ui` & `@arcward/audio` `tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/`: **`39/39` files (`179/179` tests) PASS**.
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/start.browser.test.ts`: **`1/1` file (`7/7` tests) PASS** (`2,289 ms`).
- `node tools/check/src/cli.ts`: PASS.
