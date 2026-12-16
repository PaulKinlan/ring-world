# Task log: `#7088` — Modularize `packages/render/src/canopy-spores/placement.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7088` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-canopy-spores-placement-split-7088`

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
- `env -u CI pnpm check --strict --browser=none` — running on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Full exact-head `pnpm check` (`@arcward/render:test:browser`) and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
