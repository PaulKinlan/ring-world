# 2026-12-08 — Noise: reject non-integer lattice periods in `wrap()` and `validateOctaves()` (`Closes #866`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/fix-866-noise-integer-period`
- **Issue:** `#866`

## Summary

- Updated `wrap()` in `packages/noise/src/lattice.ts` to require `period === 0 || (Number.isInteger(period) && period >= 1)`, rejecting fractional, sub-1, negative, and non-finite periods with `RangeError` while leaving `period === 0` and integer `>= 1` paths untouched.
- Updated `validateOctaves()` in `packages/noise/src/fractal.ts` to validate `o.firstPeriodX` and `o.firstPeriodY` with the same `0` or integer `>= 1` rule before octave loops run, keeping `fbm2` / `ridged2` inner hot loops and valid-input golden bits unchanged.
- Added regression tests in `packages/noise/src/noise.test.ts` covering `wrap(1.5, 0.5)`, `wrap(1.5, 2.5)`, `gradient2(SEED, 2.4, 0, { periodX: 2.5, periodY: 0 })`, empty-range `fbm2`/`ridged2`, and `warp2`.

## Checks

- `pnpm --filter @arcward/noise test`: PASS (`4/4` files, `40/40` tests in `2.07s`, incl. `golden.test.ts` & `golden.browser.test.ts`)
- `node packages/noise/src/noise.bench.ts`: `fbm2 8 octaves = 57.0 ns/call` (`<= 150 ns`), `ridged2 = 144.8 ns/call`, `value2 = 13.7 ns/call`
- `pnpm turbo run typecheck --force`: PASS (`25/25`)
- `pnpm lint`: PASS (`1280` files, `0` errors)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
