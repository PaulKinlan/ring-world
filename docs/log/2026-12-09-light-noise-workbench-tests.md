# 2026-12-09 — Light & Noise Workbench Node Completeness Tests (`#2042`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#2042`
- **Branch:** `antigravity/test-light-noise-workbenches`

## Summary

Completed **6/6 (100%)** automated workbench verification coverage across `@arcward/*` packages by adding pure-Node workbench completeness, control/DOM wiring, functional invariant, and Rule-9 CPU budget tests (zero raw `performance.now()`, zero `innerHTML`) for:

- **`packages/light/workbench/`** (`packages/light/src/workbench.test.ts`)
- **`packages/noise/workbench/`** (`packages/noise/src/workbench.test.ts`)

No edits were needed in `packages/light/workbench/*`, `packages/noise/workbench/*`, `packages/core`, or `pnpm-lock.yaml`.

## Changes

- **`packages/light/src/workbench.test.ts` (`4` tests):**
  - Verifies every `byId(...)`, `getElementById(...)`, and `form.elements.namedItem(...)` referenced by `packages/light/workbench/main.ts`, every lamp/spectacle button (`data-lamp`, `data-jump`), and every light scheme `<option>` matches `packages/light/workbench/index.html` with zero unsafe `.innerHTML`/`.outerHTML`/`.insertAdjacentHTML` writes.
  - Exercises all 5 ring classes (`small`, `bishop`, `tuned`, `orbital`, `great`), shadow-square phase shifting (`squaresPhaseDeg`), dawn/noon/dusk/eclipse jump fractions, opposite-arch bounce `computeIrradianceBreakdown`, CPU vs WGSL `sampleLightMirror` parity, and 24-segment artificial fault diagnostics & repair mask (`evaluateArtificialRingDiagnostics`, `countArtificialSegments`).
  - Runs `@arcward/perfkit` `measureBudget` sweep (`64` full-day samples + opposite-arch bounce `< 2.0 ms`).
- **`packages/noise/src/workbench.test.ts` (`3` tests):**
  - Verifies every `getElementById`, form control helper (`num`/`checked`/`sel`/`setField`/`show`), all 4 presets (`terrain`, `ridges`, `warp`, `worley`), all 9 noise functions (`fbm2`, `ridged2`, `warp2`, `worley-f1`, `worley-f2`, `worley-edge`, `gradient2`, `value2`, `slope`), and all 4 colormaps (`grayscale`, `relief`, `heatmap`, `contours`) between `packages/noise/workbench/index.html` and `main.ts` with zero unsafe HTML sinks.
  - Verifies exact periodic cylindrical & toroidal (`toroidalY`) seam identity at `x = period | x = 0` and WASM tile (`fbm2Tile`, `ridged2Tile`) parity against scalar reference evaluators (`fbm2`, `ridged2`).
  - Runs `@arcward/perfkit` `measureBudget` over dual `128x128` 8-octave seam tiles (`< 25 ms`).

## Verification

- `pnpm biome check --write packages/light/src/workbench.test.ts packages/noise/src/workbench.test.ts`: PASS (`0` fixes).
- `pnpm --filter @arcward/light lint` (`32` files) & `typecheck`: PASS.
- `pnpm --filter @arcward/light test`: **`8/8 (46/46)` PASS (`1.22s`)** (`src/workbench.test.ts` `4/4` in `237ms`).
- `pnpm --filter @arcward/noise lint` (`22` files) & `typecheck`: PASS.
- `pnpm --filter @arcward/noise exec vitest run --project node`: **`5/5 (50/50)` PASS (`1.35s`)** (`src/workbench.test.ts` `3/3` in `237ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
