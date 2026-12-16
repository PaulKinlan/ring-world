# 2026-12-16 — `fix(light,bench)` Label TS-Routed Scalar Benchmarks Honestly (`#6841`, `Refs #5376`)

- **Branch:** `antigravity/fix-light-bench-wasm-label-6841`
- **Base:** `origin/main@dbf02397c`
- **Issue:** `#6841`
- **Role:** `[antigravity worker]`

## Summary

- `packages/light/src/light.bench.ts`:
  - Renamed the 5 TS-routed scalar benchmark pairs (`squares 5k`, `orbital 5k`, `artificial 5k`, `artificial 5k moving-t`, `squares+8faults 5k`) from `(TS)` / `(WASM)` to `(scalar forced-ts)` / `(scalar default-route)` so they do not register as fake pure-TS vs WASM A/B pairs or shadow the real `batch-1024` `light-kernel.wasm` SIMD benchmarks.
  - Updated the stale header comment from `unbounded max` to `(2 pages, bounded max 2, 1000ms idle-disposable)`.
  - Preserved all parity assertions and all 4 real `batch-1024` `(TS)` / `(WASM)` A/B pairs.

## Measurements & Checks (`0` Chromium)

- `vitest bench --run src/light.bench.ts`: `3/3` suites passed (`4.35 s`):
  - `squares batch-1024`: `ts=2.7849ms` vs `wasm=0.2102ms` (`13.25x`, `N_amortize=1`, `WAT_KEEP`)
  - `orbital batch-1024`: `ts=0.9917ms` vs `wasm=0.0655ms` (`15.13x`, `N_amortize=1`, `WAT_KEEP`)
  - `faults batch-1024`: `ts=2.1313ms` vs `wasm=0.1123ms` (`18.98x`, `N_amortize=1`, `WAT_KEEP`)
- `@arcward/light` unit tests: `12/12` files (`82/82` tests) passed.
- Full `env -u CI pnpm check --strict --browser=none` + `node tools/check/src/cli.ts`: run on Stage-1 commit before push.
