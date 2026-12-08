# Fix #865 — ringspec boundary, open-range, and non-finite guards

- **Date:** 2026-12-08
- **Author:** `[antigravity hydrogen-l-tf-xhigh]` (`player-controller`)
- **Issue:** Closes #865 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-865-ringspec-guards` (branched from `origin/main@244a7a8`)

## What changed

1. `packages/ringspec/src/generate.ts`:
   - Added `CIRC_PER_RAD_N = TWO_PI / CIRC_QUANTUM_M` and `MAX_QUANTUM_N = Math.floor(Number.MAX_VALUE / CIRC_QUANTUM_M)`.
   - Updated `quantiseCircumference(radiusM, range)` to pre-scale by `CIRC_PER_RAD_N` (`CIRC_QUANTUM_M = 262_144` is an exact power of 2, keeping non-overflowing normal radii bit-identical while preventing premature `TWO_PI * 1e308 -> Infinity` overflow), clamp `lo` into `[1, MAX_QUANTUM_N]`, treat non-finite `range[1]` as open-upper (`MAX_QUANTUM_N`) rather than collapsing `hi = lo`, and clamp `n` into `[1, MAX_QUANTUM_N]` when `lo > hi`.
2. `packages/ringspec/src/draw.ts`:
   - Hardened `weighted(items, weight, u)` to filter weights with `Number.isFinite(w) && w > 0` across total summation, selection walk, and top-end fallback; handle `!(total > 0) || !Number.isFinite(total)` by selecting the first `+Infinity` weight item if present or `items[0]`; sanitize `u` via `Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0`.
3. `packages/ringspec/src/validate.ts`:
   - Guarded `rel(a, b)` for `b === 0` (`a === 0 ? 0 : Number.POSITIVE_INFINITY`) instead of computing `0 / 0` (`NaN`).
   - Guarded `specProblems(s)` on `'squares'` light mode so `!(sinA >= 0 && sinA < 1)` pushes `'star wider than the ring'` instead of passing a negative radicand into `Math.sqrt(1 - sinA * sinA)`.
4. `packages/ringspec/src/ringspec.test.ts`:
   - Added unit regression tests under `boundary and non-finite guards (#865)` covering open-upper / inverted / `1e308` ranges in `quantiseCircumference`, non-finite `u` and `NaN` weights in `weighted()`, and `starR >= radiusM` / `spinMps === 0` in `specProblems()`.

## Checks

- `pnpm --filter @arcward/ringspec test`: `4` files, `30/30` tests passed in `2.18 s` (`golden.test.ts`, `class-atmosphere.test.ts`, `ringspec.test.ts`, and Chromium `golden.browser.test.ts`).
- `git diff --stat packages/ringspec/golden`: empty (`golden/ringspec.json` unchanged).
- `pnpm --filter @arcward/ringspec run typecheck` and `pnpm --filter @arcward/ringspec run lint`: passed (`16` files checked, `0` fixes).
- Downstream Node smoke (`@arcward/worldgen` `31 passed | 1 skipped` files, `186 passed | 1 skipped` tests in `12.60 s`; `@arcward/light` `5/5` files, `33/33` tests in `356 ms`): passed.
- Workspace `node tools/check/src/cli.ts` and `pnpm turbo run typecheck lint --force`: verified cleanly across all 25 packages.
