# Task log: `#7088` — Modularize `packages/render/src/canopy-spores/placement.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7088` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-canopy-spores-placement-split-7088` (merged `origin/main@cb2c3a722`)

## Summary

Split `packages/render/src/canopy-spores/placement.ts` (943 LOC) into a strictly acyclic three-module layout (`placement-types.ts`, `placement-wasm-backing.ts`, `placement.ts`) preserving 100% public export parity, WASM placement/fallback semantics, O'Neill window-strip exclusion, and zero `performance.now()` calls, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-943` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/canopy-spores/placement-types.ts` | Constants, scratch types, `CONCENTRIC_OFFSETS`, `createCanopySporesScratch`, biome classification, O'Neill window-strip guard, math helpers | 335 |
| `packages/render/src/canopy-spores/placement-wasm-backing.ts` | Resident WASM spore cache backing, multi-scratch ownership snapshotting, `populateSporesViaWasm`, and WASM/TS fallback packing | 264 |
| `packages/render/src/canopy-spores/placement.ts` | Pure-TS reference path, `packCanopySporesIntoTs`, `packCanopySporesInto`, and complete public re-exports | 522 |
| `packages/render/src/canopy-spores/placement-barrel.test.ts` | Node parity & invariant locks (`<= 600` LOC, `0` `performance.now()`, acyclic DAG, export & scratch parity) | 88 |

## Invariants preserved

- **Public API parity:** All 27 runtime exports and 7 TypeScript type/interface exports preserved unchanged from `packages/render/src/canopy-spores/placement.ts`.
- **WASM & TS parity:** `populateSporesViaWasm`, multi-scratch resident buffer snapshotting, and pure-TS fallback packing preserve bit-exact behavior across `pass.test.ts` and `wasm/canopy-spores.test.ts`.
- **Zero-alloc & zero wall-clock timing:** Zero steady-state allocations inside `packCanopySporesInto` and zero `performance.now()` calls across all modules.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/canopy-spores/placement*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed (`Checked 5 files in 38ms`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/canopy-spores/` — `3 passed (3)` (`14 passed (14)` in `693ms`)
- `env -u CI pnpm check --strict --browser=none` — `pnpm check passed on 70ff2ae3f in 54 s` (`repo checks` `24/24` in `4.6 s`, `10/10` tasks in `49.1 s`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/render:test:node` `351/351` `2,557/2,557`, `@arcward/web:test:node` `501/501` `2,985/2,985`, `0` Chromium)

### Stage-2 (with `[chromium-slot GRANTED]`, `origin/main@cb2c3a722`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test head `87d0d5fbe` — `pnpm check passed on 87d0d5fbe in 53 s`:
  - `repo checks`: passed in `4.6 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `45.2 s` (`@arcward/render:test:node` `352/352` `2,561/2,561`, `@arcward/tool-check:test:node` `33/33` `242/242`, `@arcward/web:test:node` `502/502` `2,987/2,987`, `bundle-budget: passed`)
  - `browser tests (targeted: @arcward/render, 1 affected + 1 smoke test(s))`: passed in `1.7 s` (`2 passed (2)`, `12 passed (12)` incl. `src/canopy-spores/pass.browser.test.ts` `3/3` in `41ms`, `0.0237 ms/frame` on `apple · metal-3`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `87d0d5fbe` — `17 passed (17)` in `31.33s` (`7/7` `apple · metal-3` visual refs):
  - `ref-first-light`: `0.02%` changed (`14/57600` px, mean Δ=`0.18`, `149ms+2122ms`, `apple · metal-3`)
  - `ref-from-the-ridge`: `1.24%` changed (`717/57600` px, mean Δ=`0.67`, `150ms+2103ms`, `apple · metal-3`)
  - `ref-high-day`: `0.62%` changed (`355/57600` px, mean Δ=`3.36`, `194ms+12498ms`, `apple · metal-3`)
  - `ref-into-the-ground`: `0.06%` changed (`34/57600` px, mean Δ=`3.46`, `202ms+2130ms`, `apple · metal-3`)
  - `ref-into-the-star`: `0.17%` changed (`100/57600` px, mean Δ=`0.26`, `152ms+2127ms`, `apple · metal-3`)
  - `ref-long-dusk`: `0.04%` changed (`23/57600` px, mean Δ=`0.18`, `156ms+2131ms`, `apple · metal-3`)
  - `ref-under-the-plate`: `0.02%` changed (`11/57600` px, mean Δ=`0.48`, `205ms+3149ms`, `apple · metal-3`)
- Final exact-head `pnpm check` run after committing this log update (code/test tree identical to `87d0d5fbe`).
