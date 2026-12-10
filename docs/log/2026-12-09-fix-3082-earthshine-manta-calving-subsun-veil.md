# Fix #3082 — `arch-earthshine`, `lagoon-manta`, `glacier-calving`, `subsun-glint`, and `endcap-veil` Post-Merge Regressions

**Tool / Model:** `player-controller` (`antigravity`, `gemini-flash-next`)
**Branch:** `antigravity/fix-3082-earthshine-manta-calving-subsun-veil`
**Issue:** `Closes #3082` (covers #2945, #2958, #2982, #3005, #3006)

## Changes

1. **`arch-earthshine/*` (`#2945`):**
   - Removed raw `performance.now()` and `lastEncodeCpuMs` from `pass.ts`, switched coalesced + standalone fallback to 5-arg `applySharedColorViewport` inside nested `try/finally`, pre-allocated `scratch.result` in `model.ts` (`0` heap allocs in `encode()`), converted `pass.browser.test.ts` CPU encode timing to `@arcward/perfkit` `measureBudget`, and added standalone fallback viewport test in `pass.test.ts`.
2. **`lagoon-manta/*` (`#2958`):**
   - Pre-allocated `scratch.result`, `#colorAttachment`, `#depthAttachment`, and `#passDesc` in `placement.ts` / `pass.ts` (`0` heap allocs in `encode()`), wrapped standalone fallback in nested `try/finally` with 5-arg `applySharedColorViewport`, and added standalone viewport regression test.
3. **`glacier-calving/*` (`#2982`):**
   - Fixed `glacierCalvingBiomeMode` in `placement.ts` from `ring?.gen` (`GEN_VERSION`) to canonical `ring?.generator` (+ real `RingSpec` generator test coverage across `pass.test.ts` and `pass.browser.test.ts`), eliminated per-frame `sync` / `packGlacierCalvingInto` result allocations, and added 5-arg `applySharedColorViewport` + assertion on standalone fallback.
4. **`subsun-glint/*` (`#3005`):**
   - Updated both coalesced and standalone fallback in `pass.ts` to 5-arg `applySharedColorViewport` inside nested `try/finally` (keeping pre-allocated `#packResult` / `#passDesc`, `0` heap allocs in `encode()`), and verified standalone dynres viewport in `pass.test.ts`.
5. **`endcap-veil/*` (`#3006`):**
   - Removed raw `performance.now()` and `lastEncodeCpuMs` from `pass.ts`, eliminated per-frame `makeSkyCameraSetup()` and result literal allocations in `model.ts` (inline dimensionless ratios + `scratch.result`), added 5-arg `applySharedColorViewport` on coalesced + standalone fallback inside nested `try/finally`, migrated `pass.browser.test.ts` to `measureBudget`, and added standalone viewport assertions in `pass.test.ts`.

## Checks

- `biome check` (all 5 pass directories + log): `Checked 22 files`, `0` issues
- `@arcward/render` `tsc --noEmit`: `0` errors
- `@arcward/render` `vitest run --project node` (`arch-earthshine`, `lagoon-manta`, `glacier-calving`, `subsun-glint`, `endcap-veil`): `5/5` files, `25/25` passed (`lagoon-manta norm=0.0341 ms`; `subsun-glint norm=0.01033 ms/frame`; `endcap-veil norm=40166.0 ns/frame (0.04017 ms)`; `arch-earthshine norm=1074.8 ns/frame (0.00107 ms)`)
- `@arcward/render` `vitest run --project chromium-isolated --no-file-parallelism` (`arch-earthshine`, `lagoon-manta`, `glacier-calving`, `subsun-glint`, `endcap-veil`, `wgsl-compile`): `6/6` files, `12/12` passed in `3.06s` (`lagoon-manta p50=0.0492 ms`, `glacier-calving p50=0.0405 ms`, `endcap-veil norm=0.1200 ms`, `arch-earthshine norm=0.0650 ms`, `subsun-glint norm=0.145 ms`, all `f16=true, sw=false`)
- `node tools/check/src/cli.ts`: `16/16` checks passed
- `@arcward/web` `vite build`: `1,796` modules built cleanly in `3.39s`
