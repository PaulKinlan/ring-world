# Log: Ringworld Flycycle & Ship Boost Physics Lab (`demos/flight-and-boost-lab`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-taa`)
- **Date:** 2026-12-09
- **Refs:** `#736, #1844`
- **Branch:** `antigravity/feat-demos-flight-and-boost-lab`

## What Was Built

Created standalone interactive demo under `demos/flight-and-boost-lab/` (`README.md`, `index.html`, `main.ts`, `lab.test.ts`) with zero edits outside `demos/flight-and-boost-lab/` and this log file:

1. **Deterministic Boost Physics Engine (`evaluateBoostFlight`):**
   - Uses `@arcward/detmath` (`dcos`, `dsin`, `dsqrt`) to model Walk (`5 m/s`), Kzinti Flycycle (`90 m/s`), Orbital Ship (`600 m/s`), and Pulse Boost (`1,600 m/s`) across Great (`153M km`), Small (`5,000 km`), and Bishop (`1,000 km`) Ringworlds (`docs/design/01-physics-and-scale.md`).
   - Computes exact spinward vs anti-spinward `g_eff`, `deltaG`, `2 * omega * dv` Coriolis deflection, scale height `H = 8500 / g`, Mach number, apex altitude, downrange distance, and `102 km` rimwall containment check.
2. **Safe-SVG Trajectory Visualizer & Controls (`renderTrajectorySvg`, `mountFlightBoostLab`):**
   - `createElement` / `createElementNS` / `textContent` / `replaceChildren` only (`0` `innerHTML`, `0` `!important`).
   - `#5106` `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, discrete `role="status"` `aria-live="polite"` telemetry line, and `pagehide`/`pageshow` bfcache lifecycle.
3. **Tests & Measurements (`demos/flight-and-boost-lab/lab.test.ts`, `0` raw `performance.now()`):**
   - Bishop `600 m/s @ 25°`: anti-spinward `0.683 g` (`4.55 km` apex) vs spinward `1.377 g` (`2.24 km` apex); `500` trajectories in `2.63 ms` (`5.27 µs / trajectory`).

## Verification

- `node --test demos/flight-and-boost-lab/lab.test.ts`: PASS (`3/3` tests, `102.8ms`, `0` raw `performance.now()`).
- `pnpm exec tsc --noEmit --target es2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --strict --skipLibCheck --types node demos/flight-and-boost-lab/main.ts demos/flight-and-boost-lab/lab.test.ts`: PASS (`0` errors).
- `pnpm exec biome check .`: PASS (`2,450` files, `0` warnings/errors).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- `pnpm --filter @arcward/web build`: PASS.
