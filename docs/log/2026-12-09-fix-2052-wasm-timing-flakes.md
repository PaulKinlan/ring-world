# 2026-12-09 — Fix #2052: Replace 4 remaining relative `wasm < ts` timing assertions

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Closes:** `#2052`
- **Branch:** `antigravity/fix-2052-wasm-timing-flakes` (from `origin/main@9e24d28b`)

## Changes
Replaced the 4 remaining relative `wasm < ts` timing assertions across `@arcward/worldgen` and `@arcward/noise` with `AGENTS.md` Rule-9 constant `10x` budget ceilings while preserving printed WASM/TS measurements and speedup ratios (matching `#2084` / `caves/wasm.test.ts`):

1. `packages/worldgen/src/ecology/wasm.test.ts`: Replaced `expect(wasmRes.ms).toBeLessThan(tsRes.ms)` with `expect(wasmRes.normalisedMs).toBeLessThan(50 * 10)` (`50 ms` real full-ring WASM budget -> `500 ms` 10x CI cap) and finite positive TS check.
2. `packages/worldgen/src/overview/wasm.test.ts`: Removed `expect(wasmRes.ms).toBeLessThan(tsRes.ms)`, keeping `expect(wasmNormFullMs).toBeLessThan(BUDGETS.overviewMs * 10)` (`3000 ms`) and finite positive TS check.
3. `packages/worldgen/src/terrain/wasm.test.ts`: Removed `expect(wasmMs).toBeLessThan(tsMs)`, keeping `expect(wasmNormMs).toBeLessThan(BUDGETS.tileGenMs * 10)` (`40 ms`) and finite positive TS check.
4. `packages/noise/src/wasm/wasm.test.ts`: Removed `expect(wasmFbm.normalisedMs).toBeLessThan(tsFbm.normalisedMs)` and `expect(wasmRidged.normalisedMs).toBeLessThan(tsRidged.normalisedMs)`, keeping the `10x` constant `2.5 ms/tile` ceilings (`0.25 ms` real budget) and finite positive TS checks.

## Measured Results (Sample from 5x Stress Loop)
- `ecology/wasm.test.ts` (`6538x8x32`): `ts=74.0 ms`, `wasm=31.8 ms` (`31.8 ms` norm, `2.32x` speedup; limit `500 ms`)
- `overview/wasm.test.ts` (band 8r full-ring eq): `great` `26.06 ms` (`13.55x`), `tuned` `18.02 ms` (`19.65x`), `orbital` `27.01 ms` (`6.43x`), `small` `10.51 ms` (`16.55x`) vs `3000 ms` limit (`BUDGETS.overviewMs * 10`)
- `terrain/wasm.test.ts` (`L0` tile): `great` `0.858 ms` (`17.07x`), `orbital` `1.749 ms` (`8.82x`), `small` `0.821 ms` (`17.71x`), `tuned` `3.631 ms` (`4.90x`) vs `40 ms` limit (`BUDGETS.tileGenMs * 10`)
- `noise/src/wasm/wasm.test.ts` (`65x65` 8-oct): `fbm2Tile` `0.069 ms/tile` (`47.20x` vs TS `3.249 ms`), `ridged2Tile` `0.080 ms/tile` (`42.53x` vs TS `3.410 ms`) vs `2.5 ms/tile` limit

## Verification
- `biome check` (`4` `.test.ts` files): PASS (`0` fixes).
- `5x` repeated stress run (`worldgen` `{ecology,overview,terrain}/wasm.test.ts` `3/3 (13/13)` + `noise` `wasm/wasm.test.ts` `1/1 (9/9)`): `5/5` runs PASS.
- `pnpm --filter @arcward/noise exec vitest run`: `6/6` files (`52/52` tests) PASS (`2.42s`).
- `pnpm --filter @arcward/worldgen exec vitest run`: `85 passed | 1 skipped (86)` files (`388 passed | 1 skipped (389)` tests; `src/overview/picture.test.ts` skipped) (`16.83s`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm turbo run typecheck lint --affected` (`10/10` tasks): PASS (`1.87s`).
